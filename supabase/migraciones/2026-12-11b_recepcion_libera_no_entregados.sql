-- DGP · 11-dic-2026 (Miguel): al recibir el camión, cada paquete «No entregado» deja de quedar pegado al viaje cerrado.
-- Causa logística (cliente cerrado, sin persona autorizada, no se llegó a tiempo, acceso restringido) → vuelve a «Elegible»
-- sin camión (reintento: se puede encajar otro día). Cualquier otra causa (rechazo, no pidió, pago, precio, producto,
-- dirección, otra…) → «En excepción» para que el ejecutivo decida. El historial (parada, causa, firma, fotos) queda en el
-- viaje original. Idempotente.
create or replace function dgp_private.liberar_no_entregados(rid uuid, quien text default 'sistema') returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare x record; cod text; reint int := 0; exc int := 0; r rutas;
begin
  select * into r from rutas where id = rid;
  if not found then return jsonb_build_object('reintento', 0, 'excepcion', 0); end if;
  for x in select p.id, p.numero_so, p.numero_factura, s.resultado
             from pedidos p left join lateral (select resultado from paradas s where s.pedido_id = p.id and s.ruta_id = rid order by s.checkout_at desc nulls last limit 1) s on true
            where p.ruta_id = rid and p.estado = 'no_entregado' loop
    select c.codigo into cod from causas_entrega c where coalesce(x.resultado, '') ilike '%' || c.nombre || '%' order by length(c.nombre) desc limit 1;
    if cod in ('cerrado', 'sin_autorizado', 'sin_tiempo', 'acceso') then
      update pedidos set ruta_id = null, estado = 'elegible', fijado = false, fecha_programada = null,
             causa = format('Reintento: no entregado en %s (%s) · %s', r.codigo, to_char(r.fecha, 'DD/MM'), coalesce(x.resultado, 'sin causa'))
       where id = x.id;
      reint := reint + 1;
    else
      update pedidos set ruta_id = null, estado = 'en_excepcion', fijado = false, fecha_programada = null,
             causa = format('No entregado en %s (%s): revisar con el ejecutivo · %s', r.codigo, to_char(r.fecha, 'DD/MM'), coalesce(x.resultado, 'sin causa'))
       where id = x.id;
      exc := exc + 1;
    end if;
    insert into auditoria (entidad, entidad_id, accion, detalle, actor, automatico)
    values ('pedidos', x.id, 'liberado_no_entregado', format('%s: no entregado en %s (%s) → %s · %s', coalesce(x.numero_factura, x.numero_so), r.codigo, r.fecha,
            case when cod in ('cerrado', 'sin_autorizado', 'sin_tiempo', 'acceso') then 'elegible (reintento)' else 'excepción' end, coalesce(x.resultado, '')), quien, true);
  end loop;
  return jsonb_build_object('reintento', reint, 'excepcion', exc);
end $$;
revoke execute on function dgp_private.liberar_no_entregados(uuid, text) from public, anon, authenticated;

create or replace function public.registrar_recepcion(rid uuid, recibe text, firma_recibe text, firma_conductor text, devoluciones jsonb DEFAULT '[]'::jsonb, resumen jsonb DEFAULT '{}'::jsonb, observaciones text DEFAULT NULL::text, odometro numeric DEFAULT NULL::numeric, pallets_retorno integer DEFAULT NULL::integer, pallets_buen_estado boolean DEFAULT NULL::boolean)
 returns jsonb language plpgsql security definer set search_path to 'public', 'pg_temp' as $function$
declare r record; v record; nid uuid; dif int := 0; quien text := coalesce(dgp_private.nombre_usuario(), 'sistema'); d jsonb; lib jsonb;
begin
  if not dgp_private.tiene('recepcion.registrar') then raise exception 'Recibir camiones requiere el permiso «recepcion.registrar»'; end if;
  select * into r from rutas where id = rid for update;
  if not found then raise exception 'Viaje no encontrado'; end if;
  if exists (select 1 from recepciones x where x.ruta_id = rid) then raise exception 'El viaje % ya fue recibido', r.codigo; end if;
  if r.estado not in ('en_ruta', 'cerrada', 'conciliada') then raise exception 'El viaje % no ha salido (%)', r.codigo, r.estado; end if;
  if length(trim(coalesce(recibe, ''))) < 3 then raise exception 'Escribe el nombre de quien recibe en bodega'; end if;
  if firma_recibe is null or firma_recibe !~ '^data:image/png;base64,' or length(firma_recibe) < 1500 then raise exception 'Falta la firma de quien recibe en bodega'; end if;
  if firma_conductor is null or firma_conductor !~ '^data:image/png;base64,' or length(firma_conductor) < 1500 then raise exception 'Falta la firma del conductor'; end if;
  if jsonb_typeof(coalesce(devoluciones, '[]'::jsonb)) <> 'array' then raise exception 'Devoluciones inválidas'; end if;
  for d in select * from jsonb_array_elements(coalesce(devoluciones, '[]'::jsonb)) loop
    if (d->>'recibido') is null or (d->>'recibido')::numeric < 0 then raise exception 'Cuenta la devolución de % (%)', d->>'sku', d->>'factura'; end if;
    if (d->>'recibido')::numeric <> coalesce((d->>'esperado')::numeric, 0) then dif := dif + 1; end if;
  end loop;
  if dif > 0 and length(trim(coalesce(observaciones, ''))) < 3 then raise exception 'Hay % devolución(es) con diferencia: explica en observaciones', dif; end if;
  if r.estado = 'en_ruta' then
    if odometro is null then raise exception 'El conductor no registró la llegada: escribe el odómetro de llegada'; end if;
    update rutas set estado = 'cerrada', llegada_at = now(), odometro_llegada = odometro,
           km_real = case when odometro_salida is not null then odometro - odometro_salida end,
           pallets_retorno = coalesce(registrar_recepcion.pallets_retorno, rutas.pallets_retorno), pallets_buen_estado = coalesce(registrar_recepcion.pallets_buen_estado, rutas.pallets_buen_estado)
     where id = rid;
    select * into r from rutas where id = rid;
  elsif registrar_recepcion.pallets_retorno is not null then
    update rutas set pallets_retorno = registrar_recepcion.pallets_retorno, pallets_buen_estado = coalesce(registrar_recepcion.pallets_buen_estado, rutas.pallets_buen_estado) where id = rid;
    select * into r from rutas where id = rid;
  end if;
  select * into v from vehiculos where id = r.vehiculo_id;
  insert into recepciones (ruta_id, ruta_codigo, ruta_fecha, placa, conductor, firma_conductor, recibe, firma_recibe, registrado_por, odometro_llegada,
                           pallets_retorno, pallets_buen_estado, observaciones, devoluciones, diferencias, resumen)
  values (rid, r.codigo, r.fecha, v.placa, r.conductor, firma_conductor, trim(recibe), firma_recibe, quien, r.odometro_llegada,
          r.pallets_retorno, r.pallets_buen_estado, nullif(trim(coalesce(observaciones, '')), ''), coalesce(devoluciones, '[]'::jsonb), dif, coalesce(resumen, '{}'::jsonb))
  returning id into nid;
  insert into auditoria (entidad, entidad_id, accion, detalle, actor, automatico) values ('recepciones', nid, 'camion_recibido',
    format('%s (%s) · %s · conductor %s · recibe %s · %s devoluciones%s', r.codigo, r.fecha, coalesce(v.placa, ''), coalesce(r.conductor, '—'), trim(recibe),
           jsonb_array_length(coalesce(devoluciones, '[]'::jsonb)), case when dif > 0 then ' · ' || dif || ' con diferencia' else '' end), quien, false);
  if dif > 0 then
    insert into alertas (tipo, severidad, titulo, detalle, entidad, destinatario, created_at)
    values ('recepcion', 'alta', format('%s: devoluciones con diferencia al recibir el camión', r.codigo),
            format('%s línea(s) no cuadran. Observaciones: %s', dif, trim(observaciones)), 'ruta', 'Encargado de bodega', now());
  end if;
  -- 11-dic-2026: los no entregados vuelven a planificación (reintento) o a excepción según la causa
  lib := dgp_private.liberar_no_entregados(rid, quien);
  return jsonb_build_object('ok', true, 'id', nid, 'diferencias', dif, 'reintento', lib->'reintento', 'excepcion', lib->'excepcion');
end $function$;

-- Una sola vez: los viajes ya recibidos con paquetes «No entregado» pegados (9 al 11-dic-2026)
select dgp_private.liberar_no_entregados(x.ruta_id, 'Migración 11-dic (recepción ya hecha)')
  from (select distinct p.ruta_id from pedidos p join recepciones rc on rc.ruta_id = p.ruta_id where p.estado = 'no_entregado') x;
