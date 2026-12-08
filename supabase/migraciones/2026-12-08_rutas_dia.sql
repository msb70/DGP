-- 8-dic-2026 (Miguel): rutas que salen cada día, elegidas a mano en Planificación, compartidas por todos los usuarios.
-- Sin fila para una fecha, mandan los días de cada ruta (zonas.dias). Lectura: todo usuario autenticado. Escritura: permiso planificar.
create table if not exists public.rutas_dia (
  fecha date primary key,
  zonas text[] not null default '{}',
  actor text,
  updated_at timestamptz not null default now()
);
alter table public.rutas_dia enable row level security;
insert into dgp_private.tabla_permisos (tabla, permisos) values ('rutas_dia', array['planificar']) on conflict (tabla) do update set permisos = excluded.permisos;
drop policy if exists p_sel on public.rutas_dia; drop policy if exists p_ins on public.rutas_dia; drop policy if exists p_upd on public.rutas_dia; drop policy if exists p_del on public.rutas_dia;
create policy p_sel on public.rutas_dia for select to authenticated using (true);
create policy p_ins on public.rutas_dia for insert to authenticated with check (dgp_private.escribe('rutas_dia'));
create policy p_upd on public.rutas_dia for update to authenticated using (dgp_private.escribe('rutas_dia')) with check (dgp_private.escribe('rutas_dia'));
create policy p_del on public.rutas_dia for delete to authenticated using (dgp_private.escribe('rutas_dia'));
grant select, insert, update, delete on public.rutas_dia to authenticated;
