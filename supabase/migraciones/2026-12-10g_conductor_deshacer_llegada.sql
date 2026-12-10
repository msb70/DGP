-- 10-dic-2026 (Miguel): si el conductor marcó la llegada a un cliente por error, puede deshacerla. tr_guardia_conductor
-- permite además la transición en_sitio → pendiente (las columnas del check-in ya eran libres). Mantiene «detalle» libre
-- (2026-12-10e). Idempotente.
drop trigger if exists tr_guardia_conductor on paradas;
create trigger tr_guardia_conductor before update on paradas for each row execute function dgp_private.guardia_conductor(
  'estado,checkin_at,checkin_lat,checkin_lng,distancia_checkin_m,checkout_at,fotos,foto,receptor,firma,firma_de,resultado,eta,updated_at,detalle',
  'pendiente>en_sitio,en_sitio>pendiente,pendiente>atendida,en_sitio>atendida,en_sitio>parcial,en_sitio>no_entregada,pendiente>parcial,pendiente>no_entregada');
