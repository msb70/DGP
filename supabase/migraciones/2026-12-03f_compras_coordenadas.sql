-- DGP · 3-dic-2026: órdenes de compra automáticas, coordenadas de vuelta a Zoho y control de coordenada falsa. Idempotente.
--
-- 1. COMPRAS. El proveedor tiene su ruta en Zoho (campo «Rutas» del contacto, el mismo de los clientes). Sus órdenes de compra
--    abiertas se sincronizan a `compras` y, al planificar el día de esa ruta, entran solas como parada de recogida en el viaje.
--    Proveedor sin ruta (o con la ruta de retiro en bodega): su orden no entra.
-- 2. COORDENADAS A ZOHO. Las coordenadas precisas de una dirección (GPS de la entrega o geocodificación exacta) se escriben en
--    latitude/longitude de esa dirección en Zoho (campos nativos del contacto). Se lleva control de lo enviado.
-- 3. COORDENADA SOSPECHOSA. Avisos a la torre cuando la entrega se registra lejos de la ubicación ya validada del cliente
--    (con quién y cuándo la fijó) o cuando la primera ubicación por GPS queda muy lejos de la aproximada.

-- 1 ── Proveedores y compras ────────────────────────────────────────────────────────────────────────────────────────────────
create table if not exists public.proveedores (
  id              uuid primary key default gen_random_uuid(),
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now(),
  zoho_contact_id text not null unique,
  nombre          text not null,
  ruta_zoho       text,                    -- valor del campo «Rutas» en Zoho
  zona_codigo     text,                    -- ruta reconocida (R1…); null = sin ruta → sus órdenes no entran
  telefono        text,
  direccion       text,
  lat             double precision,
  lng             double precision,
  geo_estado      text,                    -- aproximada | automatica | validada | manual | no_encontrada | sin_direccion
  geo_fuente      text,
  geo_detalle     text
);
create table if not exists public.compras (
  id                    uuid primary key default gen_random_uuid(),
  created_at            timestamptz not null default now(),
  updated_at            timestamptz not null default now(),
  zoho_purchaseorder_id text not null unique,
  numero                text not null,
  proveedor_id          uuid references public.proveedores(id) on delete set null,
  proveedor             text,
  zona_codigo           text,
  fecha_entrega         date,               -- fecha de entrega esperada de la OC: no se planifica antes
  zoho_estado           text,
  total                 numeric(12,2),
  lineas                jsonb not null default '[]'::jsonb,   -- [{sku, articulo, cantidad}] pendientes de recibir
  estado                text not null default 'pendiente' check (estado in ('pendiente', 'planificada', 'recogida', 'cerrada')),
  ruta_id               uuid references public.rutas(id) on delete set null,
  parada_id             uuid,
  nota                  text,
  zoho_modificado       text                -- last_modified_time de la OC: si no cambió, no se vuelve a pedir el detalle
);
create index if not exists ix_compras_pend on public.compras (zona_codigo, fecha_entrega) where estado = 'pendiente';
comment on table public.compras is 'Órdenes de compra de Zoho por recoger en el proveedor. estado: pendiente → planificada (parada en un viaje) → recogida | cerrada (recibida en Zoho sin pasar por aquí).';

alter table public.paradas add column if not exists compra_id uuid references public.compras(id) on delete set null;

do $$ declare t text; begin
  foreach t in array array['proveedores', 'compras'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('revoke all on public.%I from anon', t);
    execute format('grant select, insert, update on public.%I to authenticated', t);
    insert into dgp_private.tabla_permisos (tabla, permisos) values (t, array['planificar', 'catalogo.editar']) on conflict (tabla) do update set permisos = excluded.permisos;
    execute format('drop policy if exists p_sel on public.%I', t);
    execute format('drop policy if exists p_ins on public.%I', t);
    execute format('drop policy if exists p_upd on public.%I', t);
    execute format('create policy p_sel on public.%I for select to authenticated using (dgp_private.oficina())', t);
    execute format('create policy p_ins on public.%I for insert to authenticated with check (dgp_private.escribe(%L))', t, t);
    execute format('create policy p_upd on public.%I for update to authenticated using (dgp_private.escribe(%L)) with check (dgp_private.escribe(%L))', t, t, t);
    execute format('drop trigger if exists tr_sin_html on public.%I', t);
    execute format('create trigger tr_sin_html before insert or update on public.%I for each row execute function dgp_private.sin_html()', t);
  end loop;
end $$;

-- La parada manda: al crearse en un viaje la compra queda planificada; al borrarse (rehacer la propuesta) vuelve a pendiente;
-- al cerrarla el conductor queda recogida (o vuelve a pendiente si no se pudo recoger).
create or replace function dgp_private.compra_de_parada() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if tg_op = 'DELETE' then
    if old.compra_id is not null then
      update compras set estado = 'pendiente', ruta_id = null, parada_id = null, updated_at = now() where id = old.compra_id and parada_id = old.id and estado = 'planificada';
    end if;
    return old;
  end if;
  if new.compra_id is null then return new; end if;
  if tg_op = 'INSERT' then
    update compras set estado = 'planificada', ruta_id = new.ruta_id, parada_id = new.id, updated_at = now() where id = new.compra_id and estado in ('pendiente', 'planificada');
  elsif new.estado is distinct from old.estado then
    if new.estado = 'atendida' then
      update compras set estado = 'recogida', updated_at = now(), nota = left(coalesce(new.resultado, 'Recogida'), 300) where id = new.compra_id;
    elsif new.estado = 'no_entregada' then
      update compras set estado = 'pendiente', ruta_id = null, parada_id = null, updated_at = now(), nota = left('No se recogió: ' || coalesce(new.resultado, ''), 300) where id = new.compra_id;
    end if;
  end if;
  return new;
end $$;
drop trigger if exists tr_compra_de_parada on public.paradas;
create trigger tr_compra_de_parada after insert or update of estado or delete on public.paradas for each row execute function dgp_private.compra_de_parada();

insert into reglas (clave, valor, descripcion, accion)
values ('compras', '{"activo": true, "dias": 30, "duracion_min": 20}', 'Órdenes de compra de Zoho: las abiertas de proveedores con ruta en Zoho (campo «Rutas») entran solas como parada de recogida en el viaje de esa ruta el día de su fecha de entrega o después. dias: antigüedad máxima de las órdenes que se traen. duracion_min: tiempo de la parada.', 'planificacion')
on conflict (clave) do nothing;

-- 2 ── Coordenadas de vuelta a Zoho ─────────────────────────────────────────────────────────────────────────────────────────
alter table public.cliente_direcciones add column if not exists zoho_geo_lat double precision;
alter table public.cliente_direcciones add column if not exists zoho_geo_lng double precision;
alter table public.cliente_direcciones add column if not exists zoho_geo_at timestamptz;
alter table public.cliente_direcciones add column if not exists zoho_geo_error text;
comment on column public.cliente_direcciones.zoho_geo_lat is 'Última latitud escrita en la dirección de Zoho (latitude). Distinta de lat = pendiente de enviar.';
-- Direcciones con coordenada precisa que aún no está en Zoho (o cambió). Solo la función «zoho» (service_role).
create or replace function public.coordenadas_pendientes(lote int default 20) returns table (id uuid, zoho_contact_id text, zoho_address_id text, lat double precision, lng double precision, direccion text, cliente text)
language sql stable security definer set search_path = public, pg_temp as $$
  select d.id, c.zoho_contact_id, d.zoho_address_id, d.lat, d.lng, d.direccion, c.nombre
    from cliente_direcciones d join clientes c on c.id = d.cliente_id
   where d.zoho_address_id is not null and c.zoho_contact_id is not null and d.lat is not null
     and d.geo_estado in (select jsonb_array_elements_text(coalesce((select valor->'estados' from reglas where clave = 'coordenadas_zoho'), '["validada","automatica","manual"]'::jsonb)))
     and coalesce((select (valor->>'activo')::boolean from reglas where clave = 'coordenadas_zoho'), true)
     and (d.zoho_geo_lat is distinct from d.lat or d.zoho_geo_lng is distinct from d.lng)
     and (d.zoho_geo_error is null or d.zoho_geo_at < now() - interval '1 day')   -- un error se reintenta al día siguiente
   order by d.geo_at desc nulls last
   limit greatest(1, least(lote, 100)) $$;
revoke all on function public.coordenadas_pendientes(int) from public, anon, authenticated;
grant execute on function public.coordenadas_pendientes(int) to service_role;
insert into reglas (clave, valor, descripcion, accion)
values ('coordenadas_zoho', '{"activo": true, "estados": ["validada", "automatica", "manual"]}', 'Escribe en Zoho (latitude/longitude de la dirección del contacto) las coordenadas precisas de cada dirección de entrega. estados: qué coordenadas se envían; las «aproximadas» (centro del barrio) no se envían para no ensuciar Zoho.', 'integraciones')
on conflict (clave) do nothing;

-- 3 ── Coordenada sospechosa ────────────────────────────────────────────────────────────────────────────────────────────────
insert into reglas (clave, valor, descripcion, accion)
values ('coordenada_sospechosa', '{"metros_validada": 300, "km_primera": 3}', 'Control de ubicación falsa. metros_validada: si una entrega se registra a más de esta distancia de la ubicación YA validada del cliente, alerta alta a la torre con quién y cuándo fijó la ubicación guardada (una de las dos está mal). km_primera: si la primera ubicación por GPS cae a más de estos km de la aproximada, se guarda (hasta gps_entrega.max_km) pero queda alerta para revisarla.', 'alerta')
on conflict (clave) do nothing;

create or replace function dgp_private.gps_entrega() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
declare p pedidos; d cliente_direcciones; regla jsonb; sosp jsonb; maxkm double precision; dist double precision; cond text; cli text;
begin
  if new.pedido_id is null or new.checkin_lat is null or new.checkin_lng is null then return new; end if;
  if new.estado not in ('atendida', 'parcial') or old.estado in ('atendida', 'parcial') then return new; end if;
  select valor into regla from reglas where clave = 'gps_entrega';
  if coalesce((regla->>'activo')::boolean, true) is false then return new; end if;
  select valor into sosp from reglas where clave = 'coordenada_sospechosa';
  maxkm := coalesce((regla->>'max_km')::double precision, 20);
  select * into p from pedidos where id = new.pedido_id;
  if p.direccion_id is null then return new; end if;
  select * into d from cliente_direcciones where id = p.direccion_id for update;
  if not found then return new; end if;
  select r.conductor into cond from rutas r where r.id = new.ruta_id;
  select c.nombre into cli from clientes c where c.id = p.cliente_id;
  -- 3-dic: dirección ya validada → la entrega debe caer en la misma puerta
  if d.geo_estado = 'validada' then
    if d.lat is not null then
      dist := dgp_private.km(d.lat, d.lng, new.checkin_lat, new.checkin_lng) * 1000;
      if dist > coalesce((sosp->>'metros_validada')::double precision, 300) then
        insert into alertas (tipo, severidad, titulo, detalle, entidad, destinatario)
        values ('coordenada', 'alta', format('%s: entrega a %s m de la ubicación guardada de %s', p.numero_so, round(dist::numeric), coalesce(cli, 'el cliente')),
                left(format('%s registró la entrega a %s m de la ubicación validada de «%s». La ubicación guardada viene de: %s. Una de las dos no es real: revisar con los conductores.',
                       coalesce(cond, 'El conductor'), round(dist::numeric), left(d.direccion, 120), coalesce(d.geo_detalle, d.geo_fuente, 'sin detalle')), 1000),
                'pedido', 'Torre de control');
      end if;
    end if;
    return new;
  end if;
  if new.checkin_lat not between 7 and 9.7 or new.checkin_lng not between -83.1 and -77.1 then return new; end if;
  if d.lat is not null then
    dist := dgp_private.km(d.lat, d.lng, new.checkin_lat, new.checkin_lng);
    if dist > maxkm then
      insert into alertas (tipo, severidad, titulo, detalle, entidad, destinatario)
      values ('direccion', 'media', format('%s: GPS de la entrega a %s km de la dirección', p.numero_so, round(dist::numeric, 1)),
              format('El check-in de %s quedó a %s km de la coordenada aproximada de «%s». No se guardó: revisar la dirección en Zoho o fijarla a mano en Catálogo.', coalesce(cond, 'el conductor'), round(dist::numeric, 1), left(d.direccion, 120)),
              'pedido', 'Torre de control');
      return new;
    end if;
    if dist > coalesce((sosp->>'km_primera')::double precision, 3) then
      insert into alertas (tipo, severidad, titulo, detalle, entidad, destinatario)
      values ('coordenada', 'media', format('%s: primera ubicación de %s a %s km de la aproximada', p.numero_so, coalesce(cli, 'el cliente'), round(dist::numeric, 1)),
              format('%s fijó por GPS la ubicación de «%s» a %s km del barrio que dice la dirección. Se guardó: confirmar que es la puerta del cliente.', coalesce(cond, 'El conductor'), left(d.direccion, 120), round(dist::numeric, 1)),
              'pedido', 'Torre de control');
    end if;
  end if;
  update cliente_direcciones set lat = new.checkin_lat, lng = new.checkin_lng, geo_estado = 'validada', geo_fuente = 'gps_entrega',
         geo_detalle = left(format('GPS de %s al entregar %s (%s)%s', coalesce(cond, 'el conductor'), p.numero_so, to_char(coalesce(new.checkin_at, now()) at time zone 'America/Panama', 'DD-MM-YYYY HH24:MI'),
                       case when dist is not null then format(' · %s km de la aproximada', round(dist::numeric, 1)) else '' end), 300),
         geo_at = now(), updated_at = now()
   where id = d.id;
  insert into auditoria (entidad, accion, detalle, actor, automatico)
  values ('cliente_direcciones', 'gps_entrega', format('Coordenada fijada por GPS de entrega: %s · %s · %s', p.numero_so, coalesce(cond, 'conductor'), left(d.direccion, 150)), 'conductor (GPS)', true);
  return new;
end $$;

-- 4 ── Cron: dos pasos más en la cadena (clientes → artículos → pedidos → compras → coordenadas) ─────────────────────────────
create or replace function dgp_private.zoho_cron_lanzar(pagina integer default 1, paso text default 'clientes') returns void
 language plpgsql security definer set search_path to 'public', 'pg_temp' as $function$
declare z record;
begin
  select * into z from dgp_private.zoho_cron where id = 1 and activo;
  if not found then return; end if;
  if not exists (select 1 from integraciones where sistema in ('zoho_books', 'zoho_inventory') and activo) then return; end if;
  if paso not in ('clientes', 'articulos', 'pedidos', 'compras', 'coordenadas') then return; end if;
  perform net.http_post(url := z.dispatch_url,
    body := jsonb_build_object('accion', 'cron_pedidos', 'paso', paso, 'pagina', greatest(1, pagina)),
    headers := jsonb_build_object('Content-Type', 'application/json', 'x-dgp-cron', z.cron_secret, 'Authorization', 'Bearer ' || z.apikey, 'apikey', z.apikey),
    timeout_milliseconds := 5000);
  update dgp_private.zoho_cron set ultimo_lanzado = now() where id = 1;
end $function$;
create or replace function public.zoho_cron_siguiente(t text, paso text, pagina integer) returns boolean
 language plpgsql security definer set search_path to 'public', 'pg_temp' as $function$
begin
  if not public.zoho_cron_valido(t) then return false; end if;
  if pagina is null or pagina < 1 or pagina > 200 or paso not in ('clientes', 'articulos', 'pedidos', 'compras', 'coordenadas') then return false; end if;
  perform dgp_private.zoho_cron_lanzar(pagina, paso);
  return true;
end $function$;
revoke all on function public.zoho_cron_siguiente(text, text, integer) from public, anon, authenticated;
grant execute on function public.zoho_cron_siguiente(text, text, integer) to service_role;
