-- 8-dic-2026 · Revisión de seguridad y concurrencia (code review del 8-dic: M4, N1, N2, B2).
-- Idempotente. Orden: después de 2026-12-08_rutas_dia.sql.

-- ===== M4: el autorizador de un cambio de conductor es el usuario de la sesión =====
create or replace function dgp_private.validar_cambio_conductor(es_cambio boolean, motivo text, autorizado text)
returns void language plpgsql stable security definer set search_path to 'public', 'pg_temp' as $$
begin
  if es_cambio then
    if not dgp_private.tiene('conductor.cambiar') then raise exception 'Cambiar o quitar un conductor requiere el permiso «conductor.cambiar»'; end if;
    if length(trim(coalesce(motivo, ''))) < 3 then raise exception 'Escribe el motivo del cambio de conductor'; end if;
    -- antes se exigía elegir un autorizador de una lista; ahora autoriza quien lo ejecuta (ya tiene el permiso)
    if nullif(trim(coalesce(autorizado, '')), '') is null then raise exception 'No se pudo identificar al usuario que autoriza'; end if;
  elsif not (dgp_private.tiene('verificar') or dgp_private.tiene('planificar') or dgp_private.tiene('catalogo.editar') or dgp_private.tiene('conductor.cambiar')) then
    raise exception 'Tu rol no puede asignar conductores';
  end if;
end $$;

CREATE OR REPLACE FUNCTION public.asignar_conductor(rid uuid, nombre text, motivo text DEFAULT NULL::text, autorizado text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare
  r record; v record; n text := nullif(trim(nombre), ''); ant text;
  abiertas text[] := array['simulada', 'aprobada', 'publicada', 'en_cargue', 'liberada'];
  quitado text[]; puestas text[]; vaciadas text[]; cambio boolean; libs text;
begin
  select * into r from rutas where id = rid for update;
  if not found then raise exception 'Ruta no encontrada'; end if;
  if not (r.estado = any(abiertas)) then raise exception 'La ruta % ya salió (%): su conductor no se cambia', r.codigo, r.estado; end if;
  if n is null then raise exception 'Elige un conductor'; end if;
  ant := nullif(trim(coalesce(r.conductor, '')), '');
  if ant = n then return jsonb_build_object('ok', true, 'sin_cambio', true); end if;
  cambio := ant is not null;
  -- M4 (8-dic-2026): quien autoriza un cambio es el usuario de la sesión (tiene conductor.cambiar); el nombre que mande el
  -- navegador se ignora, así la auditoría no se puede falsear.
  if cambio then autorizado := dgp_private.nombre_usuario(); end if;
  perform dgp_private.validar_cambio_conductor(cambio, motivo, autorizado);
  if not exists (select 1 from personas p where p.nombre = n and p.rol = 'conductor' and coalesce(p.activo, true)) then
    raise exception 'El conductor % no existe o no está activo (Catálogo → Personas)', n;
  end if;
  if r.vehiculo_id is null then raise exception 'La ruta % no tiene vehículo', r.codigo; end if;
  select * into v from vehiculos where id = r.vehiculo_id for update;
  select string_agg(x.codigo || ' (' || x.fecha || ')', ', ' order by x.fecha, x.codigo) into libs from rutas x
   where x.conductor = n and x.vehiculo_id <> r.vehiculo_id and x.estado = 'liberada';
  if libs is not null then raise exception '% lleva viajes ya liberados en otro camión: %. Asígnales otro conductor antes de moverlo', n, libs; end if;
  perform set_config('dgp.cambio_conductor', '1', true);
  select coalesce(array_agg(x.placa order by x.placa), '{}') into quitado from vehiculos x where x.conductor = n and x.id <> r.vehiculo_id;
  update vehiculos set conductor = null where conductor = n and id <> r.vehiculo_id;
  with u as (update rutas set conductor = null, updated_at = now()
              where conductor = n and vehiculo_id <> r.vehiculo_id and estado = any(abiertas) returning codigo || ' ' || to_char(fecha, 'DD/MM') as codigo)
  select coalesce(array_agg(codigo order by codigo), '{}') into vaciadas from u;
  update vehiculos set conductor = n where id = r.vehiculo_id;
  with u as (update rutas set conductor = n, updated_at = now()
              where vehiculo_id = r.vehiculo_id and estado = any(abiertas) returning codigo || ' ' || to_char(fecha, 'DD/MM') as codigo)
  select coalesce(array_agg(codigo order by codigo), '{}') into puestas from u;
  perform set_config('dgp.cambio_conductor', '', true);
  insert into conductor_cambios (tipo, ruta_id, ruta_codigo, ruta_fecha, vehiculo_id, placa, anterior, nuevo, es_cambio, motivo, autorizado_por, ejecutado_por, user_id, rutas_actualizadas, quitado_de, rutas_sin_conductor)
  values ('ruta', r.id, r.codigo, r.fecha, v.id, v.placa, ant, n, cambio, nullif(trim(coalesce(motivo, '')), ''), nullif(trim(coalesce(autorizado, '')), ''),
          coalesce(dgp_private.nombre_usuario(), 'sistema'), auth.uid(), puestas, quitado, vaciadas);
  insert into auditoria (entidad, entidad_id, accion, detalle, actor, automatico) values ('rutas', r.id, case when cambio then 'conductor_cambiado' else 'conductor_asignado' end,
    format('%s (%s): conductor %s → %s%s%s%s', r.codigo, v.placa, coalesce(ant, '—'), n,
      case when cambio then format(' · motivo: %s · autorizó: %s', trim(motivo), trim(autorizado)) else '' end,
      case when array_length(quitado, 1) > 0 then ' · se quitó de ' || array_to_string(quitado, ', ') else '' end,
      case when array_length(vaciadas, 1) > 0 then ' · quedan sin conductor ' || array_to_string(vaciadas, ', ') else '' end),
    coalesce(dgp_private.nombre_usuario(), 'sistema'), false);
  return jsonb_build_object('ok', true, 'placa', v.placa, 'quitado_de', quitado, 'rutas_actualizadas', coalesce(array_length(puestas, 1), 0), 'rutas', puestas,
    'rutas_sin_conductor', coalesce(array_length(vaciadas, 1), 0), 'vaciadas', vaciadas, 'cambio', cambio);
end $function$;

CREATE OR REPLACE FUNCTION public.asignar_conductor_vehiculo(vid uuid, nombre text, motivo text DEFAULT NULL::text, autorizado text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare
  v record; n text := nullif(trim(nombre), ''); ant text;
  abiertas text[] := array['simulada', 'aprobada', 'publicada', 'en_cargue', 'liberada'];
  quitado text[] := '{}'; puestas text[]; vaciadas text[] := '{}'; cambio boolean; libs text;
begin
  select * into v from vehiculos where id = vid for update;
  if not found then raise exception 'Camión no encontrado'; end if;
  ant := nullif(trim(coalesce(v.conductor, '')), '');
  if ant is not distinct from n then return jsonb_build_object('ok', true, 'sin_cambio', true); end if;
  cambio := ant is not null;
  -- M4 (8-dic-2026): quien autoriza un cambio es el usuario de la sesión (tiene conductor.cambiar); el nombre que mande el
  -- navegador se ignora, así la auditoría no se puede falsear.
  if cambio then autorizado := dgp_private.nombre_usuario(); end if;
  perform dgp_private.validar_cambio_conductor(cambio, motivo, autorizado);
  if n is not null and not exists (select 1 from personas p where p.nombre = n and p.rol = 'conductor' and coalesce(p.activo, true)) then
    raise exception 'El conductor % no existe o no está activo (Catálogo → Personas)', n;
  end if;
  if n is null and exists (select 1 from rutas x where x.vehiculo_id = vid and x.estado = 'liberada') then
    raise exception 'El camión % tiene viajes ya liberados: no puede quedar sin conductor (cámbialo por otro)', v.placa;
  end if;
  if n is not null then
    select string_agg(x.codigo || ' (' || x.fecha || ')', ', ' order by x.fecha, x.codigo) into libs from rutas x
     where x.conductor = n and x.vehiculo_id <> vid and x.estado = 'liberada';
    if libs is not null then raise exception '% lleva viajes ya liberados en otro camión: %. Asígnales otro conductor antes de moverlo', n, libs; end if;
  end if;
  perform set_config('dgp.cambio_conductor', '1', true);
  if n is not null then
    select coalesce(array_agg(x.placa order by x.placa), '{}') into quitado from vehiculos x where x.conductor = n and x.id <> vid;
    update vehiculos set conductor = null where conductor = n and id <> vid;
    with u as (update rutas set conductor = null, updated_at = now()
                where conductor = n and vehiculo_id <> vid and estado = any(abiertas) returning codigo || ' ' || to_char(fecha, 'DD/MM') as codigo)
    select coalesce(array_agg(codigo order by codigo), '{}') into vaciadas from u;
  end if;
  update vehiculos set conductor = n where id = vid;
  with u as (update rutas set conductor = n, updated_at = now()
              where vehiculo_id = vid and estado = any(abiertas) returning codigo || ' ' || to_char(fecha, 'DD/MM') as codigo)
  select coalesce(array_agg(codigo order by codigo), '{}') into puestas from u;
  perform set_config('dgp.cambio_conductor', '', true);
  insert into conductor_cambios (tipo, vehiculo_id, placa, anterior, nuevo, es_cambio, motivo, autorizado_por, ejecutado_por, user_id, rutas_actualizadas, quitado_de, rutas_sin_conductor)
  values ('camion', v.id, v.placa, ant, n, cambio, nullif(trim(coalesce(motivo, '')), ''), nullif(trim(coalesce(autorizado, '')), ''),
          coalesce(dgp_private.nombre_usuario(), 'sistema'), auth.uid(), puestas, quitado, vaciadas);
  insert into auditoria (entidad, entidad_id, accion, detalle, actor, automatico) values ('vehiculos', v.id, case when cambio then 'conductor_cambiado' else 'conductor_asignado' end,
    format('Camión %s: conductor %s → %s%s · viajes abiertos: %s%s%s', v.placa, coalesce(ant, '—'), coalesce(n, 'sin conductor'),
      case when cambio then format(' · motivo: %s · autorizó: %s', trim(motivo), trim(autorizado)) else '' end,
      coalesce(nullif(array_to_string(puestas, ', '), ''), 'ninguno'),
      case when array_length(quitado, 1) > 0 then ' · se quitó de ' || array_to_string(quitado, ', ') else '' end,
      case when array_length(vaciadas, 1) > 0 then ' · quedan sin conductor ' || array_to_string(vaciadas, ', ') else '' end),
    coalesce(dgp_private.nombre_usuario(), 'sistema'), false);
  return jsonb_build_object('ok', true, 'placa', v.placa, 'quitado_de', quitado, 'rutas_actualizadas', coalesce(array_length(puestas, 1), 0), 'rutas', puestas,
    'rutas_sin_conductor', coalesce(array_length(vaciadas, 1), 0), 'vaciadas', vaciadas, 'cambio', cambio);
end $function$;

-- ===== N1: paradas de cobro con el viaje bloqueado =====
create or replace function dgp_private.sync_parada_cobro(rid uuid, cid uuid)
returns void language plpgsql security definer set search_path to 'public', 'pg_temp' as $$
declare r rutas; k clientes; p paradas; regla jsonb; activos int; pend int; recib int; hay_entrega boolean;
        xl double precision; xn double precision; dirtxt text; vel double precision; dur int;
        best_sec int; best_cost double precision; best_eta int; c record; a record; costo double precision; t int;
        bod record; tot numeric; docs text;
begin
  if rid is null or cid is null then return; end if;
  -- N1 (8-dic-2026): bloquea el viaje. Dos cobros guardados a la vez para la misma ruta ya no crean paradas duplicadas ni
  -- secuencias repetidas: el segundo espera al primero y ve su parada.
  select * into r from rutas where id = rid for update;
  if not found or r.estado not in ('simulada', 'aprobada', 'publicada', 'en_cargue', 'liberada', 'en_ruta') then return; end if;
  select valor into regla from reglas where clave = 'cobro_parada';
  if coalesce((regla->>'activo')::boolean, true) is false then return; end if;
  select count(*) filter (where estado <> 'anulado'), count(*) filter (where estado = 'pendiente'), count(*) filter (where estado in ('recibido', 'entregado')),
         coalesce(sum(monto) filter (where estado <> 'anulado'), 0), string_agg(coalesce(documento, forma), ', ') filter (where estado <> 'anulado')
    into activos, pend, recib, tot, docs from cobros where ruta_id = rid and cliente_id = cid;
  hay_entrega := exists (select 1 from paradas where ruta_id = rid and cliente_id = cid and tipo = 'entrega');
  select * into p from paradas where ruta_id = rid and cliente_id = cid and tipo = 'servicio' and subtipo = 'cobro' order by secuencia limit 1;

  -- sobra la parada: sin cobros vivos o el cliente ya se visita por una entrega
  if p.id is not null and (activos = 0 or hay_entrega) then
    if p.estado = 'pendiente' then delete from paradas where id = p.id; end if;
    return;
  end if;
  -- cobros gestionados: la parada se cierra sola
  if p.id is not null then
    if pend = 0 and p.estado in ('pendiente', 'en_sitio') then
      update paradas set estado = case when recib > 0 then 'atendida' else 'no_entregada' end, checkout_at = now(),
             resultado = case when recib > 0 then 'Cobro recibido' else 'Cobro NO recibido' end || ' · ' || coalesce(docs, '')
       where id = p.id;
    elsif pend > 0 and coalesce(current_setting('dgp.cobros', true), '') <> '1' then   -- la oficina cambió monto/documento
      update paradas set notas = format('💵 Cobrar B/. %s · %s', to_char(tot, 'FM999G999D00'), coalesce(docs, '')) || coalesce(substring(p.notas from ' · SIN COORDENADAS.*$'), ''),
             referencia = docs
       where id = p.id and estado = 'pendiente';
    end if;
    return;
  end if;
  if activos = 0 or pend = 0 or hay_entrega then return; end if;

  -- crear la parada
  select * into k from clientes where id = cid;
  xl := k.lat; xn := k.lng; dirtxt := k.direccion;
  if xl is null then
    select d.lat, d.lng, coalesce(d.direccion, dirtxt) into xl, xn, dirtxt from cliente_direcciones d where d.cliente_id = cid and d.lat is not null order by d.updated_at desc nulls last limit 1;
  end if;
  vel := coalesce((select (valor->>'valor')::double precision from reglas where clave = 'velocidad_media_kmh'), 24);
  dur := coalesce((regla->>'duracion_min')::int, 10);
  select b.lat, b.lng into bod from bodegas b order by (b.codigo = 'VA') desc limit 1;

  best_sec := null; best_cost := null; best_eta := null;
  if xl is not null then
    -- posiciones posibles: antes de cada parada pendiente, o al final (vuelta a bodega)
    for c in select * from paradas where ruta_id = rid and estado = 'pendiente' order by secuencia loop
      select * into a from paradas where ruta_id = rid and secuencia < c.secuencia order by secuencia desc limit 1;
      costo := dgp_private.km(coalesce(a.lat, bod.lat), coalesce(a.lng, bod.lng), xl, xn) + dgp_private.km(xl, xn, coalesce(c.lat, xl), coalesce(c.lng, xn))
             - dgp_private.km(coalesce(a.lat, bod.lat), coalesce(a.lng, bod.lng), coalesce(c.lat, xl), coalesce(c.lng, xn));
      if best_cost is null or costo < best_cost then
        best_cost := costo; best_sec := c.secuencia;
        t := coalesce(dgp_private.hm(a.eta) + coalesce(a.duracion_min, 15), dgp_private.hm(coalesce(r.hora_salida, '07:00')));
        best_eta := t + round(dgp_private.km(coalesce(a.lat, bod.lat), coalesce(a.lng, bod.lng), xl, xn) * 1.35 / vel * 60)::int;
      end if;
    end loop;
    select * into a from paradas where ruta_id = rid order by secuencia desc limit 1;
    if a.id is not null then
      costo := dgp_private.km(coalesce(a.lat, bod.lat), coalesce(a.lng, bod.lng), xl, xn) + dgp_private.km(xl, xn, bod.lat, bod.lng) - dgp_private.km(coalesce(a.lat, bod.lat), coalesce(a.lng, bod.lng), bod.lat, bod.lng);
      if best_cost is null or costo < best_cost then
        best_cost := costo; best_sec := null;
        best_eta := coalesce(dgp_private.hm(a.eta) + coalesce(a.duracion_min, 15), dgp_private.hm(coalesce(r.hora_salida, '07:00')))
                    + round(dgp_private.km(coalesce(a.lat, bod.lat), coalesce(a.lng, bod.lng), xl, xn) * 1.35 / vel * 60)::int;
      end if;
    end if;
  end if;

  if best_sec is null then
    best_sec := coalesce((select max(secuencia) from paradas where ruta_id = rid), 0) + 1;
  else
    update paradas set secuencia = secuencia + 1 where ruta_id = rid and secuencia >= best_sec;
  end if;
  insert into paradas (ruta_id, secuencia, tipo, subtipo, cliente_id, pedido_id, lat, lng, eta, duracion_min, estado, notas, referencia, detalle)
  values (rid, best_sec, 'servicio', 'cobro', cid, null, xl, xn,
          case when best_eta is null then null else lpad(((best_eta / 60) % 24)::text, 2, '0') || ':' || lpad((best_eta % 60)::text, 2, '0') end,
          dur, 'pendiente',
          format('💵 Cobrar B/. %s · %s', to_char(tot, 'FM999G999D00'), coalesce(docs, '')) || case when xl is null then ' · SIN COORDENADAS: ubicar por dirección: ' || coalesce(dirtxt, 'sin dirección') else '' end,
          docs, jsonb_build_object('direccion', dirtxt));
end $$;

-- ===== N2: usuario de bodega ↔ persona sin vínculo ambiguo por nombre =====
create or replace function dgp_private.perfil_persona() returns trigger language plpgsql security definer set search_path to 'public', 'pg_temp' as $$
declare roles_op text[] := array['bodega','encargado_bodega']; candidatos uuid[];
begin
  if new.rol = any(roles_op) then
    if new.persona_id is null then
      -- N2 (8-dic-2026): antes se tomaba con «limit 1» una persona cualquiera con ese nombre (sin distinguir mayúsculas).
      -- Ahora: 1) la de nombre exacto, si es una sola y está libre; 2) si no, la única que coincide sin mayúsculas/espacios;
      -- 3) si no hay ninguna, se crea; 4) si hay varias o la del mismo nombre ya es de otro usuario, se avisa (no se adivina).
      select coalesce(array_agg(id), '{}') into candidatos from personas where nombre = btrim(new.nombre) and rol = any(roles_op)
        and not exists (select 1 from perfiles f where f.persona_id = personas.id and f.id <> new.id);
      if coalesce(array_length(candidatos, 1), 0) <> 1 then
        select coalesce(array_agg(id), '{}') into candidatos from personas where lower(btrim(nombre)) = lower(btrim(new.nombre)) and rol = any(roles_op)
          and not exists (select 1 from perfiles f where f.persona_id = personas.id and f.id <> new.id);
      end if;
      if coalesce(array_length(candidatos, 1), 0) = 1 then
        new.persona_id := candidatos[1];
      elsif coalesce(array_length(candidatos, 1), 0) > 1 then
        raise exception 'Hay % personas de bodega llamadas «%»: vincula el usuario a mano a la que corresponda (Catálogo → Personas)', array_length(candidatos, 1), btrim(new.nombre);
      elsif exists (select 1 from personas where nombre = coalesce(nullif(btrim(new.nombre), ''), new.email) and rol = new.rol) then
        raise exception 'La persona «%» de bodega ya está vinculada a otro usuario: usa un nombre distinto', btrim(new.nombre);
      end if;
      if new.persona_id is null then
        insert into personas (nombre, rol, telefono, activo) values (coalesce(nullif(btrim(new.nombre), ''), new.email), new.rol, new.telefono, new.activo)
        returning id into new.persona_id;
      end if;
    end if;
    update personas set nombre = coalesce(nullif(btrim(new.nombre), ''), nombre), rol = new.rol, telefono = coalesce(new.telefono, telefono), activo = new.activo
     where id = new.persona_id and rol = any(roles_op || array['ayudante']);   -- N2: nunca convierte a un conductor en bodega
  elsif tg_op = 'UPDATE' and old.rol = any(roles_op) and old.persona_id is not null then
    update personas set activo = false where id = old.persona_id;   -- dejó de ser de bodega: ya no sale como armador
  end if;
  return new;
end $$;

-- ===== B2: cupo diario de la IA por usuario (lo consume la Edge Function "ia" con service_role) =====
create table if not exists dgp_private.ia_uso (
  user_id uuid not null,
  fecha date not null default (now() at time zone 'America/Panama')::date,
  llamadas int not null default 0,
  primary key (user_id, fecha)
);
alter table dgp_private.ia_uso enable row level security;
create or replace function public.ia_consumir(uid uuid, limite int)
returns boolean language plpgsql security definer set search_path to 'public', 'pg_temp' as $$
declare n int;
begin
  insert into dgp_private.ia_uso as u (user_id, fecha, llamadas) values (uid, (now() at time zone 'America/Panama')::date, 1)
  on conflict (user_id, fecha) do update set llamadas = u.llamadas + 1
  where u.llamadas < limite
  returning llamadas into n;
  return n is not null;
end $$;
revoke all on function public.ia_consumir(uuid, int) from public, anon, authenticated;
grant execute on function public.ia_consumir(uuid, int) to service_role;

-- ===== A1: los colores solo pueden ser hexadecimales (se pintan dentro de atributos style de la torre) =====
do $$ declare t text; begin
  foreach t in array array['paquetes', 'rutas', 'vehiculos', 'zonas'] loop
    execute format('alter table public.%I drop constraint if exists ck_%s_color_hex', t, t);
    execute format('update public.%I set color = null where color is not null and color !~ %L', t, '^#([0-9a-fA-F]{3,4}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$');
    execute format('alter table public.%I add constraint ck_%s_color_hex check (color is null or color ~ %L)', t, t, '^#([0-9a-fA-F]{3,4}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$');
  end loop;
end $$;
