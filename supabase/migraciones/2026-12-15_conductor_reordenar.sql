-- DGP · 15-dic-2026 (Miguel): el conductor puede cambiar el orden de entrega de su viaje desde la app del teléfono.
-- 1) RPC conductor_reordenar(rid, orden): reordena SOLO las paradas pendientes (sin el almuerzo). Las atendidas, la que tiene
--    check-in abierto y el almuerzo no se mueven. Las posiciones (secuencia) y las horas estimadas (eta) de las pendientes se
--    reparten en el orden nuevo: la hora queda pegada a la posición, no al cliente, así la lista sigue en orden de hora.
--    Sube la versión del viaje y marca orden_manual (igual que «Configuración de rutas» con un viaje en ruta).
--    Las paradas que no vengan en «orden» (p. ej. la oficina agregó una mientras el teléfono estaba sin señal) quedan al final,
--    en su orden actual. Permiso: el conductor del viaje (ruta_propia) o quien tenga «planificar».
-- 2) guardia_conductor: durante esa RPC (marca local de la transacción dgp.reorden_conductor) deja cambiar solo secuencia y
--    eta de paradas, y version, cambios y orden_manual de rutas. Fuera de la RPC la guardia no cambia: el conductor sigue sin
--    poder escribir la secuencia directamente. PostgREST no permite fijar esa marca desde el cliente.
-- Idempotente.
create or replace function dgp_private.guardia_conductor() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
declare libres text[] := string_to_array(TG_ARGV[0], ','); trans text[] := string_to_array(coalesce(TG_ARGV[1], ''), ',');
begin
  if not dgp_private.es_usuario_app() or dgp_private.escribe(TG_TABLE_NAME) then return new; end if;
  -- 11-dic-2026: cambio en cascada desde otro trigger del sistema (no lo escribió el conductor)
  if pg_trigger_depth() > 1 then return new; end if;
  -- 15-dic-2026: reordenar desde la app (solo dentro de public.conductor_reordenar)
  if coalesce(current_setting('dgp.reorden_conductor', true), '') = 'si' then
    if TG_TABLE_NAME = 'paradas'
       and (to_jsonb(new) - array['secuencia', 'eta', 'updated_at']) = (to_jsonb(old) - array['secuencia', 'eta', 'updated_at']) then return new; end if;
    if TG_TABLE_NAME = 'rutas'
       and (to_jsonb(new) - array['version', 'cambios', 'orden_manual', 'updated_at']) = (to_jsonb(old) - array['version', 'cambios', 'orden_manual', 'updated_at']) then return new; end if;
  end if;
  if (to_jsonb(new) - libres) is distinct from (to_jsonb(old) - libres) then
    raise exception 'El conductor no puede modificar esos datos de %', TG_TABLE_NAME using errcode = '42501';
  end if;
  -- estado vía jsonb: PL/pgSQL resuelve new.estado aunque la tabla no lo tenga (pedido_lineas) y fallaría
  if 'estado' = any(libres) and (to_jsonb(new)->>'estado') is distinct from (to_jsonb(old)->>'estado')
     and not ((to_jsonb(old)->>'estado') || '>' || (to_jsonb(new)->>'estado')) = any(trans) then
    raise exception 'Cambio de estado no permitido para el conductor en %: % → %', TG_TABLE_NAME, to_jsonb(old)->>'estado', to_jsonb(new)->>'estado' using errcode = '42501';
  end if;
  return new;
end $$;

create or replace function public.conductor_reordenar(rid uuid, orden uuid[]) returns jsonb
language plpgsql security invoker set search_path = public, pg_temp as $$
declare r rutas; pos int[]; etas text[]; ids uuid[]; i int; n int := 0; k int; v int;
begin
  select * into r from rutas where id = rid;
  if not found then raise exception 'Viaje no encontrado o no es tuyo' using errcode = '42501'; end if;
  if not (dgp_private.ruta_propia(rid) or dgp_private.tiene('planificar')) then
    raise exception 'Solo el conductor del viaje puede cambiar su orden' using errcode = '42501';
  end if;
  if r.estado not in ('liberada', 'en_ruta') then raise exception 'Este viaje ya no se puede reordenar' using errcode = '22023'; end if;
  select array_agg(p.secuencia order by p.secuencia), array_agg(p.eta order by p.secuencia) into pos, etas
    from paradas p where p.ruta_id = rid and p.estado = 'pendiente' and p.tipo <> 'almuerzo';
  if pos is null then return jsonb_build_object('ok', true, 'cambiadas', 0, 'version', r.version); end if;
  select array_agg(x.id order by x.grp, x.k, x.sec) into ids from (
    select p.id, (o.k is null)::int as grp, coalesce(o.k, 0) as k, p.secuencia as sec
      from paradas p left join unnest(coalesce(orden, '{}'::uuid[])) with ordinality as o(id, k) on o.id = p.id
     where p.ruta_id = rid and p.estado = 'pendiente' and p.tipo <> 'almuerzo') x;
  perform set_config('dgp.reorden_conductor', 'si', true);
  for i in 1 .. array_length(ids, 1) loop
    update paradas set secuencia = pos[i], eta = etas[i]
     where id = ids[i] and (secuencia is distinct from pos[i] or eta is distinct from etas[i]);
    get diagnostics k = row_count; n := n + k;
  end loop;
  v := r.version;
  if n > 0 then
    update rutas set version = coalesce(version, 1) + 1, cambios = coalesce(cambios, 0) + 1, orden_manual = true
     where id = rid returning version into v;
  end if;
  perform set_config('dgp.reorden_conductor', '', true);
  return jsonb_build_object('ok', true, 'cambiadas', n, 'version', v);
end $$;
revoke execute on function public.conductor_reordenar(uuid, uuid[]) from public, anon;
grant execute on function public.conductor_reordenar(uuid, uuid[]) to authenticated;
