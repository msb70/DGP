-- DGP · 11-dic-2026 (respuestas de DGP): reglas de carga por vehículo.
-- Pedido: «Capota Baja» (edificio con sótano → solo vehículos de capota baja) e «Instalación» (cliente con dispensadores),
-- casillas de la orden de venta de Zoho. Vehículo: clientes fijos (van primero en ese vehículo), sin máximo para los fijos,
-- rutas que puede juntar en un viaje (p. ej. «R1+R2») y prioridad a pedidos con instalación. Idempotente.
alter table pedidos add column if not exists capota_baja boolean not null default false;
alter table pedidos add column if not exists instalacion boolean not null default false;
comment on column pedidos.capota_baja is 'Casilla «Capota Baja» de la orden de venta (Zoho): solo vehículos de capota baja (panel_baja).';
comment on column pedidos.instalacion is 'Casilla «Instalación» de la orden de venta (Zoho): cliente con dispensadores; va primero en el vehículo que prioriza instalación.';
alter table vehiculos add column if not exists clientes_fijos uuid[] not null default '{}';
alter table vehiculos add column if not exists fijos_sin_maximo boolean not null default false;
alter table vehiculos add column if not exists rutas_juntas text;
alter table vehiculos add column if not exists prioriza_instalacion boolean not null default false;
comment on column vehiculos.clientes_fijos is 'Clientes que este vehículo lleva primero (un solo viaje al día: el grupo de rutas con más carga de esos clientes).';
comment on column vehiculos.fijos_sin_maximo is 'Los pedidos de sus clientes fijos no respetan su monto máximo (DGP: lo que manda es el volumen).';
comment on column vehiculos.rutas_juntas is 'Rutas que puede juntar en un mismo viaje, p. ej. «R1+R2» (varios grupos separados por coma).';
comment on column vehiculos.prioriza_instalacion is 'Toma primero los pedidos con «Instalación» (dispensadores).';

-- Configuración pedida por DGP (11-dic): Isuzu DE2623 con sus clientes fijos, sin máximo, R1+R2 juntas; Forthing con instalación
update vehiculos set clientes_fijos = array(select id from clientes where id in ('19a54878-45a9-413b-a4cc-fb34ceba28f3', '7052f6c0-db66-4c1d-99cd-888e47ad4236',
         '012253d0-960b-4697-8fa0-a3510ddbfdbd', 'bf5c3e7c-92af-4f2b-9990-ffb20f96761b', 'f74cc370-43f8-42e6-8a39-870d918e5636')),
       fijos_sin_maximo = true, rutas_juntas = 'R1+R2'
 where placa = 'DE2623' and clientes_fijos = '{}';
update vehiculos set prioriza_instalacion = true where placa = 'DI5594';

create or replace function public.zoho_guardar_pedido(pedido jsonb, lineas jsonb)
 returns jsonb language plpgsql security definer set search_path to 'public', 'pg_temp' as $function$
declare ex pedidos; r pedidos; pid uuid; nuevo boolean; dir cliente_direcciones;
begin
  if jsonb_typeof(lineas) <> 'array' or jsonb_array_length(lineas) = 0 then raise exception 'La orden % no tiene líneas', pedido->>'numero_so' using errcode = '22023'; end if;
  r := jsonb_populate_record(null::pedidos, pedido);
  if r.zona_codigo is not null and not exists (select 1 from zonas where codigo = r.zona_codigo) then r.zona_codigo := null; end if;
  if r.direccion_id is not null then select * into dir from cliente_direcciones where id = r.direccion_id and cliente_id = r.cliente_id; if not found then r.direccion_id := null; end if; end if;
  if r.zoho_package_id is not null then
    select * into ex from pedidos where zoho_package_id = r.zoho_package_id for update;
    if not found then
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
                         zona_codigo, ruta_zoho, direccion_id, direccion_entrega, entrega_lat, entrega_lng, entrega_geo_estado, capota_baja, instalacion)
    values (r.zoho_salesorder_id, r.zoho_package_id, r.zoho_shipment_id, r.numero_envio, r.envio_estado, r.metodo_entrega, r.zoho_modificado,
            r.numero_so, r.cliente_id, r.fecha, r.valor, r.peso_kg, r.volumen_m3, r.cajas, r.numero_factura, r.zoho_invoice_id, r.zoho_customer_id, r.origen, 'pendiente_validar',
            r.zona_codigo, r.ruta_zoho, r.direccion_id, coalesce(dir.direccion, r.direccion_entrega), dir.lat, dir.lng, dir.geo_estado,
            coalesce(r.capota_baja, false), coalesce(r.instalacion, false))
    returning id into pid;
  else
    pid := ex.id;
    update pedidos set numero_so = r.numero_so, cliente_id = r.cliente_id, fecha = r.fecha, valor = r.valor, peso_kg = r.peso_kg, volumen_m3 = r.volumen_m3,
           cajas = r.cajas, numero_factura = r.numero_factura, zoho_invoice_id = r.zoho_invoice_id, zoho_customer_id = r.zoho_customer_id, origen = r.origen,
           zona_codigo = r.zona_codigo, ruta_zoho = r.ruta_zoho, direccion_id = r.direccion_id, direccion_entrega = coalesce(dir.direccion, r.direccion_entrega),
           entrega_lat = dir.lat, entrega_lng = dir.lng, entrega_geo_estado = dir.geo_estado,
           zoho_package_id = coalesce(r.zoho_package_id, zoho_package_id), zoho_shipment_id = coalesce(r.zoho_shipment_id, zoho_shipment_id),
           numero_envio = coalesce(r.numero_envio, numero_envio), envio_estado = coalesce(r.envio_estado, envio_estado),
           metodo_entrega = coalesce(r.metodo_entrega, metodo_entrega), zoho_modificado = coalesce(r.zoho_modificado, zoho_modificado),
           capota_baja = coalesce(r.capota_baja, capota_baja), instalacion = coalesce(r.instalacion, instalacion), updated_at = now()
     where id = pid;
    delete from pedido_lineas where pedido_id = pid;
    if ex.direccion_id is not null and ex.direccion_id is distinct from r.direccion_id then perform dgp_private.contar_pedidos_direccion(ex.direccion_id); end if;
  end if;
  insert into pedido_lineas (pedido_id, sku, cantidad_cajas, precio, zoho_line_item_id)
  select pid, x.sku, x.cantidad_cajas, x.precio, x.zoho_line_item_id from jsonb_populate_recordset(null::pedido_lineas, lineas) x;
  if r.direccion_id is not null then perform dgp_private.contar_pedidos_direccion(r.direccion_id); end if;
  return jsonb_build_object('id', pid, 'nuevo', nuevo, 'lineas', jsonb_array_length(lineas));
end $function$;

-- Tope de relleno del vehículo con clientes fijos (DGP: el Isuzu se completa hasta 8.000 aunque su máximo sea 15.000)
alter table vehiculos add column if not exists relleno_hasta numeric;
comment on column vehiculos.relleno_hasta is 'Hasta cuánto (B/.) se completa el viaje de un vehículo con clientes fijos con otros pedidos de sus rutas; vacío = su máximo.';
update vehiculos set relleno_hasta = 8000 where placa = 'DE2623' and relleno_hasta is null;
