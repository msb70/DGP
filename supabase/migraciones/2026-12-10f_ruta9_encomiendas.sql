-- 10-dic-2026 (Miguel) · Ruta 9 = encomiendas. Las órdenes de la Ruta 9 traen en Zoho, en el campo estándar «Método de entrega»
-- de la ORDEN DE VENTA, el texto «Empresa de encomienda / Dirección». El camión no va al cliente sino a la empresa de encomienda.
--   · encomiendas: catálogo de empresas de encomienda con su dirección y su ubicación (se registra una vez; Catálogo de datos).
--   · pedidos.metodo_entrega_orden: texto crudo del «Método de entrega» de la orden (lo escribe la sincronización con Zoho).
--   · pedidos.encomienda_id / encomienda_empresa / encomienda_direccion: lo que se separó del texto.
--   · tr_pedido_encomienda: en la Ruta 9 separa el texto, enlaza (o crea) la encomienda del catálogo y pone el destino del paquete
--     en la encomienda (dirección y coordenada); el resto de la plataforma (motor, manifiestos, conductor) ya usa ese destino.
--     Sin «Empresa / Dirección» el paquete queda sin encomienda y la validación lo manda a excepción (app.js evaluarCliente).
--   · La Ruta 9 deja de ser «retiro en bodega»: sale en camión con mínimo y máximo como las demás.
-- Solo añade objetos; las demás rutas no cambian. Idempotente.
create table if not exists public.encomiendas (
  id          uuid primary key default gen_random_uuid(),
  clave       text not null unique,                 -- nombre normalizado (sin tildes, minúsculas): enlaza el texto de Zoho
  nombre      text not null,
  direccion   text,
  lat         double precision,
  lng         double precision,
  geo_estado  text not null default 'pendiente',    -- pendiente | manual | validada
  telefono    text,
  notas       text,
  activa      boolean not null default true,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);
alter table public.encomiendas enable row level security;
revoke all on public.encomiendas from anon;
grant select, insert, update on public.encomiendas to authenticated;
insert into dgp_private.tabla_permisos (tabla, permisos) values ('encomiendas', array['catalogo.editar']) on conflict (tabla) do update set permisos = excluded.permisos;
drop policy if exists p_sel on public.encomiendas;
drop policy if exists p_ins on public.encomiendas;
drop policy if exists p_upd on public.encomiendas;
create policy p_sel on public.encomiendas for select to authenticated using ((select dgp_private.perfil_activo()));
create policy p_ins on public.encomiendas for insert to authenticated with check ((select dgp_private.escribe('encomiendas')));
create policy p_upd on public.encomiendas for update to authenticated using ((select dgp_private.escribe('encomiendas'))) with check ((select dgp_private.escribe('encomiendas')));
drop trigger if exists tr_sin_html on public.encomiendas;
create trigger tr_sin_html before insert or update on public.encomiendas for each row execute function dgp_private.sin_html();

alter table public.pedidos add column if not exists metodo_entrega_orden text;
alter table public.pedidos add column if not exists encomienda_id uuid references public.encomiendas(id) on delete set null;
alter table public.pedidos add column if not exists encomienda_empresa text;
alter table public.pedidos add column if not exists encomienda_direccion text;
create index if not exists ix_pedidos_encomienda on public.pedidos(encomienda_id);

create or replace function dgp_private.encomienda_clave(t text) returns text language sql immutable as $$
  select nullif(trim(regexp_replace(translate(lower(coalesce(t, '')), 'áéíóúüñ', 'aeiouun'), '[^a-z0-9]+', ' ', 'g')), '')
$$;

create or replace function dgp_private.pedido_encomienda() returns trigger language plpgsql security definer set search_path = public, pg_temp as $$
declare txt text; emp text; dir text; k text; e encomiendas; p int;
begin
  if new.zona_codigo is distinct from 'R9' then
    if new.encomienda_id is not null then new.encomienda_id := null; new.encomienda_empresa := null; new.encomienda_direccion := null; end if;
    return new;
  end if;
  txt := trim(coalesce(new.metodo_entrega_orden, '')); p := position('/' in txt);
  emp := case when p > 0 then trim(substr(txt, 1, p - 1)) else '' end;
  dir := case when p > 0 then trim(substr(txt, p + 1)) else '' end;
  k := dgp_private.encomienda_clave(emp);
  if k is null then   -- sin «Empresa / Dirección»: la validación lo deja en excepción
    new.encomienda_id := null; new.encomienda_empresa := null; new.encomienda_direccion := null; return new;
  end if;
  select * into e from encomiendas where clave = k;
  if not found then
    insert into encomiendas (clave, nombre, direccion) values (k, left(emp, 120), nullif(left(dir, 400), ''))
      on conflict (clave) do nothing;
    select * into e from encomiendas where clave = k;
  end if;
  new.encomienda_id := e.id; new.encomienda_empresa := e.nombre; new.encomienda_direccion := coalesce(nullif(dir, ''), e.direccion);
  new.direccion_id := null;   -- el GPS de la entrega no debe corregir una dirección del cliente
  new.direccion_entrega := left(e.nombre || coalesce(' · ' || new.encomienda_direccion, ''), 500);
  new.entrega_lat := e.lat; new.entrega_lng := e.lng;
  new.entrega_geo_estado := case when e.lat is null or e.lng is null then 'pendiente' else coalesce(nullif(e.geo_estado, 'pendiente'), 'manual') end;
  return new;
end $$;
revoke all on function dgp_private.pedido_encomienda() from public;
drop trigger if exists tr_pedido_encomienda on public.pedidos;
create trigger tr_pedido_encomienda before insert or update on public.pedidos for each row execute function dgp_private.pedido_encomienda();

-- Al completar o corregir la ubicación de una encomienda, sus paquetes abiertos sin camión toman el destino nuevo
create or replace function dgp_private.encomienda_propagar() returns trigger language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if (new.lat, new.lng, new.nombre, new.direccion, new.geo_estado) is distinct from (old.lat, old.lng, old.nombre, old.direccion, old.geo_estado) then
    update pedidos set updated_at = now() where encomienda_id = new.id and ruta_id is null
       and estado in ('pendiente_validar', 'elegible', 'en_excepcion', 'diferido');
  end if;
  return new;
end $$;
revoke all on function dgp_private.encomienda_propagar() from public;
drop trigger if exists tr_encomienda_propagar on public.encomiendas;
create trigger tr_encomienda_propagar after update on public.encomiendas for each row execute function dgp_private.encomienda_propagar();

-- La Ruta 9 sale en camión (mínimo y máximo como las demás)
update public.zonas set tipo = 'entrega', nombre = 'Ruta 9 · Encomiendas' where codigo = 'R9';

-- Paquetes abiertos de la Ruta 9 sin encomienda (eran «retiro en bodega»): a excepción, para que el motor no los cargue al
-- camión hacia la dirección del cliente. Al sincronizar con Zoho toman su encomienda; «Validar elegibilidad» los libera.
update public.pedidos set estado = 'en_excepcion',
       causa = 'Ruta 9 (encomiendas): falta «Empresa de encomienda / Dirección» en «Método de entrega» de la orden · corregir en Zoho, sincronizar y validar',
       updated_at = now()
 where zona_codigo = 'R9' and ruta_id is null and encomienda_id is null and estado in ('pendiente_validar', 'elegible');
