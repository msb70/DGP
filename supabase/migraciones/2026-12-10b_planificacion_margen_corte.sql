-- 10-dic-2026 (Miguel) · Planificación continua, fase 2.
-- F4 · margen_reserva: la propuesta del motor llena cada vehículo hasta (100 − pct) % de su monto máximo y deja hueco para los
--      pedidos que llegan durante el día. «Encajar nuevos» y la asignación a mano sí pueden llegar al 100 %. pct 0 = sin margen.
-- F5 · hora_corte: hora (Panamá, HH:MM) del día ANTERIOR a partir de la cual un paquete que entra para ese día es «tardío» y
--      encajarlo pide una causa. Vacía = sin corte (pendiente de que DGP la decida).
--      planificacion_dia: estado del plan de cada día (borrador → cerrado). Cerrado: «Generar propuesta» queda bloqueado y los
--      cambios se hacen con «Encajar nuevos» o «Asignar camión…», con causa. Se cierra a mano o al liberar el primer viaje.
-- Idempotente; no toca datos operativos.
insert into public.reglas (clave, valor, descripcion, accion, actualizado_por) values
  ('margen_reserva', '{"pct": 10}'::jsonb, 'Margen que la propuesta automática deja libre en cada vehículo (% de su monto máximo) para los pedidos que llegan durante el día. «Encajar nuevos» y la asignación a mano pueden usarlo. 0 = sin margen; máximo 30.', 'planificacion', 'migración 10-dic'),
  ('hora_corte', '{"hora": ""}'::jsonb, 'Hora de corte (Panamá, HH:MM) del día anterior: los paquetes que entran después para ese día son «tardíos» y encajarlos pide una causa. Vacía = sin corte.', 'planificacion', 'migración 10-dic')
on conflict (clave) do nothing;

create table if not exists public.planificacion_dia (
  fecha       date primary key,
  estado      text not null default 'borrador' check (estado in ('borrador', 'cerrado')),
  creada_en   timestamptz not null default now(),
  creada_por  text,
  cerrada_en  timestamptz,
  cerrada_por text,
  motivo      text,
  updated_at  timestamptz not null default now()
);
alter table public.planificacion_dia enable row level security;
insert into dgp_private.tabla_permisos (tabla, permisos) values ('planificacion_dia', array['planificar']) on conflict (tabla) do update set permisos = excluded.permisos;
drop policy if exists p_sel on public.planificacion_dia; drop policy if exists p_ins on public.planificacion_dia; drop policy if exists p_upd on public.planificacion_dia; drop policy if exists p_del on public.planificacion_dia;
create policy p_sel on public.planificacion_dia for select to authenticated using (true);
create policy p_ins on public.planificacion_dia for insert to authenticated with check (dgp_private.escribe('planificacion_dia'));
create policy p_upd on public.planificacion_dia for update to authenticated using (dgp_private.escribe('planificacion_dia')) with check (dgp_private.escribe('planificacion_dia'));
create policy p_del on public.planificacion_dia for delete to authenticated using (dgp_private.escribe('planificacion_dia'));
grant select, insert, update, delete on public.planificacion_dia to authenticated;

-- Liberar el primer viaje del día cierra el plan de ese día. Lo hace la base (trigger) para que también cuente la liberación
-- desde la app del verificador o la liberación en lote, sin depender de qué pantalla la hizo.
create or replace function dgp_private.cerrar_plan_al_liberar() returns trigger
language plpgsql security definer set search_path = public, dgp_private as $$
begin
  if new.estado = 'liberada' and coalesce(old.estado, '') <> 'liberada' and new.fecha is not null then
    insert into public.planificacion_dia (fecha, estado, creada_por, cerrada_en, cerrada_por, motivo)
    values (new.fecha, 'cerrado', 'automático', now(), 'automático', 'se liberó ' || new.codigo)
    on conflict (fecha) do update set estado = 'cerrado', cerrada_en = now(), cerrada_por = 'automático',
      motivo = 'se liberó ' || new.codigo, updated_at = now()
    where public.planificacion_dia.estado <> 'cerrado';
  end if;
  return new;
end $$;
drop trigger if exists tr_cerrar_plan_al_liberar on public.rutas;
create trigger tr_cerrar_plan_al_liberar after update of estado on public.rutas
  for each row execute function dgp_private.cerrar_plan_al_liberar();
