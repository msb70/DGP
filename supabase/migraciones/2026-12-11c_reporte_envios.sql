-- DGP · 11-dic-2026 (Miguel): Reporte de envíos realizados a clientes.
-- Una fila por visita (viaje + cliente): fecha, cliente, chofer, monto (total con ITBMS), paquetes, facturas y estado
-- (entregado / parcial / no entregado). El detalle trae los paquetes con sus artículos, la firma de aceptación y las fotos.
-- security invoker: respeta los permisos (RLS) de quien consulta. Idempotente.
insert into permisos (codigo, modulo, nombre, descripcion, orden)
values ('ver.reportes', 'Vistas', 'Reportes', 'Reporte de envíos realizados a clientes', 30)
on conflict (codigo) do nothing;
insert into rol_permisos (rol, permiso)
select r, 'ver.reportes' from unnest(array['admin', 'gerente_operaciones', 'gerente_comercial', 'planificador', 'gestion_documental', 'encargado_bodega', 'ejecutivo']) r
on conflict do nothing;

create or replace function public.reporte_envios(desde date, hasta date)
returns table (ruta_id uuid, fecha date, ruta_codigo text, placa text, conductor text, cliente_id uuid, cliente text,
               paquetes int, facturas text, monto numeric, estado text, hora timestamptz, paradas uuid[], fotos int, receptor text)
language sql stable security invoker set search_path = public, pg_temp as $$
  select r.id, r.fecha, r.codigo, v.placa, r.conductor, s.cliente_id, c.nombre,
         count(distinct s.pedido_id)::int,
         string_agg(distinct coalesce(nullif(p.numero_factura, ''), p.numero_so), ', '),
         coalesce(sum(p.valor), 0),
         case when bool_and(s.estado = 'atendida') then 'entregado' when bool_and(s.estado = 'no_entregada') then 'no_entregado' else 'parcial' end,
         max(s.checkout_at), array_agg(s.id order by s.secuencia),
         sum(case when jsonb_typeof(s.fotos) = 'array' then jsonb_array_length(s.fotos) when s.foto is not null then 1 else 0 end)::int,
         string_agg(distinct s.receptor, ', ')
    from paradas s join rutas r on r.id = s.ruta_id left join vehiculos v on v.id = r.vehiculo_id
    left join pedidos p on p.id = s.pedido_id left join clientes c on c.id = s.cliente_id
   where s.tipo = 'entrega' and s.estado in ('atendida', 'parcial', 'no_entregada') and r.fecha between desde and hasta
   group by r.id, r.fecha, r.codigo, v.placa, r.conductor, s.cliente_id, c.nombre
   order by r.fecha desc, max(s.checkout_at) desc nulls last
$$;

create or replace function public.reporte_envio_detalle(ids uuid[])
returns jsonb language sql stable security invoker set search_path = public, pg_temp as $$
  select coalesce(jsonb_agg(jsonb_build_object(
           'parada', s.id, 'secuencia', s.secuencia, 'estado', s.estado, 'resultado', s.resultado, 'receptor', s.receptor,
           'hora', s.checkout_at, 'firma', s.firma, 'firma_de', s.firma_de,
           'fotos', case when jsonb_typeof(s.fotos) = 'array' then s.fotos when s.foto is not null then jsonb_build_array(s.foto) else '[]'::jsonb end,
           'pedido', p.numero_so, 'factura', p.numero_factura, 'monto', p.valor,
           'lineas', (select coalesce(jsonb_agg(jsonb_build_object('sku', l.sku, 'articulo', a.nombre, 'cantidad', l.cantidad_cajas,
                                                                  'entregado', case when s.estado = 'no_entregada' then 0 else coalesce(l.entregado, l.cantidad_cajas) end) order by a.nombre), '[]'::jsonb)
                        from pedido_lineas l left join articulos a on a.sku = l.sku where l.pedido_id = s.pedido_id)
         ) order by s.secuencia), '[]'::jsonb)
    from paradas s left join pedidos p on p.id = s.pedido_id where s.id = any(ids)
$$;
revoke execute on function public.reporte_envios(date, date) from public, anon;
revoke execute on function public.reporte_envio_detalle(uuid[]) from public, anon;
grant execute on function public.reporte_envios(date, date) to authenticated;
grant execute on function public.reporte_envio_detalle(uuid[]) to authenticated;
