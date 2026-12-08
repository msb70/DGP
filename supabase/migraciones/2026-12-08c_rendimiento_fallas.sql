-- 8-dic-2026 · Rendimiento y fallas del diagnóstico del 8-dic (claude/2026-12-08_DGP_Diagnostico_Rendimiento_Fallas.md).
-- Idempotente. Orden: después de 2026-12-08b_revision_seguridad.sql.

-- ===== F3: los manifiestos guardaban nombres de demo como preparador y cargador =====
update public.manifiestos set preparador = null where preparador = 'Marta Rojas';
update public.manifiestos set cargador = null where cargador = 'Diego Castillo';

-- ===== F2: coordenadas a Zoho. Si Zoho responde bien pero no guarda la coordenada en esa dirección, reintentar cada día solo
-- gasta llamadas (14–20 errores por corrida). Ese caso se reintenta a los 30 días; los demás errores, al día siguiente.
create or replace function public.coordenadas_pendientes(lote int default 20) returns table (id uuid, zoho_contact_id text, zoho_address_id text, lat double precision, lng double precision, direccion text, cliente text)
language sql stable security definer set search_path = public, pg_temp as $$
  select d.id, c.zoho_contact_id, d.zoho_address_id, d.lat, d.lng, d.direccion, c.nombre
    from cliente_direcciones d join clientes c on c.id = d.cliente_id
   where d.zoho_address_id is not null and c.zoho_contact_id is not null and d.lat is not null
     and d.geo_estado in (select jsonb_array_elements_text(coalesce((select valor->'estados' from reglas where clave = 'coordenadas_zoho'), '["validada","automatica","manual"]'::jsonb)))
     and coalesce((select (valor->>'activo')::boolean from reglas where clave = 'coordenadas_zoho'), true)
     and (d.zoho_geo_lat is distinct from d.lat or d.zoho_geo_lng is distinct from d.lng)
     and (d.zoho_geo_error is null
          or (d.zoho_geo_error ilike '%no guardó%' and d.zoho_geo_at < now() - interval '30 days')
          or (d.zoho_geo_error not ilike '%no guardó%' and d.zoho_geo_at < now() - interval '1 day'))
   order by d.geo_at desc nulls last
   limit greatest(1, least(lote, 100)) $$;
revoke all on function public.coordenadas_pendientes(int) from public, anon, authenticated;
grant execute on function public.coordenadas_pendientes(int) to service_role;

-- ===== P6: RLS — las funciones de permiso se evaluaban fila por fila =====
-- `dgp_private.escribe('pedidos')`, `tiene('x')`, `oficina()`, `auth.uid()`… no dependen de la fila, pero escritas a secas en la
-- política Postgres las llama por cada fila (clientes: 435 ms por página). Envueltas en `( SELECT … )` se calculan una vez por
-- consulta (initplan). Solo se envuelven las que tienen argumentos constantes; ruta_propia(id) / pedido_propio(pedido_id) dependen
-- de la fila y se quedan. Idempotente: no envuelve dos veces.
create or replace function dgp_private._rls_initplan(e text) returns text language sql immutable as $f$
  select regexp_replace(e,
    '(?<!SELECT )(auth\.uid\(\)|dgp_private\.(?:oficina|perfil_activo|nombre_usuario|rol_actual)\(\)|dgp_private\.(?:escribe|tiene)\(''[^'']*''::text\)|dgp_private\.tiene_alguno\(ARRAY\[[^\]]*\]\))',
    '( SELECT \1)', 'g')
$f$;
do $$
declare p record; q text; c text; sql text;
begin
  for p in select schemaname, tablename, policyname, qual, with_check from pg_policies where schemaname = 'public' loop
    q := case when p.qual is null then null else dgp_private._rls_initplan(p.qual) end;
    c := case when p.with_check is null then null else dgp_private._rls_initplan(p.with_check) end;
    if q is distinct from p.qual or c is distinct from p.with_check then
      sql := format('alter policy %I on %I.%I', p.policyname, p.schemaname, p.tablename);
      if q is not null then sql := sql || format(' using (%s)', q); end if;
      if c is not null then sql := sql || format(' with check (%s)', c); end if;
      execute sql;
    end if;
  end loop;
end $$;
drop function dgp_private._rls_initplan(text);

-- ===== P7: índices para las llaves foráneas sin índice (joins y borrados en cascada sin barrido completo) =====
do $$
declare f record;
begin
  for f in
    select c.conrelid::regclass as tabla, a.attname as col, cl.relname as tnom
      from pg_constraint c
      join pg_class cl on cl.oid = c.conrelid join pg_namespace n on n.oid = cl.relnamespace
      join pg_attribute a on a.attrelid = c.conrelid and a.attnum = c.conkey[1]
     where c.contype = 'f' and n.nspname = 'public' and array_length(c.conkey, 1) = 1
       and not exists (select 1 from pg_index i where i.indrelid = c.conrelid and i.indkey[0] = c.conkey[1])
  loop
    execute format('create index if not exists %I on %s (%I)', left('ix_' || f.tnom || '_' || f.col, 63), f.tabla, f.col);
  end loop;
end $$;
