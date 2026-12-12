-- DGP · 11-dic-2026: el conductor no podía registrar una entrega cuando la dirección del cliente tenía otro pedido pendiente.
-- Caso real: 7R-02 (Edgardo Rivera), parada 17 «Urbanización Privada», CD-FCT-0054386, 12:37–12:53 (Panamá): 20 intentos
-- con 403 «El conductor no puede modificar esos datos de pedidos».
-- Cadena: registrar_entrega → paradas (atendida) → tr_gps_entrega fija la coordenada en cliente_direcciones →
-- tr_propagar_direccion copia la coordenada a los OTROS pedidos de esa dirección (aquí CD-FCT-0054301, aún sin entregar) →
-- tr_guardia_conductor de pedidos ve a un conductor cambiando entrega_lat/lng y rechaza toda la entrega.
-- Arreglo: la guardia solo vigila lo que el conductor cambia directamente (profundidad de trigger 1). Los cambios que hacen
-- otros triggers del sistema (SECURITY DEFINER, lógica nuestra) en cascada no son del conductor y no se bloquean.
-- Idempotente.
create or replace function dgp_private.guardia_conductor() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
declare libres text[] := string_to_array(TG_ARGV[0], ','); trans text[] := string_to_array(coalesce(TG_ARGV[1], ''), ',');
begin
  if not dgp_private.es_usuario_app() or dgp_private.escribe(TG_TABLE_NAME) then return new; end if;
  -- 11-dic-2026: cambio en cascada desde otro trigger del sistema (no lo escribió el conductor)
  if pg_trigger_depth() > 1 then return new; end if;
  if (to_jsonb(new) - libres) is distinct from (to_jsonb(old) - libres) then
    raise exception 'El conductor no puede modificar esos datos de %', TG_TABLE_NAME using errcode = '42501';
  end if;
  -- estado vía jsonb: PL/pgSQL resuelve new.estado aunque la tabla no lo tenga (pedido_lineas) y fallaría
  if 'estado' = any(libres) and (to_jsonb(new)->>'estado') is distinct from (to_jsonb(old)->>'estado')
     and not ((to_jsonb(old)->>'estado') || '>' || (to_jsonb(new)->>'estado')) = any(trans) then
    raise exception 'Cambio de estado no permitido para el conductor en %: % → %', TG_TABLE_NAME, to_jsonb(old)->>'estado', to_jsonb(new)->>'estado' using errcode = '42501';
  end if;
  return new;
end $$;
