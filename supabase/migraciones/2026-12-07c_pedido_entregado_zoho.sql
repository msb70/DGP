-- 2026-12-07 · Solo se planifican órdenes cuyo envío (SHP) NO está entregado. Un pedido abierto (sin viaje) cuya orden ya está entregada,
-- cerrada o anulada en Zoho pasa a «entregado_zoho» (lo hace la sincronización de pedidos, función zoho).
alter table pedidos drop constraint if exists pedidos_estado_check;
alter table pedidos drop constraint if exists ck_pedidos_estado;
do $$ declare c text; begin
  for c in select conname from pg_constraint where conrelid = 'public.pedidos'::regclass and contype = 'c' and pg_get_constraintdef(oid) like '%pendiente_validar%' loop
    execute format('alter table pedidos drop constraint %I', c);
  end loop;
end $$;
alter table pedidos add constraint pedidos_estado_check check (estado in ('pendiente_validar', 'elegible', 'en_excepcion', 'planificado',
  'pendiente_autorizacion', 'diferido', 'entregado', 'parcial', 'no_entregado', 'cancelado', 'entregado_zoho'));
