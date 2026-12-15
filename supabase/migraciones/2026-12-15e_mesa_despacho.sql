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
