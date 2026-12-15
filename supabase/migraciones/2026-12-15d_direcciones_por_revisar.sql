-- DGP · 15-dic-2026 (Miguel): direcciones no confirmadas.
-- Revisión de las 39 paradas «aproximadas» del 15 y 16-dic: 10 estaban a más de 1,5 km del lugar real (hasta 157 km) porque el
-- geocodificador devolvía el centro del país, de la provincia o del pueblo, o una calle homónima, y se guardaba como «aproximada».
-- 1) dgp_private.fijar_ubicacion(): una sola forma de corregir una dirección. Cambia la dirección, TODAS las órdenes abiertas que
--    la usan (también las que ya van en un camión), las paradas pendientes de esas órdenes y sube la versión de los viajes
--    liberados o en ruta para que la app del conductor recargue el punto. Antes solo se propagaba a órdenes sin camión.
-- 2) public.confirmar_ubicacion_direccion(): la usa la Torre («Direcciones por revisar» y 📍 en Pedidos). Permiso planificar o
--    catalogo.editar.
-- 3) GPS de la entrega: solo fija la ubicación si queda a ≤ 2 km de la aproximada (antes 20 km; caso TIGO: se validó un punto en
--    Clayton para una dirección de Costa del Este). Si la dirección es «dudosa» o el GPS queda más lejos, NO se guarda: queda
--    como propuesta (gps_lat/gps_lng) para aceptarla en «Direcciones por revisar».
-- 4) Regla control_zona y RPC puntos_zona(): la validación manda a excepción una dirección no confirmada que cae lejos de las
--    entregas confirmadas de su ruta.
-- 5) dgp_private.geo_revisar_lanzar(): lanza desde la base la revisión de las «aproximadas» con la búsqueda nueva (función geo).
-- Idempotente.

alter table public.cliente_direcciones
  add column if not exists gps_lat double precision,
  add column if not exists gps_lng double precision,
  add column if not exists gps_at timestamptz,
  add column if not exists gps_detalle text;

create or replace function dgp_private.fijar_ubicacion(p_dir uuid, p_lat double precision, p_lng double precision,
  p_estado text, p_fuente text, p_detalle text, p_actor text) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare d cliente_direcciones; n_ped int := 0; n_par int := 0; n_rut int := 0; rids uuid[];
begin
  if p_lat is null or p_lng is null or p_lat not between 7 and 9.7 or p_lng not between -83.1 and -77.1 then
    raise exception 'La ubicación queda fuera de Panamá' using errcode = '22023';
  end if;
  select * into d from cliente_direcciones where id = p_dir for update;
  if not found then raise exception 'Dirección no encontrada' using errcode = 'P0002'; end if;
  update cliente_direcciones set lat = p_lat, lng = p_lng, geo_estado = p_estado, geo_fuente = p_fuente, geo_detalle = left(p_detalle, 300),
         geo_at = now(), gps_lat = null, gps_lng = null, gps_at = null, gps_detalle = null, updated_at = now()
   where id = p_dir;
  update pedidos set entrega_lat = p_lat, entrega_lng = p_lng, entrega_geo_estado = p_estado, updated_at = now()
   where direccion_id = p_dir and encomienda_id is null and estado not in ('entregado', 'parcial', 'cancelado', 'entregado_zoho');
  get diagnostics n_ped = row_count;
  with u as (
    update paradas s set lat = p_lat, lng = p_lng
      from pedidos p
     where p.id = s.pedido_id and p.direccion_id = p_dir and p.encomienda_id is null and s.estado = 'pendiente' and s.tipo = 'entrega'
       and (s.lat is distinct from p_lat or s.lng is distinct from p_lng)
    returning s.ruta_id)
  select array_agg(distinct ruta_id), count(*) into rids, n_par from u;
  if rids is not null then
    update rutas set version = coalesce(version, 1) + 1, cambios = coalesce(cambios, 0) + 1, updated_at = now()
     where id = any(rids) and estado in ('liberada', 'en_ruta');
    get diagnostics n_rut = row_count;
  end if;
  insert into auditoria (entidad, entidad_id, accion, detalle, actor, automatico)
  values ('cliente_direcciones', p_dir, 'ubicacion_fijada',
          left(format('%s → %s, %s (%s) · %s órdenes, %s paradas, %s viajes avisados · %s', left(d.direccion, 120),
               round(p_lat::numeric, 6), round(p_lng::numeric, 6), p_estado, n_ped, n_par, n_rut, coalesce(p_detalle, '')), 1000),
          coalesce(p_actor, 'sistema'), p_actor is null);
  return jsonb_build_object('ok', true, 'pedidos', n_ped, 'paradas', n_par, 'viajes', n_rut);
end $$;
revoke all on function dgp_private.fijar_ubicacion(uuid, double precision, double precision, text, text, text, text) from public, anon, authenticated;

create or replace function public.confirmar_ubicacion_direccion(dir uuid, lat double precision, lng double precision, nota text default null)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare quien text := coalesce(dgp_private.mi_nombre(), 'torre');
begin
  if not (dgp_private.tiene('planificar') or dgp_private.tiene('catalogo.editar')) then
    raise exception 'Tu rol no puede confirmar ubicaciones' using errcode = '42501';
  end if;
  return dgp_private.fijar_ubicacion(dir, lat, lng, 'validada', 'manual',
    format('Confirmada por %s en la torre de control%s', quien, case when nullif(trim(nota), '') is not null then ': ' || left(trim(nota), 160) else '' end), quien);
end $$;
revoke all on function public.confirmar_ubicacion_direccion(uuid, double precision, double precision, text) from public, anon;
grant execute on function public.confirmar_ubicacion_direccion(uuid, double precision, double precision, text) to authenticated;

-- GPS de la entrega (ver 2026-11-17 y 2026-12-03f): máximo 2 km y propuesta en vez de fijar cuando no es seguro
update reglas set valor = jsonb_set(coalesce(valor, '{}'::jsonb), '{max_km}', '2'::jsonb),
       descripcion = 'En la primera entrega a una dirección sin coordenada exacta, el GPS del check-in del conductor pasa a ser su coordenada (validada) si queda a ≤ max_km de la aproximada. Más lejos, o si la dirección es «dudosa», queda como propuesta en «Direcciones por revisar». 15-dic-2026: 2 km (antes 20).'
 where clave = 'gps_entrega';

create or replace function dgp_private.gps_entrega() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
declare p pedidos; d cliente_direcciones; regla jsonb; sosp jsonb; maxkm double precision; dist double precision; cond text; cli text;
begin
  if new.pedido_id is null or new.checkin_lat is null or new.checkin_lng is null then return new; end if;
  if new.estado not in ('atendida', 'parcial') or old.estado in ('atendida', 'parcial') then return new; end if;
  select valor into regla from reglas where clave = 'gps_entrega';
  if coalesce((regla->>'activo')::boolean, true) is false then return new; end if;
  select valor into sosp from reglas where clave = 'coordenada_sospechosa';
  maxkm := coalesce((regla->>'max_km')::double precision, 2);
  select * into p from pedidos where id = new.pedido_id;
  if p.direccion_id is null or p.encomienda_id is not null then return new; end if;
  select * into d from cliente_direcciones where id = p.direccion_id for update;
  if not found then return new; end if;
  select r.conductor into cond from rutas r where r.id = new.ruta_id;
  select c.nombre into cli from clientes c where c.id = p.cliente_id;
  if d.geo_estado in ('validada', 'manual', 'automatica') then
    if d.lat is not null then
      dist := dgp_private.km(d.lat, d.lng, new.checkin_lat, new.checkin_lng) * 1000;
      if dist > coalesce((sosp->>'metros_validada')::double precision, 300) then
        insert into alertas (tipo, severidad, titulo, detalle, entidad, destinatario)
        values ('coordenada', 'alta', format('%s: entrega a %s m de la ubicación guardada de %s', p.numero_so, round(dist::numeric), coalesce(cli, 'el cliente')),
                left(format('%s registró la entrega a %s m de la ubicación confirmada de «%s». La ubicación guardada viene de: %s. Una de las dos no es real: revisar en «Direcciones por revisar».',
                       coalesce(cond, 'El conductor'), round(dist::numeric), left(d.direccion, 120), coalesce(d.geo_detalle, d.geo_fuente, 'sin detalle')), 1000),
                'pedido', 'Torre de control');
        update cliente_direcciones set gps_lat = new.checkin_lat, gps_lng = new.checkin_lng, gps_at = coalesce(new.checkin_at, now()),
               gps_detalle = left(format('GPS de %s al entregar %s · %s m de la confirmada', coalesce(cond, 'el conductor'), p.numero_so, round(dist::numeric)), 300)
         where id = d.id;
      end if;
    end if;
    return new;
  end if;
  if new.checkin_lat not between 7 and 9.7 or new.checkin_lng not between -83.1 and -77.1 then return new; end if;
  if d.lat is not null then dist := dgp_private.km(d.lat, d.lng, new.checkin_lat, new.checkin_lng); end if;
  -- dudosa (el buscador solo ubicó una zona) o GPS lejos de la aproximada: no se fija, queda como propuesta
  if d.geo_estado in ('dudosa', 'no_encontrada') or (dist is not null and dist > maxkm) then
    update cliente_direcciones set gps_lat = new.checkin_lat, gps_lng = new.checkin_lng, gps_at = coalesce(new.checkin_at, now()),
           gps_detalle = left(format('GPS de %s al entregar %s (%s)%s', coalesce(cond, 'el conductor'), p.numero_so,
                         to_char(coalesce(new.checkin_at, now()) at time zone 'America/Panama', 'DD-MM-YYYY HH24:MI'),
                         case when dist is not null then format(' · %s km de la referencia', round(dist::numeric, 1)) else '' end), 300),
           updated_at = now()
     where id = d.id;
    insert into alertas (tipo, severidad, titulo, detalle, entidad, destinatario)
    values ('direccion', 'media', format('%s: confirmar la ubicación de %s', p.numero_so, coalesce(cli, 'el cliente')),
            left(format('El GPS de la entrega de %s %s. No se guardó como ubicación: aceptarlo o corregirlo en «Direcciones por revisar».',
                 coalesce(cond, 'el conductor'),
                 case when d.geo_estado in ('dudosa', 'no_encontrada') then format('es la única referencia real de «%s» (el buscador solo ubicó la zona)', left(d.direccion, 120))
                      else format('quedó a %s km de la coordenada aproximada de «%s»', round(dist::numeric, 1), left(d.direccion, 120)) end), 1000),
            'pedido', 'Torre de control');
    return new;
  end if;
  update cliente_direcciones set lat = new.checkin_lat, lng = new.checkin_lng, geo_estado = 'validada', geo_fuente = 'gps_entrega',
         geo_detalle = left(format('GPS de %s al entregar %s (%s)%s', coalesce(cond, 'el conductor'), p.numero_so, to_char(coalesce(new.checkin_at, now()) at time zone 'America/Panama', 'DD-MM-YYYY HH24:MI'),
                       case when dist is not null then format(' · %s km de la aproximada', round(dist::numeric, 1)) else '' end), 300),
         geo_at = now(), gps_lat = null, gps_lng = null, gps_at = null, gps_detalle = null, updated_at = now()
   where id = d.id;
  insert into auditoria (entidad, accion, detalle, actor, automatico)
  values ('cliente_direcciones', 'gps_entrega', format('Coordenada fijada por GPS de entrega: %s · %s · %s', p.numero_so, coalesce(cond, 'conductor'), left(d.direccion, 150)), 'conductor (GPS)', true);
  return new;
end $$;

-- Control de zona en la validación de elegibilidad
insert into reglas (clave, valor, descripcion, accion)
values ('control_zona', '{"activo": true, "km": 15, "minimo_puntos": 3}',
        'Una dirección no confirmada (aproximada) que cae a más de «km» de la entrega confirmada más cercana de su misma ruta va a excepción («Dirección fuera de la zona de su ruta»). Se aplica si la ruta tiene al menos «minimo_puntos» entregas confirmadas.', 'coordenadas')
on conflict (clave) do nothing;

-- Puntos de referencia por ruta: entregas con ubicación confirmada de los últimos 120 días (redondeadas a ~100 m)
create or replace function public.puntos_zona() returns table (zona_codigo text, lat double precision, lng double precision)
language sql stable security invoker set search_path = public, pg_temp as $$
  select distinct p.zona_codigo, round(p.entrega_lat::numeric, 3)::double precision, round(p.entrega_lng::numeric, 3)::double precision
    from pedidos p
   where p.zona_codigo is not null and p.entrega_lat is not null and p.encomienda_id is null
     and p.entrega_geo_estado in ('validada', 'manual', 'automatica')
     and p.created_at > now() - interval '120 days'
$$;
revoke all on function public.puntos_zona() from public, anon;
grant execute on function public.puntos_zona() to authenticated;

-- Lanza la revisión de «aproximadas» en la función geo (mismo secreto y llave que el cron de Zoho)
create or replace function dgp_private.geo_revisar_lanzar(p_lote int default 30, p_desde timestamptz default now()) returns bigint
language plpgsql security definer set search_path = public, pg_temp as $$
declare z record;
begin
  select * into z from dgp_private.zoho_cron where id = 1;
  if not found or z.dispatch_url is null then raise exception 'Falta la configuración del cron (dgp_private.zoho_cron)'; end if;
  return net.http_post(url := regexp_replace(z.dispatch_url, '/functions/v1/[^/]+$', '/functions/v1/geo'),
    body := jsonb_build_object('accion', 'revisar_aproximadas', 'lote', p_lote, 'desde', p_desde),
    headers := jsonb_build_object('Content-Type', 'application/json', 'x-dgp-cron', z.cron_secret, 'Authorization', 'Bearer ' || z.apikey, 'apikey', z.apikey),
    timeout_milliseconds := 150000);
end $$;
revoke all on function dgp_private.geo_revisar_lanzar(int, timestamptz) from public, anon, authenticated;
