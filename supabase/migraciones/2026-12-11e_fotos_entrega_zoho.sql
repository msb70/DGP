-- DGP · 11-dic-2026: fotos de entrega y de no entrega → Zoho (adjuntos de la ORDEN DE VENTA: la API no permite adjuntar a un
-- envío). Las firmas no se suben. Solo desde la puesta en marcha: las paradas ya cerradas quedan como 'previa'. Idempotente.
alter table paradas add column if not exists fotos_zoho text;
alter table paradas add column if not exists fotos_zoho_at timestamptz;
alter table paradas add column if not exists fotos_zoho_error text;
alter table paradas add column if not exists fotos_zoho_intentos int not null default 0;
comment on column paradas.fotos_zoho is 'Subida de las fotos a la orden de venta de Zoho: null = pendiente, subida, sin_fotos, sin_orden, error, previa (cerrada antes del 11-dic-2026).';
update paradas set fotos_zoho = 'previa' where fotos_zoho is null and estado in ('atendida', 'parcial', 'no_entregada');
create index if not exists ix_paradas_fotos_zoho_pend on paradas (checkout_at) where fotos_zoho is null and estado in ('atendida', 'parcial', 'no_entregada');

create or replace function dgp_private.zoho_cron_fotos() returns void
language plpgsql security definer set search_path = public, pg_temp as $$
declare z record;
begin
  select * into z from dgp_private.zoho_cron where id = 1 and activo;
  if not found or z.dispatch_url is null then return; end if;
  if not exists (select 1 from paradas where tipo = 'entrega' and estado in ('atendida', 'parcial', 'no_entregada')
                  and (fotos_zoho is null or (fotos_zoho = 'error' and fotos_zoho_intentos < 3 and fotos_zoho_at < now() - interval '30 minutes'))) then return; end if;
  perform net.http_post(url := z.dispatch_url,
    body := jsonb_build_object('accion', 'cron_fotos'),
    headers := jsonb_build_object('Content-Type', 'application/json', 'x-dgp-cron', z.cron_secret, 'Authorization', 'Bearer ' || z.apikey, 'apikey', z.apikey),
    timeout_milliseconds := 120000);
end $$;
revoke execute on function dgp_private.zoho_cron_fotos() from public, anon, authenticated;
select cron.unschedule(jobid) from cron.job where jobname = 'dgp-zoho-fotos';
select cron.schedule('dgp-zoho-fotos', '7,22,37,52 11-23,0-3 * * *', 'select dgp_private.zoho_cron_fotos()');
