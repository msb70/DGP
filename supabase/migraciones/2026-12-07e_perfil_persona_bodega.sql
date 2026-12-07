-- 7-dic-2026 (Miguel): el usuario «Jose Luis Gonzalez» (rol bodega) no salía como armador en el manifiesto: la lista de
-- armadores sale de personas (rol bodega / encargado_bodega) y el usuario no tenía persona vinculada.
-- Desde ahora un usuario de bodega tiene su persona de operación: se crea y vincula sola, y su nombre, teléfono, rol y estado
-- se mantienen iguales a los del usuario. Los conductores siguen vinculándose a mano a su persona (ya existe en la flota).
create or replace function dgp_private.perfil_persona() returns trigger language plpgsql security definer set search_path to 'public', 'pg_temp' as $$
declare roles_op text[] := array['bodega','encargado_bodega'];
begin
  if new.rol = any(roles_op) then
    if new.persona_id is null then
      select id into new.persona_id from personas where lower(btrim(nombre)) = lower(btrim(new.nombre)) and rol = any(roles_op)
        and not exists (select 1 from perfiles f where f.persona_id = personas.id and f.id <> new.id) limit 1;
      if new.persona_id is null then
        insert into personas (nombre, rol, telefono, activo) values (coalesce(nullif(btrim(new.nombre), ''), new.email), new.rol, new.telefono, new.activo)
        returning id into new.persona_id;
      end if;
    end if;
    update personas set nombre = coalesce(nullif(btrim(new.nombre), ''), nombre), rol = new.rol, telefono = coalesce(new.telefono, telefono), activo = new.activo
     where id = new.persona_id;
  elsif tg_op = 'UPDATE' and old.rol = any(roles_op) and old.persona_id is not null then
    update personas set activo = false where id = old.persona_id;   -- dejó de ser de bodega: ya no sale como armador
  end if;
  return new;
end $$;
drop trigger if exists tr_perfil_persona on public.perfiles;
create trigger tr_perfil_persona before insert or update of rol, nombre, telefono, activo, persona_id on public.perfiles
  for each row execute function dgp_private.perfil_persona();
-- usuarios de bodega que ya existen
update public.perfiles set rol = rol where rol in ('bodega','encargado_bodega');
