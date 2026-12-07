-- 7-dic-2026 (Miguel): la unidad de planificación es el PAQUETE de Zoho (CD-PQT-…). Una orden puede tener varios paquetes:
-- cada paquete sin entregar es un pedido. La clave pasa de la orden (zoho_salesorder_id) al paquete (zoho_package_id).
-- numero_so de un pedido-paquete = «OV · PQT» (sigue siendo única).
alter table public.pedidos
  add column if not exists zoho_package_id text,
  add column if not exists zoho_shipment_id text,
  add column if not exists numero_envio text,
  add column if not exists envio_estado text,
  add column if not exists metodo_entrega text,
  add column if not exists zoho_modificado text;
drop index if exists public.ux_pedidos_zoho_so;
create index if not exists ix_pedidos_zoho_so on public.pedidos (zoho_salesorder_id) where zoho_salesorder_id is not null;
create unique index if not exists ux_pedidos_zoho_pkg on public.pedidos (zoho_package_id) where zoho_package_id is not null;
comment on column public.pedidos.zoho_package_id is 'Paquete de Zoho Inventory (unidad de planificación desde el 7-dic-2026); null = pedido importado por orden';

create or replace function public.zoho_guardar_pedido(pedido jsonb, lineas jsonb)
 returns jsonb language plpgsql security definer set search_path to 'public', 'pg_temp'
as $function$
declare ex pedidos; r pedidos; pid uuid; nuevo boolean; dir cliente_direcciones;
begin
  if jsonb_typeof(lineas) <> 'array' or jsonb_array_length(lineas) = 0 then raise exception 'La orden % no tiene líneas', pedido->>'numero_so' using errcode = '22023'; end if;
  r := jsonb_populate_record(null::pedidos, pedido);
  if r.zona_codigo is not null and not exists (select 1 from zonas where codigo = r.zona_codigo) then r.zona_codigo := null; end if;
  if r.direccion_id is not null then select * into dir from cliente_direcciones where id = r.direccion_id and cliente_id = r.cliente_id; if not found then r.direccion_id := null; end if; end if;
  if r.zoho_package_id is not null then
    select * into ex from pedidos where zoho_package_id = r.zoho_package_id for update;
    if not found then   -- primer paquete de una orden importada antes como orden (abierta, sin viaje): se reutiliza esa fila
      select * into ex from pedidos where zoho_salesorder_id = r.zoho_salesorder_id and zoho_package_id is null and ruta_id is null
        and estado in ('pendiente_validar','elegible','en_excepcion','diferido') order by created_at limit 1 for update;
    end if;
  else
    select * into ex from pedidos where zoho_salesorder_id = r.zoho_salesorder_id and zoho_package_id is null for update;
  end if;
  nuevo := ex.id is null;
  if nuevo then
    insert into pedidos (zoho_salesorder_id, zoho_package_id, zoho_shipment_id, numero_envio, envio_estado, metodo_entrega, zoho_modificado,
                         numero_so, cliente_id, fecha, valor, peso_kg, volumen_m3, cajas, numero_factura, zoho_invoice_id, zoho_customer_id, origen, estado,
                         zona_codigo, ruta_zoho, direccion_id, direccion_entrega, entrega_lat, entrega_lng, entrega_geo_estado)
    values (r.zoho_salesorder_id, r.zoho_package_id, r.zoho_shipment_id, r.numero_envio, r.envio_estado, r.metodo_entrega, r.zoho_modificado,
            r.numero_so, r.cliente_id, r.fecha, r.valor, r.peso_kg, r.volumen_m3, r.cajas, r.numero_factura, r.zoho_invoice_id, r.zoho_customer_id, r.origen, 'pendiente_validar',
            r.zona_codigo, r.ruta_zoho, r.direccion_id, coalesce(dir.direccion, r.direccion_entrega), dir.lat, dir.lng, dir.geo_estado)
    returning id into pid;
  else
    pid := ex.id;
    update pedidos set numero_so = r.numero_so, cliente_id = r.cliente_id, fecha = r.fecha, valor = r.valor, peso_kg = r.peso_kg, volumen_m3 = r.volumen_m3,
           cajas = r.cajas, numero_factura = r.numero_factura, zoho_invoice_id = r.zoho_invoice_id, zoho_customer_id = r.zoho_customer_id, origen = r.origen,
           zona_codigo = r.zona_codigo, ruta_zoho = r.ruta_zoho, direccion_id = r.direccion_id, direccion_entrega = coalesce(dir.direccion, r.direccion_entrega),
           entrega_lat = dir.lat, entrega_lng = dir.lng, entrega_geo_estado = dir.geo_estado,
           zoho_package_id = coalesce(r.zoho_package_id, zoho_package_id), zoho_shipment_id = coalesce(r.zoho_shipment_id, zoho_shipment_id),
           numero_envio = coalesce(r.numero_envio, numero_envio), envio_estado = coalesce(r.envio_estado, envio_estado),
           metodo_entrega = coalesce(r.metodo_entrega, metodo_entrega), zoho_modificado = coalesce(r.zoho_modificado, zoho_modificado), updated_at = now()
     where id = pid;
    delete from pedido_lineas where pedido_id = pid;
    if ex.direccion_id is not null and ex.direccion_id is distinct from r.direccion_id then perform dgp_private.contar_pedidos_direccion(ex.direccion_id); end if;
  end if;
  insert into pedido_lineas (pedido_id, sku, cantidad_cajas, precio, zoho_line_item_id)
  select pid, x.sku, x.cantidad_cajas, x.precio, x.zoho_line_item_id from jsonb_populate_recordset(null::pedido_lineas, lineas) x;
  if r.direccion_id is not null then perform dgp_private.contar_pedidos_direccion(r.direccion_id); end if;
  return jsonb_build_object('id', pid, 'nuevo', nuevo, 'lineas', jsonb_array_length(lineas));
end $function$;
