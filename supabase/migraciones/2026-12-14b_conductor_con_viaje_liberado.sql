-- DGP · 14-dic-2026 (Miguel): se puede asignar un conductor que ya lleva un viaje LIBERADO en otro camión,
-- pero solo quien tiene el permiso «conductor.cambiar». Antes se bloqueaba siempre («lleva viajes ya liberados en otro camión»).
-- Con el permiso: el conductor conserva sus viajes liberados del otro camión (los hará también) y ese camión no pierde
-- su conductor si tiene viajes liberados con él. Sin el permiso, el bloqueo sigue igual. Queda en conductor_cambios y auditoría.

create or replace function public.asignar_conductor(rid uuid, nombre text, motivo text default null, autorizado text default null) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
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
  if cambio then autorizado := dgp_private.nombre_usuario(); end if;
  perform dgp_private.validar_cambio_conductor(cambio, motivo, autorizado);
  if not exists (select 1 from personas p where p.nombre = n and p.rol = 'conductor' and coalesce(p.activo, true)) then
    raise exception 'El conductor % no existe o no está activo (Catálogo → Personas)', n;
  end if;
  if r.vehiculo_id is null then raise exception 'La ruta % no tiene vehículo', r.codigo; end if;
  select * into v from vehiculos where id = r.vehiculo_id for update;
  select string_agg(x.codigo || ' (' || x.fecha || ')', ', ' order by x.fecha, x.codigo) into libs from rutas x
   where x.conductor = n and x.vehiculo_id <> r.vehiculo_id and x.estado = 'liberada';
  if libs is not null and not dgp_private.tiene('conductor.cambiar') then
    raise exception '% lleva viajes ya liberados en otro camión: %. Solo quien tiene el permiso «Cambiar o quitar el conductor» puede asignarlo igual', n, libs;
  end if;
  perform set_config('dgp.cambio_conductor', '1', true);
  select coalesce(array_agg(x.placa order by x.placa), '{}') into quitado from vehiculos x where x.conductor = n and x.id <> r.vehiculo_id
     and not exists (select 1 from rutas y where y.vehiculo_id = x.id and y.conductor = n and y.estado = 'liberada');
  update vehiculos x set conductor = null where x.conductor = n and x.id <> r.vehiculo_id
     and not exists (select 1 from rutas y where y.vehiculo_id = x.id and y.conductor = n and y.estado = 'liberada');
  with u as (update rutas set conductor = null, updated_at = now()
              where conductor = n and vehiculo_id <> r.vehiculo_id and estado = any(abiertas) and estado <> 'liberada'
              returning codigo || ' ' || to_char(fecha, 'DD/MM') as codigo)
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
    format('%s (%s): conductor %s → %s%s%s%s%s', r.codigo, v.placa, coalesce(ant, '—'), n,
      case when cambio then format(' · motivo: %s · autorizó: %s', trim(motivo), trim(autorizado)) else '' end,
      case when array_length(quitado, 1) > 0 then ' · se quitó de ' || array_to_string(quitado, ', ') else '' end,
      case when array_length(vaciadas, 1) > 0 then ' · quedan sin conductor ' || array_to_string(vaciadas, ', ') else '' end,
      case when libs is not null then ' · conserva sus viajes liberados en otro camión: ' || libs else '' end),
    coalesce(dgp_private.nombre_usuario(), 'sistema'), false);
  return jsonb_build_object('ok', true, 'placa', v.placa, 'quitado_de', quitado, 'rutas_actualizadas', coalesce(array_length(puestas, 1), 0), 'rutas', puestas,
    'rutas_sin_conductor', coalesce(array_length(vaciadas, 1), 0), 'vaciadas', vaciadas, 'cambio', cambio, 'conserva_liberadas', libs);
end $$;

create or replace function public.asignar_conductor_vehiculo(vid uuid, nombre text, motivo text default null, autorizado text default null) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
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
    if libs is not null and not dgp_private.tiene('conductor.cambiar') then
      raise exception '% lleva viajes ya liberados en otro camión: %. Solo quien tiene el permiso «Cambiar o quitar el conductor» puede asignarlo igual', n, libs;
    end if;
  end if;
  perform set_config('dgp.cambio_conductor', '1', true);
  if n is not null then
    select coalesce(array_agg(x.placa order by x.placa), '{}') into quitado from vehiculos x where x.conductor = n and x.id <> vid
       and not exists (select 1 from rutas y where y.vehiculo_id = x.id and y.conductor = n and y.estado = 'liberada');
    update vehiculos x set conductor = null where x.conductor = n and x.id <> vid
       and not exists (select 1 from rutas y where y.vehiculo_id = x.id and y.conductor = n and y.estado = 'liberada');
    with u as (update rutas set conductor = null, updated_at = now()
                where conductor = n and vehiculo_id <> vid and estado = any(abiertas) and estado <> 'liberada'
                returning codigo || ' ' || to_char(fecha, 'DD/MM') as codigo)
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
    format('Camión %s: conductor %s → %s%s · viajes abiertos: %s%s%s%s', v.placa, coalesce(ant, '—'), coalesce(n, 'sin conductor'),
      case when cambio then format(' · motivo: %s · autorizó: %s', trim(motivo), trim(autorizado)) else '' end,
      coalesce(nullif(array_to_string(puestas, ', '), ''), 'ninguno'),
      case when array_length(quitado, 1) > 0 then ' · se quitó de ' || array_to_string(quitado, ', ') else '' end,
      case when array_length(vaciadas, 1) > 0 then ' · quedan sin conductor ' || array_to_string(vaciadas, ', ') else '' end,
      case when libs is not null then ' · conserva sus viajes liberados en otro camión: ' || libs else '' end),
    coalesce(dgp_private.nombre_usuario(), 'sistema'), false);
  return jsonb_build_object('ok', true, 'placa', v.placa, 'quitado_de', quitado, 'rutas_actualizadas', coalesce(array_length(puestas, 1), 0), 'rutas', puestas,
    'rutas_sin_conductor', coalesce(array_length(vaciadas, 1), 0), 'vaciadas', vaciadas, 'cambio', cambio, 'conserva_liberadas', libs);
end $$;
