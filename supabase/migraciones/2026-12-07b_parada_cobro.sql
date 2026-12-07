-- 2026-12-07 · Cobro sin entrega = parada de la ruta.
-- Un cobro asignado a un viaje para un cliente que NO tiene entrega en ese viaje (p. ej. recoger un cheque) crea una parada
-- tipo «servicio», subtipo «cobro», para que el conductor la vea en su recorrido, haga check-in y gestione el cobro allí.
--   · Viaje abierto: la parada se inserta en la posición que menos desvío añade entre las paradas PENDIENTES
--     (inserción más barata, distancia en línea recta); hora estimada = parada anterior + su descarga + trayecto.
--   · Cliente sin coordenadas: va al final, con la dirección en la nota.
--   · Al marcar el cobro (recibido / no recibido) la parada se cierra sola. Si el cobro se anula o se mueve a otro viaje, o el
--     cliente ya tiene una entrega en el viaje, la parada pendiente se elimina.
-- Como es tipo «servicio», se conserva al rehacer la ruta (el planificador mantiene las paradas de servicio).

alter table paradas drop constraint if exists ck_paradas_subtipo;
alter table paradas add constraint ck_paradas_subtipo check (subtipo is null or subtipo in ('servicio', 'recogida', 'retiro', 'cobro'));

insert into reglas (clave, valor, descripcion, accion)
values ('cobro_parada', '{"activo": true, "duracion_min": 10}',
        'Cobro sin entrega: crea una parada en la ruta del conductor. duracion_min = tiempo estimado en el cliente.', 'rutas')
on conflict (clave) do nothing;

-- «HH:MM» → minutos del día (null si no hay hora)
create or replace function dgp_private.hm(t text) returns int language sql immutable set search_path to 'pg_temp' as $$
  select case when t ~ '^\d{1,2}:\d{2}' then split_part(t, ':', 1)::int * 60 + left(split_part(t, ':', 2), 2)::int else null end $$;

create or replace function dgp_private.sync_parada_cobro(rid uuid, cid uuid)
returns void language plpgsql security definer set search_path to 'public', 'pg_temp' as $$
declare r rutas; k clientes; p paradas; regla jsonb; activos int; pend int; recib int; hay_entrega boolean;
        xl double precision; xn double precision; dirtxt text; vel double precision; dur int;
        best_sec int; best_cost double precision; best_eta int; c record; a record; costo double precision; t int;
        bod record; tot numeric; docs text;
begin
  if rid is null or cid is null then return; end if;
  select * into r from rutas where id = rid;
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

create or replace function dgp_private.tr_cobro_parada() returns trigger language plpgsql security definer set search_path to 'public', 'pg_temp' as $$
begin
  if tg_op in ('UPDATE', 'DELETE') then perform dgp_private.sync_parada_cobro(old.ruta_id, old.cliente_id); end if;
  if tg_op in ('INSERT', 'UPDATE') and (tg_op = 'INSERT' or new.ruta_id is distinct from old.ruta_id or new.cliente_id is distinct from old.cliente_id or new.estado is distinct from old.estado or new.monto is distinct from old.monto) then
    perform dgp_private.sync_parada_cobro(new.ruta_id, new.cliente_id);
  end if;
  return null;
end $$;
drop trigger if exists tr_cobro_parada on cobros;
create trigger tr_cobro_parada after insert or update or delete on cobros for each row execute function dgp_private.tr_cobro_parada();

-- Cobros ya asignados a viajes abiertos
select dgp_private.sync_parada_cobro(x.ruta_id, x.cliente_id)
  from (select distinct c.ruta_id, c.cliente_id from cobros c join rutas r on r.id = c.ruta_id
         where c.estado = 'pendiente' and r.estado in ('simulada', 'aprobada', 'publicada', 'en_cargue', 'liberada', 'en_ruta')) x;
