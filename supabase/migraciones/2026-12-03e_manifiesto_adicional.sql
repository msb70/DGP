-- DGP · 3-dic-2026 (reunión): no se agregan facturas a un manifiesto ya en armado. Lo que entra después a ese camión va en un
-- MANIFIESTO ADICIONAL con su propio armador responsable (cada uno responde solo por lo que sacó).
--   armados.numero  : 1 = manifiesto principal del camión en la fecha; 2, 3… = adicionales.
--   armados.pedidos : facturas que cubre ese manifiesto. El principal la fija al empezar el armado; vacío = todas las del camión.
-- Idempotente.
alter table public.armados add column if not exists numero int not null default 1;
alter table public.armados add column if not exists pedidos uuid[];
alter table public.armados drop constraint if exists ck_armados_numero;
alter table public.armados add constraint ck_armados_numero check (numero >= 1);
-- antes: un solo armado por camión y fecha → ahora uno por camión, fecha y número
do $$ declare c text; begin
  for c in select con.conname from pg_constraint con join pg_class t on t.oid = con.conrelid join pg_namespace n on n.oid = t.relnamespace
            where n.nspname = 'public' and t.relname = 'armados' and con.contype = 'u'
              and (select array_agg(a.attname::text order by a.attname) from unnest(con.conkey) k join pg_attribute a on a.attrelid = t.oid and a.attnum = k) = array['fecha', 'vehiculo_id'] loop
    execute format('alter table public.armados drop constraint %I', c);
  end loop;
end $$;
create unique index if not exists ux_armados_fecha_vehiculo_numero on public.armados (fecha, vehiculo_id, numero);
comment on column public.armados.numero is '1 = manifiesto principal del camión en la fecha; 2, 3… = manifiestos adicionales (facturas que entraron con el armado ya empezado).';
comment on column public.armados.pedidos is 'Facturas (pedidos.id) que cubre este manifiesto. El principal la fija al empezar el armado; vacío = todas las del camión.';
