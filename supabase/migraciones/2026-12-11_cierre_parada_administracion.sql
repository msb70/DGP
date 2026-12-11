-- DGP · 11-dic-2026 (Miguel): administración puede cerrar una parada desde «Seguimiento en vivo» cuando comprueba que el
-- chofer está en sitio (GPS, llamada…). Solo entrega total o no entregada (la parcial pide cantidades: sigue en la app del
-- conductor). Sin firma: pide el nombre de quien recibe (entrega total) y una nota de cómo se comprobó. Queda firma_de =
-- 'administracion' y quién la cerró. Solo usuarios con el permiso «seguimiento.incidencias». El conductor no cambia. Idempotente.
alter table paradas drop constraint if exists ck_paradas_firma_de;
alter table paradas add constraint ck_paradas_firma_de check (firma_de is null or firma_de in ('receptor', 'conductor', 'administracion'));
comment on column paradas.firma_de is 'Quién cerró la entrega: receptor (firma, entrega total o parcial), conductor (firma, no entregada) o administracion (cerrada desde Seguimiento sin firma).';

create or replace function public.registrar_entrega(parada uuid, resultado text, datos jsonb, lineas jsonb default '[]'::jsonb) returns jsonb
language plpgsql security invoker set search_path = public, pg_temp as $$
declare s paradas; est_p text; est_ped text; l jsonb; n int; quien text; adm boolean := coalesce((datos->>'cierre_admin')::boolean, false);
begin
  select * into s from paradas where id = parada;
  if not found then raise exception 'Parada no encontrada o fuera de tus rutas' using errcode = '42501'; end if;
  est_p := case resultado when 'total' then 'atendida' when 'parcial' then 'parcial' when 'no' then 'no_entregada' end;
  est_ped := case resultado when 'total' then 'entregado' when 'parcial' then 'parcial' when 'no' then 'no_entregado' end;
  if est_p is null then raise exception 'Resultado de entrega inválido: %', resultado using errcode = '22023'; end if;
  if adm then
    if not dgp_private.tiene('seguimiento.incidencias') then raise exception 'No tienes permiso para cerrar paradas desde administración' using errcode = '42501'; end if;
    if resultado = 'parcial' then raise exception 'La entrega parcial se registra desde la app del conductor (pide las cantidades)' using errcode = '22023'; end if;
    if s.estado not in ('pendiente', 'en_sitio') then raise exception 'La parada ya está cerrada' using errcode = '22023'; end if;
    if length(trim(coalesce(datos->>'nota_admin', ''))) < 3 then raise exception 'Falta la nota: cómo se comprobó que el chofer está en sitio' using errcode = '22023'; end if;
    quien := 'administracion';
  else
    quien := case when registrar_entrega.resultado = 'no' then 'conductor' else 'receptor' end;   -- el parámetro se llama igual que la columna paradas.resultado
    -- 3-dic-2026: firma obligatoria (imagen de la firma dibujada en la app)
    if coalesce(datos->>'firma', '') !~ '^data:image/' then
      raise exception '%', case when resultado = 'no' then 'Falta la firma del conductor: sin firma no se registra la no entrega'
                                else 'Falta la firma de quien recibe: sin firma no se registra la entrega' end using errcode = '22023';
    end if;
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
         receptor = datos->>'receptor', firma = case when adm then null else datos->>'firma' end, foto = datos->>'foto', fotos = datos->'fotos',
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
