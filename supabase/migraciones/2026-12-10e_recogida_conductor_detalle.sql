-- 10-dic-2026 (fallo en producción, ruta 2R-01, Francisco Ron): el conductor no podía cerrar una RECOGIDA.
-- cerrarServicio() guarda lo que realmente trajo en paradas.detalle (traido + nota) y tr_guardia_conductor no tenía
-- «detalle» entre las columnas libres: cada intento respondía 403 («El conductor no puede modificar esos datos de paradas»).
-- Arreglo: «detalle» pasa a ser libre para el conductor, pero un segundo disparador solo le deja cambiar las claves
-- «traido» y «nota» (lo esperado, la dirección y lo demás sigue siendo de la oficina). Idempotente.
create or replace function dgp_private.guardia_detalle_conductor()
returns trigger language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if not dgp_private.es_usuario_app() or dgp_private.escribe(TG_TABLE_NAME) then return new; end if;
  if (coalesce(new.detalle, '{}'::jsonb) - 'traido' - 'nota') is distinct from (coalesce(old.detalle, '{}'::jsonb) - 'traido' - 'nota') then
    raise exception 'El conductor solo puede registrar lo recogido (traido) y la nota en el detalle de la parada' using errcode = '42501';
  end if;
  return new;
end $$;
revoke all on function dgp_private.guardia_detalle_conductor() from public;

drop trigger if exists tr_guardia_conductor on paradas;
create trigger tr_guardia_conductor before update on paradas for each row execute function dgp_private.guardia_conductor(
  'estado,checkin_at,checkin_lat,checkin_lng,distancia_checkin_m,checkout_at,fotos,foto,receptor,firma,firma_de,resultado,eta,updated_at,detalle',
  'pendiente>en_sitio,pendiente>atendida,en_sitio>atendida,en_sitio>parcial,en_sitio>no_entregada,pendiente>parcial,pendiente>no_entregada');

drop trigger if exists tr_guardia_detalle_conductor on paradas;
create trigger tr_guardia_detalle_conductor before update of detalle on paradas for each row execute function dgp_private.guardia_detalle_conductor();
