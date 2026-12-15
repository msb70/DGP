-- DGP · 15-dic-2026 (Miguel): los paquetes que vuelven sin entregar se quedan en el camión, así que en su próximo viaje van
-- primero y en ESE camión. Si el cliente pidió otra fecha, la prioridad vale para esa fecha.
-- 1) paradas.fecha_reprogramada: fecha de entrega que pidió el cliente, opcional, al marcar «No entregada» (app del conductor o
--    cierre desde administración). registrar_entrega la valida (hoy en Panamá … +90 días) y la guarda.
-- 2) pedidos.vehiculo_preferido / retorno_de / retorno_at: el camión en el que volvió el paquete. Lo pone la recepción del camión.
-- 3) liberar_no_entregados (recepción):
--    · no entregado por causa logística: sin fecha → elegible con prioridad 1 y camión preferido; con fecha → diferido a esa fecha
--      con prioridad 1 y camión preferido (el motor lo planifica desde ese día);
--    · otra causa: excepción como antes, pero guarda la fecha pedida, la prioridad y el camión (si el ejecutivo lo libera, va primero);
--    · el faltante de una entrega parcial también queda con prioridad 1 y el camión en el que volvió.
--    El motor (app.js) y «Encajar nuevos» (encaje.js) ponen esos paquetes en ese camión si está libre ese día; si no, entran
--    con prioridad en cualquier camión de su ruta.
-- 4) Una sola vez: los paquetes devueltos en los últimos 7 días que siguen sin camión reciben su camión de retorno y prioridad 1.
-- Idempotente.

alter table public.paradas add column if not exists fecha_reprogramada date;
comment on column public.paradas.fecha_reprogramada is 'Fecha de entrega que pidió el cliente al no recibir (opcional). La recepción la pasa al pedido como fecha_programada.';
alter table public.pedidos add column if not exists vehiculo_preferido uuid references public.vehiculos(id) on delete set null;
alter table public.pedidos add column if not exists retorno_de text;
alter table public.pedidos add column if not exists retorno_at timestamptz;
comment on column public.pedidos.vehiculo_preferido is '15-dic-2026: camión en el que volvió sin entregar. El motor lo planifica primero en ese camión.';
comment on column public.pedidos.retorno_de is 'Viaje del que volvió sin entregar (código y fecha).';

-- El conductor puede escribir la fecha pedida en su parada (solo vía registrar_entrega; la guardia valida el resto)
drop trigger if exists tr_guardia_conductor on public.paradas;
create trigger tr_guardia_conductor before update on public.paradas for each row execute function dgp_private.guardia_conductor(
  'estado,checkin_at,checkin_lat,checkin_lng,distancia_checkin_m,checkout_at,fotos,foto,receptor,firma,firma_de,resultado,eta,updated_at,detalle,fecha_reprogramada',
  'pendiente>en_sitio,en_sitio>pendiente,pendiente>atendida,en_sitio>atendida,en_sitio>parcial,en_sitio>no_entregada,pendiente>parcial,pendiente>no_entregada');

create or replace function public.registrar_entrega(parada uuid, resultado text, datos jsonb, lineas jsonb default '[]'::jsonb) returns jsonb
language plpgsql security invoker set search_path = public, pg_temp as $$
declare s paradas; est_p text; est_ped text; l jsonb; n int; quien text; adm boolean := coalesce((datos->>'cierre_admin')::boolean, false);
        fr date; hoy_pa date := (now() at time zone 'America/Panama')::date;
begin
  select * into s from paradas where id = parada;
  if not found then raise exception 'Parada no encontrada o fuera de tus rutas' using errcode = '42501'; end if;
  est_p := case resultado when 'total' then 'atendida' when 'parcial' then 'parcial' when 'no' then 'no_entregada' end;
  est_ped := case resultado when 'total' then 'entregado' when 'parcial' then 'parcial' when 'no' then 'no_entregado' end;
  if est_p is null then raise exception 'Resultado de entrega inválido: %', resultado using errcode = '22023'; end if;
  if adm then
    if not dgp_private.tiene('seguimiento.incidencias') then raise exception 'No tienes permiso para cerrar paradas desde administración' using errcode = '42501'; end if;
    if resultado = 'parcial' then raise exception 'La entrega parcial se registra desde la app del conductor (pide las cantidades)' using errcode = '22023'; end if;
    if s.estado not in ('pendiente', 'en_sitio') then raise exception 'La parada ya está cerrada' using errcode = '22023'; end if;
    if length(trim(coalesce(datos->>'nota_admin', ''))) < 3 then raise exception 'Falta la nota: cómo se comprobó que el chofer está en sitio' using errcode = '22023'; end if;
    quien := 'administracion';
  else
    quien := case when registrar_entrega.resultado = 'no' then 'conductor' else 'receptor' end;   -- el parámetro se llama igual que la columna paradas.resultado
    if coalesce(datos->>'firma', '') !~ '^data:image/' then
      raise exception '%', case when resultado = 'no' then 'Falta la firma del conductor: sin firma no se registra la no entrega'
                                else 'Falta la firma de quien recibe: sin firma no se registra la entrega' end using errcode = '22023';
    end if;
  end if;
  if resultado <> 'no' and length(trim(coalesce(datos->>'receptor', ''))) < 2 then
    raise exception 'Falta el nombre de quien recibe' using errcode = '22023';
  end if;
  -- 15-dic-2026: fecha de entrega que pidió el cliente (opcional, solo en no entregada)
  if resultado = 'no' and nullif(trim(coalesce(datos->>'fecha_reprogramada', '')), '') is not null then
    begin fr := (datos->>'fecha_reprogramada')::date;
    exception when others then raise exception 'Fecha de entrega inválida: %', datos->>'fecha_reprogramada' using errcode = '22023'; end;
    if fr < hoy_pa then raise exception 'La fecha de entrega pedida no puede ser anterior a hoy' using errcode = '22023'; end if;
    if fr > hoy_pa + 90 then raise exception 'La fecha de entrega pedida pasa de 90 días: déjala en blanco y que el ejecutivo la programe' using errcode = '22023'; end if;
  end if;
  if resultado = 'parcial' then
    if jsonb_typeof(lineas) <> 'array' or jsonb_array_length(lineas) = 0 then raise exception 'La entrega parcial necesita las cantidades entregadas' using errcode = '22023'; end if;
    for l in select * from jsonb_array_elements(lineas) loop
      update pedido_lineas set entregado = (l->>'entregado')::int where id = (l->>'id')::uuid and pedido_id = s.pedido_id;
      get diagnostics n = row_count;
      if n <> 1 then raise exception 'La línea % no pertenece a este pedido o no tienes acceso', l->>'id' using errcode = '42501'; end if;
    end loop;
  end if;
  update paradas set estado = est_p, checkout_at = coalesce((datos->>'checkout_at')::timestamptz, now()), resultado = datos->>'resultado',
         receptor = datos->>'receptor', firma = case when adm then null else datos->>'firma' end, foto = datos->>'foto', fotos = datos->'fotos',
         firma_de = quien, fecha_reprogramada = fr
   where id = parada;
  get diagnostics n = row_count; if n <> 1 then raise exception 'No se pudo actualizar la parada' using errcode = '42501'; end if;
  if s.pedido_id is not null then
    update pedidos set estado = est_ped where id = s.pedido_id;
    get diagnostics n = row_count; if n <> 1 then raise exception 'No se pudo actualizar el pedido' using errcode = '42501'; end if;
  end if;
  return jsonb_build_object('parada', parada, 'estado', est_p, 'fecha_reprogramada', fr);
end $$;
revoke execute on function public.registrar_entrega(uuid, text, jsonb, jsonb) from public, anon;
grant execute on function public.registrar_entrega(uuid, text, jsonb, jsonb) to authenticated;

-- Recepción: no entregados (reintento / excepción, con camión de retorno, prioridad y fecha pedida) y faltantes de las parciales
create or replace function dgp_private.liberar_no_entregados(rid uuid, quien text default 'sistema') returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare x record; cod text; reint int := 0; exc int := 0; falt int := 0; dif int := 0; r rutas; placa text; ret text; nid uuid; logi boolean;
begin
  select * into r from rutas where id = rid;
  if not found then return jsonb_build_object('reintento', 0, 'excepcion', 0, 'faltantes', 0, 'con_fecha', 0); end if;
  select v.placa into placa from vehiculos v where v.id = r.vehiculo_id;
  ret := format('%s (%s)', r.codigo, to_char(r.fecha, 'DD/MM'));
  for x in select p.id, p.numero_so, p.numero_factura, s.resultado, s.fecha_reprogramada
             from pedidos p left join lateral (select resultado, fecha_reprogramada from paradas s where s.pedido_id = p.id and s.ruta_id = rid order by s.checkout_at desc nulls last limit 1) s on true
            where p.ruta_id = rid and p.estado = 'no_entregado' loop
    select c.codigo into cod from causas_entrega c where coalesce(x.resultado, '') ilike '%' || c.nombre || '%' order by length(c.nombre) desc limit 1;
    logi := cod in ('cerrado', 'sin_autorizado', 'sin_tiempo', 'acceso');
    if logi and x.fecha_reprogramada is not null then
      update pedidos set ruta_id = null, estado = 'diferido', fijado = false, fecha_programada = x.fecha_reprogramada, prioridad = 1,
             vehiculo_preferido = r.vehiculo_id, retorno_de = ret, retorno_at = now(),
             causa = format('Retorno en %s: no entregado en %s · el cliente pidió el %s: se planifica ese día con prioridad · %s',
                            coalesce(placa, 'su camión'), ret, to_char(x.fecha_reprogramada, 'DD/MM/YYYY'), coalesce(x.resultado, 'sin causa'))
       where id = x.id;
      reint := reint + 1; dif := dif + 1;
    elsif logi then
      update pedidos set ruta_id = null, estado = 'elegible', fijado = false, fecha_programada = null, prioridad = 1,
             vehiculo_preferido = r.vehiculo_id, retorno_de = ret, retorno_at = now(),
             causa = format('Retorno en %s: no entregado en %s · va primero en el próximo viaje de ese camión · %s',
                            coalesce(placa, 'su camión'), ret, coalesce(x.resultado, 'sin causa'))
       where id = x.id;
      reint := reint + 1;
    else
      update pedidos set ruta_id = null, estado = 'en_excepcion', fijado = false, fecha_programada = x.fecha_reprogramada, prioridad = 1,
             vehiculo_preferido = r.vehiculo_id, retorno_de = ret, retorno_at = now(),
             causa = format('No entregado en %s: revisar con el ejecutivo%s · %s', ret,
                            case when x.fecha_reprogramada is not null then ' · el cliente pidió el ' || to_char(x.fecha_reprogramada, 'DD/MM/YYYY') else '' end,
                            coalesce(x.resultado, 'sin causa'))
       where id = x.id;
      exc := exc + 1;
    end if;
    insert into auditoria (entidad, entidad_id, accion, detalle, actor, automatico)
    values ('pedidos', x.id, 'liberado_no_entregado', format('%s: no entregado en %s → %s · camión de retorno %s, prioridad 1%s · %s',
            coalesce(x.numero_factura, x.numero_so), ret,
            case when not logi then 'excepción' when x.fecha_reprogramada is not null then 'diferido' else 'elegible (reintento)' end,
            coalesce(placa, '—'),
            case when x.fecha_reprogramada is not null then ' · fecha pedida ' || to_char(x.fecha_reprogramada, 'DD/MM/YYYY') else '' end,
            coalesce(x.resultado, '')), quien, true);
  end loop;
  -- 14-dic-2026: entregas parciales → faltante elegible; 15-dic: con prioridad y el camión en el que volvió
  for x in select p.id from pedidos p where p.ruta_id = rid and p.estado = 'parcial' loop
    nid := dgp_private.crear_faltante(x.id, rid, quien);
    if nid is not null then
      update pedidos set prioridad = 1, vehiculo_preferido = r.vehiculo_id, retorno_de = ret, retorno_at = now() where id = nid;
      falt := falt + 1;
    end if;
  end loop;
  return jsonb_build_object('reintento', reint, 'excepcion', exc, 'faltantes', falt, 'con_fecha', dif);
end $$;
revoke execute on function dgp_private.liberar_no_entregados(uuid, text) from public, anon, authenticated;

-- Una sola vez: devueltos en los últimos 7 días que siguen sin camión
with ult as (
  select distinct on (s.pedido_id) s.pedido_id, s.ruta_id, r.vehiculo_id, r.codigo, r.fecha
    from paradas s join rutas r on r.id = s.ruta_id
   where s.estado = 'no_entregada' and r.fecha >= current_date - 7
   order by s.pedido_id, s.checkout_at desc nulls last)
update pedidos p set vehiculo_preferido = u.vehiculo_id, retorno_de = format('%s (%s)', u.codigo, to_char(u.fecha, 'DD/MM')), retorno_at = now(), prioridad = 1
  from ult u
 where p.id = u.pedido_id and p.ruta_id is null and p.vehiculo_preferido is null and p.estado in ('elegible', 'diferido', 'en_excepcion');

with fa as (
  select f.id, r.vehiculo_id, r.codigo, r.fecha
    from pedidos f join pedidos o on o.id = f.faltante_de join rutas r on r.id = o.ruta_id
   where f.ruta_id is null and f.vehiculo_preferido is null and f.estado in ('elegible', 'diferido', 'en_excepcion') and r.fecha >= current_date - 7)
update pedidos p set vehiculo_preferido = fa.vehiculo_id, retorno_de = format('%s (%s)', fa.codigo, to_char(fa.fecha, 'DD/MM')), retorno_at = now(), prioridad = 1
  from fa where p.id = fa.id;
