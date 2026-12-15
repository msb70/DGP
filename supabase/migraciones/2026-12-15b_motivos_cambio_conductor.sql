-- DGP · Catálogo «Motivos de cambio de conductor» (15-dic-2026). Idempotente.
-- · La ventana «Cambiar conductor» ya no pide el motivo a mano: se elige de este catálogo (editable en Catálogo).
-- · El primero de la lista (menor «orden») sale marcado por defecto: «Error de asignación de conductor».
-- · Los que requieren nota piden el detalle. En conductor_cambios.motivo se guarda el texto (nombre + nota), como antes.
-- · Se desactivan, no se borran.
create table if not exists public.motivos_cambio_conductor (
  codigo        text primary key check (codigo ~ '^[a-z0-9_]{1,30}$'),
  nombre        text not null check (length(trim(nombre)) between 3 and 120),
  requiere_nota boolean not null default false,
  orden         integer,
  activa        boolean not null default true,
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now()
);
alter table public.motivos_cambio_conductor enable row level security;
revoke all on public.motivos_cambio_conductor from anon;
grant select, insert, update on public.motivos_cambio_conductor to authenticated;
insert into dgp_private.tabla_permisos (tabla, permisos) values ('motivos_cambio_conductor', array['catalogo.editar'])
  on conflict (tabla) do update set permisos = excluded.permisos;
drop policy if exists p_sel on public.motivos_cambio_conductor;
drop policy if exists p_ins on public.motivos_cambio_conductor;
drop policy if exists p_upd on public.motivos_cambio_conductor;
create policy p_sel on public.motivos_cambio_conductor for select to authenticated using (dgp_private.perfil_activo());
create policy p_ins on public.motivos_cambio_conductor for insert to authenticated with check (dgp_private.escribe('motivos_cambio_conductor'));
create policy p_upd on public.motivos_cambio_conductor for update to authenticated using (dgp_private.escribe('motivos_cambio_conductor')) with check (dgp_private.escribe('motivos_cambio_conductor'));
drop trigger if exists tr_sin_html on public.motivos_cambio_conductor;
create trigger tr_sin_html before insert or update on public.motivos_cambio_conductor for each row execute function dgp_private.sin_html();

insert into public.motivos_cambio_conductor (codigo, nombre, requiere_nota, orden) values
  ('error_asignacion', 'Error de asignación de conductor', false, 1),
  ('enfermo',          'Conductor enfermo o incapacitado', false, 2),
  ('ausencia',         'Ausencia o llegada tarde del conductor', false, 3),
  ('vacaciones',       'Vacaciones o permiso', false, 4),
  ('cambio_turno',     'Cambio de turno', false, 5),
  ('necesidad_op',     'Reasignación por necesidad de la operación', false, 6),
  ('cambio_camion',    'Cambio de camión (avería o mantenimiento)', false, 7),
  ('documentos',       'Licencia o documentos del conductor vencidos', false, 8),
  ('disciplinario',    'Medida disciplinaria', true, 9),
  ('otro',             'Otro (explicar)', true, 99)
on conflict (codigo) do nothing;
