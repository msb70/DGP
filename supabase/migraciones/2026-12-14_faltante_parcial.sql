-- DGP · 14-dic-2026 (Miguel): lo que no se entregó en una entrega parcial «vuelve a planificación».
-- Al recibir el camión, por cada paquete «Parcial» del viaje se crea un paquete FALTANTE con las cantidades no entregadas
-- (cantidad_cajas - entregado de cada línea), elegible y sin camión, para encajarlo otra vez. El paquete original queda
-- «parcial» en su viaje, con su firma, fotos y cantidades. El faltante no se registra de nuevo en Zoho (su envío ya existe):
-- no lleva zoho_salesorder_id ni zoho_package_id, así la sincronización no lo toca. Idempotente: un faltante por paquete.

alter table public.pedidos add column if not exists faltante_de uuid references public.pedidos(id) on delete set null;
create unique index if not exists ux_pedidos_faltante_de on public.pedidos (faltante_de) where faltante_de is not null;
comment on column public.pedidos.faltante_de is 'Paquete de una entrega parcial del que sale este faltante (origen = faltante).';

create or replace function dgp_private.crear_faltante(pid uuid, rid uuid, quien text default 'sistema') returns uuid
language plpgsql security definer set search_path = public, pg_temp as $$
declare p pedidos; r rutas; s paradas; nid uuid; bruto numeric; neto numeric; caj int; f numeric;
begin
  select * into p from pedidos where id = pid and estado = 'parcial';
  if not found then return null; end if;
  if exists (select 1 from pedidos where faltante_de = pid) then return null; end if;
  select coalesce(sum((l.cantidad_cajas - l.entregado) * coalesce(l.precio, 0)), 0), coalesce(sum(l.cantidad_cajas - l.entregado), 0)
    into neto, caj from pedido_lineas l where l.pedido_id = pid and l.entregado is not null and l.entregado < l.cantidad_cajas;
  if caj <= 0 then return null; end if;
  select coalesce(sum(l.cantidad_cajas * coalesce(l.precio, 0)), 0) into bruto from pedido_lineas l where l.pedido_id = pid;
  f := case when bruto > 0 and coalesce(p.valor, 0) > 0 then p.valor / bruto else 1 end;   -- ITBMS proporcional
  select * into r from rutas where id = rid;
  select * into s from paradas x where x.pedido_id = pid and x.ruta_id = rid order by x.checkout_at desc nulls last limit 1;
  insert into pedidos (numero_so, numero_factura, cliente_id, fecha, prioridad, valor, valor_neto, peso_kg, volumen_m3, cajas, estado, causa,
                       origen, zona_codigo, ruta_zoho, direccion_id, direccion_entrega, entrega_lat, entrega_lng, entrega_geo_estado,
                       metodo_entrega, metodo_entrega_orden, encomienda_id, encomienda_empresa, encomienda_direccion, capota_baja, instalacion, faltante_de)
  values (p.numero_so || ' · FALTANTE', p.numero_factura, p.cliente_id, p.fecha, p.prioridad, round(neto * f, 2), round(neto, 2),
          round(coalesce(p.peso_kg, 0) * caj / nullif(p.cajas, 0), 2), round(coalesce(p.volumen_m3, 0) * caj / nullif(p.cajas, 0), 4), caj, 'elegible',
          format('Faltante de entrega parcial en %s (%s): vuelve a planificación · %s', r.codigo, to_char(r.fecha, 'DD/MM'), coalesce(s.resultado, '')),
          'faltante', p.zona_codigo, p.ruta_zoho, p.direccion_id, p.direccion_entrega, p.entrega_lat, p.entrega_lng, p.entrega_geo_estado,
          p.metodo_entrega, p.metodo_entrega_orden, p.encomienda_id, p.encomienda_empresa, p.encomienda_direccion,
          coalesce(p.capota_baja, false), coalesce(p.instalacion, false), pid)
  returning id into nid;
  insert into pedido_lineas (pedido_id, sku, cantidad_cajas, precio, zoho_line_item_id)
  select nid, l.sku, l.cantidad_cajas - l.entregado, l.precio, l.zoho_line_item_id
    from pedido_lineas l where l.pedido_id = pid and l.entregado is not null and l.entregado < l.cantidad_cajas;
  insert into auditoria (entidad, entidad_id, accion, detalle, actor, automatico)
  values ('pedidos', nid::text, 'faltante_parcial', format('%s: faltante de la entrega parcial en %s (%s) vuelve a planificación · %s caja(s) · B/. %s',
          coalesce(p.numero_factura, p.numero_so), r.codigo, r.fecha, caj, round(neto * f, 2)), quien, true);
  return nid;
end $$;
revoke execute on function dgp_private.crear_faltante(uuid, uuid, text) from public, anon, authenticated;

-- Recepción: además de los no entregados, los faltantes de las parciales
create or replace function dgp_private.liberar_no_entregados(rid uuid, quien text default 'sistema') returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare x record; cod text; reint int := 0; exc int := 0; falt int := 0; r rutas;
begin
  select * into r from rutas where id = rid;
  if not found then return jsonb_build_object('reintento', 0, 'excepcion', 0, 'faltantes', 0); end if;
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
  -- 14-dic-2026: entregas parciales → faltante elegible
  for x in select p.id from pedidos p where p.ruta_id = rid and p.estado = 'parcial' loop
    if dgp_private.crear_faltante(x.id, rid, quien) is not null then falt := falt + 1; end if;
  end loop;
  return jsonb_build_object('reintento', reint, 'excepcion', exc, 'faltantes', falt);
end $$;
revoke execute on function dgp_private.liberar_no_entregados(uuid, text) from public, anon, authenticated;
