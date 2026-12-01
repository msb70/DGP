-- DGP · Ajustes de la reunión del 27-nov-2026. Idempotente; solo agrega (no borra ni cambia datos existentes).
-- 1. Fecha de entrega programada por DGP (sacar una factura del manifiesto y mandarla a otro día).
--    pedidos.fecha ya trae la «fecha de envío esperada» de la orden de Zoho (shipment_date) y la sincronización la reescribe;
--    fecha_programada la fija DGP y la sincronización no la toca. Planificación no usa un pedido antes de esa fecha.
-- 2. Paradas sin factura con subtipo: servicio (ya existía), recogida en proveedor (orden de compra) y retiro de mercancía en cliente.
-- 3. Avisos al cliente por WhatsApp: solo «va en camino, llega en X min» al cerrar la parada anterior (pedido de Mabelis).
-- 4. Envío de Zoho Inventory marcado como entregado al cerrar la entrega (cron cada 15 min + botón manual).

-- 1 ─────────────────────────────────────────────────────────────────────────────
alter table pedidos add column if not exists fecha_programada date;
comment on column pedidos.fecha_programada is 'Fecha de entrega fijada en DGP (no la toca la sincronización con Zoho). Planificación no usa el pedido antes de esta fecha.';
insert into reglas (clave, valor, descripcion, accion)
values ('respetar_fecha_entrega', '{"activo": true, "usar_fecha_zoho": false}', 'Planificación no mete en una ruta un pedido cuya fecha de entrega programada en DGP es posterior al día que se planifica. usar_fecha_zoho: también respeta la «fecha de envío esperada» de la orden de Zoho (apagado hasta que ventas la llene siempre).', 'planificacion')
on conflict (clave) do nothing;

-- 2 ─────────────────────────────────────────────────────────────────────────────
alter table paradas add column if not exists subtipo text;        -- servicio | recogida | retiro (solo en paradas tipo «servicio»)
alter table paradas add column if not exists referencia text;     -- recogida: nº de orden de compra · retiro: factura original
alter table paradas add column if not exists lugar text;          -- recogida: nombre del proveedor (no es un cliente del maestro)
alter table paradas add column if not exists detalle jsonb;       -- artículos esperados [{articulo, cantidad}] y lo que reportó el conductor
alter table paradas drop constraint if exists ck_paradas_subtipo;
alter table paradas add constraint ck_paradas_subtipo check (subtipo is null or subtipo in ('servicio', 'recogida', 'retiro'));

-- 3 ─────────────────────────────────────────────────────────────────────────────
insert into reglas (clave, valor, descripcion, accion)
values ('avisos_cliente', '{"salida": false, "en_camino": true, "demora": true}', 'WhatsApp al cliente. en_camino: al cerrar la parada anterior se avisa al siguiente cliente que el camión va en camino y en cuántos minutos llega. salida: aviso a todos los clientes al salir de bodega (apagado a pedido de DGP). demora: nueva hora cuando el conductor reporta una demora.', 'notificaciones')
on conflict (clave) do nothing;
insert into wa_plantillas (codigo, nombre_meta, idioma, cuerpo, variables, motivos)
values ('en_camino', 'dgp_en_camino', 'es', 'DGP: su pedido {{1}} va en camino. Llegamos en aproximadamente {{2}} minutos (hacia las {{3}}). Por favor tenga lista a la persona que recibe.', '{factura,minutos,hora estimada}', '{en camino}')
on conflict (codigo) do nothing;

insert into reglas (clave, valor, descripcion, accion)
values ('combustible_lleno', '{"activo": true}', 'El camión sale lleno y regresa lleno: si el conductor marca otro nivel al salir o al llegar, queda una alerta para la torre de control.', 'conductor')
on conflict (clave) do nothing;

-- 4 ─────────────────────────────────────────────────────────────────────────────
-- Primera vez: las entregas anteriores a este cambio ya se marcaban a mano en Zoho; se dan por hechas para no tocarlas.
do $$ begin
  if not exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'paquetes' and column_name = 'zoho_entregado_at') then
    alter table paquetes add column zoho_entregado_at timestamptz;
    alter table paquetes add column if not exists zoho_entregado_ref text;
    update paquetes q set zoho_entregado_at = now(), zoho_entregado_ref = 'anterior al 27-nov-2026 (se marcaba a mano en Zoho)'
      from pedidos p where p.id = q.pedido_id and p.estado in ('entregado', 'parcial');
  end if;
end $$;
alter table paquetes add column if not exists zoho_entregado_ref text;
alter table paquetes add column if not exists zoho_entregado_error text;
create index if not exists ix_paq_entregado_pend on paquetes(pedido_id) where zoho_entregado_at is null and books_shipment_id is not null;

create or replace function dgp_private.zoho_cron_entregados() returns void
language plpgsql security definer set search_path = public, pg_temp as $$
declare z record;
begin
  select * into z from dgp_private.zoho_cron where id = 1 and activo;
  if not found or z.dispatch_url is null then return; end if;
  -- solo si hay algo pendiente: no gasta llamadas a la función cuando no hay entregas nuevas
  if not exists (select 1 from paquetes q join pedidos p on p.id = q.pedido_id
                  where q.zoho_entregado_at is null and q.books_shipment_id is not null and q.books_shipment_id !~ '^SIM-'
                    and p.estado in ('entregado', 'parcial')) then return; end if;
  perform net.http_post(url := z.dispatch_url,
    body := jsonb_build_object('accion', 'cron_entregados'),
    headers := jsonb_build_object('Content-Type', 'application/json', 'x-dgp-cron', z.cron_secret, 'Authorization', 'Bearer ' || z.apikey, 'apikey', z.apikey),
    timeout_milliseconds := 60000);
end $$;
revoke all on function dgp_private.zoho_cron_entregados() from public, anon, authenticated;

-- El cron nace APAGADO: primero se prueba con una orden de Mabelis Delgado (botón «Marcar entregados» en Integraciones).
-- Para encenderlo:  select cron.alter_job((select jobid from cron.job where jobname = 'dgp-zoho-entregados'), active := true);
-- Volver a correr esta migración no lo vuelve a apagar (solo lo crea si no existe).
do $$ declare j bigint; begin
  if not exists (select 1 from cron.job where jobname = 'dgp-zoho-entregados') then
    j := cron.schedule('dgp-zoho-entregados', '*/15 12-23,0-2 * * *', 'select dgp_private.zoho_cron_entregados()');   -- 07:00–21:45 Panamá
    perform cron.alter_job(j, active := false);
  end if;
exception when others then raise notice 'pg_cron no disponible: %', sqlerrm; end $$;
