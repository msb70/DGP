-- DGP · 12-dic-2026 · revisión de seguridad (pendientes del informe del 1-dic).
-- 1) Firma obligatoria también por escritura directa. registrar_entrega exige la firma, pero el conductor puede escribir
--    estado, firma y firma_de de sus paradas directamente (la guardia los deja libres). Así podía cerrar una entrega sin
--    firma, borrar la firma de una parada ya cerrada o marcarla como «administracion» (cierre de oficina, 11-dic).
--    Esta guardia solo mira a quien no escribe paradas (el conductor) y solo lo que cambia él directamente (profundidad 1).
--    La oficina (planificar, manifiesto.cargar o costos.gestionar) no cambia; los cierres sin pedido (servicio, almuerzo) tampoco.
-- 2) eventos.tipo: solo minúsculas, cifras y guion bajo (la torre lo pinta en el registro de seguimiento). Tercera capa sobre
--    2026-12-12_eventos_sin_html.sql (esc() en app.js y trigger tr_sin_html, que corre antes y quita < y >): aquí se exige
--    la forma del tipo. NOT VALID: vale para filas nuevas y no revisa las antiguas, así la migración no falla en producción
--    si quedara algún tipo histórico fuera del patrón. Todos los tipos que escribe la app cumplen.
-- Idempotente.
create or replace function dgp_private.guardia_firma_conductor() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if not dgp_private.es_usuario_app() or dgp_private.escribe('paradas') then return new; end if;
  if pg_trigger_depth() > 1 then return new; end if;
  if new.firma_de is distinct from old.firma_de and new.firma_de = 'administracion' then
    raise exception 'El conductor no puede registrar un cierre de oficina' using errcode = '42501';
  end if;
  if old.estado in ('atendida', 'parcial', 'no_entregada')
     and (new.firma is distinct from old.firma or new.firma_de is distinct from old.firma_de) then
    raise exception 'La firma de una parada cerrada no se puede cambiar' using errcode = '42501';
  end if;
  if new.pedido_id is not null and new.estado is distinct from old.estado and new.estado in ('atendida', 'parcial', 'no_entregada')
     and (coalesce(new.firma, '') !~ '^data:image/' or new.firma_de is null or new.firma_de not in ('receptor', 'conductor')) then
    raise exception 'Falta la firma: la entrega se registra desde la app con la firma' using errcode = '42501';
  end if;
  return new;
end $$;
drop trigger if exists tr_guardia_firma_conductor on paradas;
create trigger tr_guardia_firma_conductor before update on paradas for each row execute function dgp_private.guardia_firma_conductor();

alter table eventos drop constraint if exists ck_eventos_tipo;
alter table eventos add constraint ck_eventos_tipo check (tipo ~ '^[a-z][a-z0-9_]{1,39}$') not valid;
