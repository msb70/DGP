-- 10-dic-2026 (Miguel) · Planificación continua, fase 3 (F6): sincronización ligera de paquetes.
-- · dgp-zoho-delta: cada 15 min de 6:00 a 19:45 (Panamá) la Edge Function zoho trae SOLO los paquetes modificados desde la
--   última pasada (accion cron_delta). Si la completa está en curso, se salta esa vuelta.
-- · La completa (clientes → artículos → paquetes → compras → coordenadas) pasa de cada hora a dos veces al día: 6:00 y 13:00
--   (Panamá) como red de seguridad. El botón «Actualizar de Zoho» sigue lanzando la completa.
-- ⚠ ORDEN DE DESPLIEGUE: aplicar DESPUÉS de que la Edge Function con «cron_delta» esté desplegada (la CI la despliega al fusionar
--   en main). Si se aplica antes, el cron recibe «Acción no permitida» y entre medias solo corre la completa dos veces al día.
-- Panamá = UTC-5 todo el año: 6:00 = 11:00 UTC; 13:00 = 18:00 UTC; 19:45 = 00:45 UTC.
create or replace function dgp_private.zoho_delta_lanzar()
returns void
language plpgsql
security definer
set search_path to 'public', 'pg_temp'
as $$
declare z record;
begin
  select * into z from dgp_private.zoho_cron where id = 1 and activo;
  if not found then return; end if;
  if not exists (select 1 from integraciones where sistema = 'zoho_inventory' and activo) then return; end if;
  perform net.http_post(url := z.dispatch_url,
    body := jsonb_build_object('accion', 'cron_delta'),
    headers := jsonb_build_object('Content-Type', 'application/json', 'x-dgp-cron', z.cron_secret, 'Authorization', 'Bearer ' || z.apikey, 'apikey', z.apikey),
    timeout_milliseconds := 5000);
end $$;
revoke all on function dgp_private.zoho_delta_lanzar() from public, anon, authenticated;

do $$ begin
  if exists (select 1 from pg_namespace where nspname = 'cron') then
    perform cron.unschedule(jobid) from cron.job where jobname in ('dgp-zoho-horaria', 'dgp-zoho-completa', 'dgp-zoho-delta');
    perform cron.schedule('dgp-zoho-completa', '0 11,18 * * *', 'select dgp_private.zoho_cron_lanzar(1, ''clientes'')');
    perform cron.schedule('dgp-zoho-delta', '*/15 0,11-23 * * *', 'select dgp_private.zoho_delta_lanzar()');
  end if;
end $$;
