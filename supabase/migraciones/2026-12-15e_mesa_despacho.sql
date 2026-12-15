-- DGP · Mesa de despacho (15-dic-2026, Miguel). Idempotente.
-- Una sola ventana donde administración hace cualquier cambio sobre los viajes del día (agregar, quitar, pasar de camión,
-- cambiar conductor, cambiar el orden, cerrar un cliente, reprogramar), también con el camión ya liberado o en ruta.
-- · Permiso nuevo «mesa.operar»: cambios sobre viajes ya liberados o en ruta (admin y gerente de operaciones).
-- · Catálogo «motivos_intervencion»: cada intervención lleva un motivo con su área responsable, para medir dónde nace el error.
-- · RPC mesa_cambiar_conductor: cambia el conductor de UN viaje liberado o en ruta (asignar_conductor no deja si ya salió).
-- La vista usa el permiso «ver.plan» (igual que Configuración de rutas).

-- 1. Permiso -----------------------------------------------------------------------------------------------------------
insert into public.permisos (codigo, modulo, nombre, orden) values
  ('mesa.operar', 'Operación', 'Mesa de despacho: cambiar viajes ya liberados o en ruta', 33)
on conflict (codigo) do update set modulo = excluded.modulo, nombre = excluded.nombre, orden = excluded.orden;
insert into public.rol_permisos (rol, permiso)
select r, 'mesa.operar' from unnest(array['admin', 'gerente_operaciones']) r
where exists (select 1 from public.roles x where x.codigo = r)
  and not exists (select 1 from public.rol_permisos x where x.rol = r and x.permiso = 'mesa.operar');

-- 2. Catálogo de motivos de intervención ----------------------------------------------------------------------------
create table if not exists public.motivos_intervencion (
  codigo        text primary key check (codigo ~ '^[a-z0-9_]{1,30}$'),
  nombre        text not null check (length(trim(nombre)) between 3 and 120),
  area          text not null default 'operaciones' check (area in ('bodega', 'facturacion', 'ventas', 'conductor', 'cliente', 'planificacion', 'direccion', 'operaciones', 'sistema')),
  requiere_nota boolean not null default false,
  orden         integer,
  activa        boolean not null default true,
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now()
);
alter table public.motivos_intervencion enable row level security;
revoke all on public.motivos_intervencion from anon;
grant select, insert, update on public.motivos_intervencion to authenticated;
insert into dgp_private.tabla_permisos (tabla, permisos) values ('motivos_intervencion', array['catalogo.editar'])
  on conflict (tabla) do update set permisos = excluded.permisos;
drop policy if exists p_sel on public.motivos_intervencion;
drop policy if exists p_ins on public.motivos_intervencion;
drop policy if exists p_upd on public.motivos_intervencion;
create policy p_sel on public.motivos_intervencion for select to authenticated using (dgp_private.perfil_activo());
create policy p_ins on public.motivos_intervencion for insert to authenticated with check (dgp_private.escribe('motivos_intervencion'));
create policy p_upd on public.motivos_intervencion for update to authenticated using (dgp_private.escribe('motivos_intervencion')) with check (dgp_private.escribe('motivos_intervencion'));
drop trigger if exists tr_sin_html on public.motivos_intervencion;
create trigger tr_sin_html before insert or update on public.motivos_intervencion for each row execute function dgp_private.sin_html();

insert into public.motivos_intervencion (codigo, nombre, area, requiere_nota, orden) values
  ('bodega_olvido',     'Bodega: paquete olvidado o cargado en otro camión', 'bodega', false, 1),
  ('bodega_faltante',   'Bodega: faltante o mercancía sin armar', 'bodega', false, 2),
  ('factura_tarde',     'Facturación: la factura llegó después de planificar', 'facturacion', false, 3),
  ('factura_error',     'Facturación: error en la orden (ruta, fecha o datos)', 'facturacion', false, 4),
  ('cliente_fecha',     'Cliente: pidió otra fecha u horario', 'cliente', false, 5),
  ('cliente_no_recibe', 'Cliente: no recibe hoy o está cerrado', 'cliente', false, 6),
  ('ventas_urgencia',   'Ventas: urgencia o compromiso del ejecutivo', 'ventas', false, 7),
  ('direccion_mal',     'Dirección incorrecta o mal ubicada', 'direccion', false, 8),
  ('conductor_app',     'Conductor: no registró en la app', 'conductor', false, 9),
  ('conductor_cambio',  'Conductor: ausencia, cambio o relevo', 'conductor', false, 10),
  ('camion_averia',     'Camión: avería o cambio de vehículo', 'operaciones', false, 11),
  ('capacidad',         'Capacidad: no cabe o el camión va bajo el mínimo', 'planificacion', false, 12),
  ('reorganizacion',    'Planificación: reorganización de la carga', 'planificacion', false, 13),
  ('sistema',           'Sistema: el programa no lo permitió o lo hizo mal', 'sistema', true, 14),
  ('otro',              'Otro (explicar)', 'operaciones', true, 99)
on conflict (codigo) do nothing;

-- 3. Cambio de conductor de un viaje ya liberado o en ruta -------------------------------------------------------------
-- Solo ese viaje: el camión conserva su conductor habitual (el relevo es del viaje, no del vehículo).
-- Exige «mesa.operar» y «conductor.cambiar», motivo y que el conductor nuevo esté activo y no tenga otro viaje en ruta.
create or replace function public.mesa_cambiar_conductor(rid uuid, nombre text, motivo text, confirmado_por text default null) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare r record; v record; n text := nullif(trim(nombre), ''); ant text; otro text; quien text := coalesce(dgp_private.nombre_usuario(), 'sistema');
begin
  if not (dgp_private.tiene('mesa.operar') and dgp_private.tiene('conductor.cambiar')) then
    raise exception 'Cambiar el conductor de un viaje que ya salió requiere los permisos «Mesa de despacho» y «Cambiar o quitar el conductor»' using errcode = '42501';
  end if;
  select * into r from rutas where id = rid for update;
  if not found then raise exception 'Viaje no encontrado'; end if;
  if r.estado not in ('liberada', 'en_ruta') then raise exception 'El viaje % está «%»: este cambio es solo para viajes liberados o en ruta', r.codigo, r.estado; end if;
  if n is null then raise exception 'Elige un conductor'; end if;
  if length(trim(coalesce(motivo, ''))) < 3 then raise exception 'Escribe el motivo del cambio de conductor'; end if;
  ant := nullif(trim(coalesce(r.conductor, '')), '');
  if ant = n then return jsonb_build_object('ok', true, 'sin_cambio', true); end if;
  if not exists (select 1 from personas p where p.nombre = n and p.rol = 'conductor' and coalesce(p.activo, true)) then
    raise exception 'El conductor % no existe o no está activo (Catálogo → Personas)', n;
  end if;
  select string_agg(x.codigo, ', ' order by x.codigo) into otro from rutas x where x.conductor = n and x.id <> rid and x.estado = 'en_ruta';
  if otro is not null then raise exception '% ya está en ruta con %: no puede llevar dos viajes a la vez', n, otro; end if;
  select * into v from vehiculos where id = r.vehiculo_id;
  perform set_config('dgp.cambio_conductor', '1', true);
  update rutas set conductor = n, version = coalesce(version, 1) + 1, cambios = coalesce(cambios, 0) + 1, updated_at = now() where id = rid;
  perform set_config('dgp.cambio_conductor', '', true);
  insert into conductor_cambios (tipo, ruta_id, ruta_codigo, ruta_fecha, vehiculo_id, placa, anterior, nuevo, es_cambio, motivo, autorizado_por, ejecutado_por, user_id, rutas_actualizadas)
  values ('ruta', r.id, r.codigo, r.fecha, r.vehiculo_id, v.placa, ant, n, ant is not null, trim(motivo), quien, quien, auth.uid(),
          array[r.codigo || ' ' || to_char(r.fecha, 'DD/MM')]);
  insert into auditoria (entidad, entidad_id, accion, detalle, valor_anterior, valor_nuevo, actor, automatico) values ('rutas', r.id, 'conductor_cambiado',
    format('%s (%s): conductor %s → %s · viaje %s · motivo: %s · autorizó: %s%s', r.codigo, coalesce(v.placa, ''), coalesce(ant, '—'), n,
      case when r.estado = 'en_ruta' then 'en ruta' else 'liberado' end, trim(motivo), quien,
      case when nullif(trim(coalesce(confirmado_por, '')), '') is not null then ' · confirmó en sitio: ' || trim(confirmado_por) else '' end),
    jsonb_build_object('conductor', ant), jsonb_build_object('conductor', n, 'ruta_id', r.id, 'codigo', r.codigo, 'estado', r.estado),
    quien, false);
  return jsonb_build_object('ok', true, 'placa', v.placa, 'anterior', ant, 'nuevo', n, 'estado', r.estado, 'codigo', r.codigo);
end $$;
revoke all on function public.mesa_cambiar_conductor(uuid, text, text, text) from public, anon;
grant execute on function public.mesa_cambiar_conductor(uuid, text, text, text) to authenticated;

-- 4. Deshacer o corregir el cierre de una parada de entrega (el chofer la cerró por error) ---------------------------
-- nuevo = 'pendiente'    : viaje liberado o en ruta y camión aún sin recibir. La parada vuelve a pendiente (sin firma, fotos ni
--                          check-in), el paquete a «planificado» y sus líneas sin cantidades: el chofer la cierra de nuevo o la
--                          oficina la mueve a otro camión.
-- nuevo = 'no_entregada' : se había cerrado como entregada (total o parcial) y no lo fue. Vale también con el viaje cerrado:
--                          el paquete queda «no_entregado» en su viaje y sale en «Sin camión» para reprogramarlo.
-- nuevo = 'atendida'     : se había cerrado como no entregada y sí se entregó (pide quién recibió).
-- Exige «mesa.operar» y «seguimiento.incidencias» y motivo. No toca Zoho. Guarda el cierre anterior en auditoría.
create or replace function public.mesa_reabrir_parada(parada uuid, motivo text, nuevo text default 'pendiente', receptor text default null, confirmado_por text default null) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare s paradas; r rutas; p pedidos; quien text := coalesce(dgp_private.nombre_usuario(), 'sistema'); recibido boolean; ant jsonb; txt text;
        rec text := nullif(trim(coalesce(mesa_reabrir_parada.receptor, '')), ''); conf text := nullif(trim(coalesce(confirmado_por, '')), '');
begin
  if not (dgp_private.tiene('mesa.operar') and dgp_private.tiene('seguimiento.incidencias')) then
    raise exception 'Deshacer el cierre de una parada requiere los permisos «Mesa de despacho» y «Cerrar incidencias desde la torre»' using errcode = '42501';
  end if;
  if nuevo not in ('pendiente', 'no_entregada', 'atendida') then raise exception 'Estado no válido: %', nuevo using errcode = '22023'; end if;
  if length(trim(coalesce(motivo, ''))) < 3 then raise exception 'Escribe el motivo' using errcode = '22023'; end if;
  select * into s from paradas where id = parada for update;
  if not found then raise exception 'Parada no encontrada'; end if;
  if s.pedido_id is null then raise exception 'Solo se deshace el cierre de paradas de entrega' using errcode = '22023'; end if;
  if s.estado not in ('atendida', 'parcial', 'no_entregada', 'reprogramada') then raise exception 'La parada no está cerrada (%)', s.estado using errcode = '22023'; end if;
  select * into r from rutas where id = s.ruta_id for update;
  select * into p from pedidos where id = s.pedido_id for update;
  if p.ruta_id is distinct from s.ruta_id or p.estado not in ('entregado', 'parcial', 'no_entregado') then
    raise exception 'El paquete % ya no está en el viaje % (está «%»): aquí no hay cierre que deshacer', coalesce(p.numero_factura, p.numero_so), r.codigo, p.estado using errcode = '22023';
  end if;
  if exists (select 1 from pedidos f where f.faltante_de = p.id) then
    raise exception 'De % ya se creó el paquete faltante al recibir el camión: no se deshace este cierre', coalesce(p.numero_factura, p.numero_so) using errcode = '22023';
  end if;
  recibido := exists (select 1 from recepciones x where x.ruta_id = r.id);
  ant := jsonb_build_object('estado', s.estado, 'resultado', s.resultado, 'receptor', s.receptor, 'checkout_at', s.checkout_at, 'firma_de', s.firma_de,
                            'tenia_firma', s.firma is not null, 'pedido_estado', p.estado);
  if nuevo = 'pendiente' then
    if r.estado not in ('liberada', 'en_ruta') or recibido then
      raise exception 'El camión de % ya volvió a bodega: la parada no puede quedar pendiente. Corrígela como «no entregada» y reprograma el paquete', r.codigo using errcode = '22023';
    end if;
    update paradas set estado = 'pendiente', resultado = null, receptor = null, firma = null, foto = null, fotos = null, firma_de = null, fecha_reprogramada = null,
           checkin_at = null, checkout_at = null, checkin_lat = null, checkin_lng = null, distancia_checkin_m = null where id = s.id;
    update pedido_lineas set entregado = null where pedido_id = p.id;
    update pedidos set estado = 'planificado' where id = p.id;
    txt := 'vuelve a pendiente';
  elsif nuevo = 'no_entregada' then
    if s.estado not in ('atendida', 'parcial') then raise exception 'La parada ya está como no entregada' using errcode = '22023'; end if;
    update paradas set estado = 'no_entregada', firma_de = 'administracion', receptor = null,
           resultado = format('No entregada · corrección: se había cerrado como «%s» (%s) · %s', case s.estado when 'parcial' then 'Parcial' else 'Entrega total' end, quien, trim(motivo))
     where id = s.id;
    update pedido_lineas set entregado = null where pedido_id = p.id;
    update pedidos set estado = 'no_entregado' where id = p.id;
    txt := 'corregida a no entregada';
  else
    if s.estado not in ('no_entregada', 'reprogramada') then raise exception 'La parada ya está como entregada' using errcode = '22023'; end if;
    if rec is null or length(rec) < 2 then raise exception 'Falta el nombre de quien recibió' using errcode = '22023'; end if;
    update paradas set estado = 'atendida', firma_de = 'administracion', receptor = rec, fecha_reprogramada = null,
           resultado = format('Entrega total · corrección: se había cerrado como «No entregada» (%s) · %s', quien, trim(motivo))
     where id = s.id;
    update pedidos set estado = 'entregado' where id = p.id;
    txt := 'corregida a entrega total';
  end if;
  if r.estado in ('liberada', 'en_ruta') then update rutas set version = coalesce(version, 1) + 1, updated_at = now() where id = r.id; end if;
  insert into auditoria (entidad, entidad_id, accion, detalle, valor_anterior, valor_nuevo, actor, automatico) values ('paradas', s.id, 'parada_reabierta',
    format('%s · %s: %s (estaba «%s») · motivo: %s%s', r.codigo, coalesce(p.numero_factura, p.numero_so), txt, s.estado, trim(motivo),
      case when conf is not null then ' · confirmó: ' || conf else '' end),
    ant, jsonb_build_object('estado', nuevo, 'ruta_id', r.id, 'codigo', r.codigo, 'ruta_estado', r.estado, 'pedido_id', p.id), quien, false);
  return jsonb_build_object('ok', true, 'parada', s.id, 'estado', nuevo, 'antes', s.estado, 'codigo', r.codigo, 'recibido', recibido);
end $$;
revoke all on function public.mesa_reabrir_parada(uuid, text, text, text, text) from public, anon;
grant execute on function public.mesa_reabrir_parada(uuid, text, text, text, text) to authenticated;
