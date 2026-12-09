-- 9-dic-2026 (Miguel): botón «Actualizar de Zoho» en Pedidos + sincronización automática cada hora de 6:00 a 19:00 (Panamá).
-- La sincronización corre en el servidor (pg_cron → Edge Function zoho, por tramos); el navegador solo la lanza y lee el avance.
-- Aplicada en producción el 9-dic-2026 (migración zoho_actualizar_ahora_y_cron_horario_20261209).
create or replace function public.zoho_actualizar_ahora()
returns jsonb
language plpgsql
security definer
set search_path to 'public', 'pg_temp'
as $$
declare v_en_curso timestamptz; v_actor text;
begin
  if not (dgp_private.tiene('planificar') or dgp_private.tiene('pedidos.validar') or dgp_private.tiene('integraciones.gestionar')) then
    raise exception 'Tu rol no tiene permiso para actualizar desde Zoho';
  end if;
  select max(inicio) into v_en_curso from sync_log
   where sistema in ('zoho_books', 'zoho_inventory') and inicio > now() - interval '3 minutes';
  if v_en_curso is not null then
    return jsonb_build_object('estado', 'en_curso', 'desde', v_en_curso);
  end if;
  perform dgp_private.zoho_cron_lanzar(1, 'clientes');
  select coalesce(nombre, email) into v_actor from perfiles where id = auth.uid();
  insert into auditoria (entidad, accion, detalle, actor, automatico)
  values ('integraciones', 'zoho_actualizar', 'Actualización completa desde Zoho lanzada desde Pedidos', coalesce(v_actor, 'usuario'), false);
  return jsonb_build_object('estado', 'lanzado', 'desde', now());
end $$;
revoke all on function public.zoho_actualizar_ahora() from public, anon;
grant execute on function public.zoho_actualizar_ahora() to authenticated;

-- Cada hora en punto de 6:00 a 19:00 hora de Panamá (UTC-5 todo el año) = 11:00–23:00 y 00:00 UTC.
do $$ begin
  if exists (select 1 from pg_namespace where nspname = 'cron') then
    perform cron.unschedule(jobid) from cron.job where jobname in ('dgp-zoho-pedidos-madrugada', 'dgp-zoho-pedidos-mediodia', 'dgp-zoho-horaria');
    perform cron.schedule('dgp-zoho-horaria', '0 0,11-23 * * *', 'select dgp_private.zoho_cron_lanzar(1, ''clientes'')');
  end if;
end $$;
