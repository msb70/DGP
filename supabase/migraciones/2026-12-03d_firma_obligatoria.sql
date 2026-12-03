-- DGP · 3-dic-2026 (reunión): sin firma no se cierra una entrega.
--   Entrega total o parcial → firma de quien recibe. No entregada → firma del conductor (prueba de que llegó al sitio).
-- La app ya lo exige; aquí lo exige también la base (versiones viejas de la app, cola sin conexión, llamadas directas a la API).
-- Idempotente.
alter table paradas add column if not exists firma_de text;
alter table paradas drop constraint if exists ck_paradas_firma_de;
alter table paradas add constraint ck_paradas_firma_de check (firma_de is null or firma_de in ('receptor', 'conductor'));
comment on column paradas.firma_de is 'Quién firmó al cerrar la entrega: receptor (entrega total o parcial) o conductor (no entregada).';

create or replace function public.registrar_entrega(parada uuid, resultado text, datos jsonb, lineas jsonb default '[]'::jsonb) returns jsonb
language plpgsql security invoker set search_path = public, pg_temp as $$
declare s paradas; est_p text; est_ped text; l jsonb; n int; quien text;
begin
  select * into s from paradas where id = parada;
  if not found then raise exception 'Parada no encontrada o fuera de tus rutas' using errcode = '42501'; end if;
  est_p := case resultado when 'total' then 'atendida' when 'parcial' then 'parcial' when 'no' then 'no_entregada' end;
  est_ped := case resultado when 'total' then 'entregado' when 'parcial' then 'parcial' when 'no' then 'no_entregado' end;
  if est_p is null then raise exception 'Resultado de entrega inválido: %', resultado using errcode = '22023'; end if;
  quien := case when registrar_entrega.resultado = 'no' then 'conductor' else 'receptor' end;   -- el parámetro se llama igual que la columna paradas.resultado
  -- 3-dic-2026: firma obligatoria (imagen de la firma dibujada en la app)
  if coalesce(datos->>'firma', '') !~ '^data:image/' then
    raise exception '%', case when resultado = 'no' then 'Falta la firma del conductor: sin firma no se registra la no entrega'
                              else 'Falta la firma de quien recibe: sin firma no se registra la entrega' end using errcode = '22023';
  end if;
  if resultado <> 'no' and length(trim(coalesce(datos->>'receptor', ''))) < 2 then
    raise exception 'Falta el nombre de quien recibe' using errcode = '22023';
  end if;
  if resultado = 'parcial' then
    if jsonb_typeof(lineas) <> 'array' or jsonb_array_length(lineas) = 0 then raise exception 'La entrega parcial necesita las cantidades entregadas' using errcode = '22023'; end if;
    for l in select * from jsonb_array_elements(lineas) loop
      update pedido_lineas set entregado = (l->>'entregado')::int where id = (l->>'id')::uuid and pedido_id = s.pedido_id;
      get diagnostics n = row_count;
      if n <> 1 then raise exception 'La línea % no pertenece a este pedido o no tienes acceso', l->>'id' using errcode = '42501'; end if;
    end loop;
  end if;
  update paradas set estado = est_p, checkout_at = coalesce((datos->>'checkout_at')::timestamptz, now()), resultado = datos->>'resultado',
         receptor = datos->>'receptor', firma = datos->>'firma', foto = datos->>'foto', fotos = datos->'fotos',
         firma_de = quien
   where id = parada;
  get diagnostics n = row_count; if n <> 1 then raise exception 'No se pudo actualizar la parada' using errcode = '42501'; end if;
  if s.pedido_id is not null then
    update pedidos set estado = est_ped where id = s.pedido_id;
    get diagnostics n = row_count; if n <> 1 then raise exception 'No se pudo actualizar el pedido' using errcode = '42501'; end if;
  end if;
  return jsonb_build_object('parada', parada, 'estado', est_p);
end $$;
revoke execute on function public.registrar_entrega(uuid, text, jsonb, jsonb) from public, anon;
grant execute on function public.registrar_entrega(uuid, text, jsonb, jsonb) to authenticated;

-- El conductor puede escribir firma_de (misma lista blanca de columnas que antes + firma_de)
drop trigger if exists tr_guardia_conductor on paradas;
create trigger tr_guardia_conductor before update on paradas for each row execute function dgp_private.guardia_conductor(
  'estado,checkin_at,checkin_lat,checkin_lng,distancia_checkin_m,checkout_at,fotos,foto,receptor,firma,firma_de,resultado,eta,updated_at',
  'pendiente>en_sitio,pendiente>atendida,en_sitio>atendida,en_sitio>parcial,en_sitio>no_entregada,pendiente>parcial,pendiente>no_entregada');
