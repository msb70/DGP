-- 2026-12-06 · Teléfonos de clientes para WhatsApp.
-- Zoho trae teléfonos con el prefijo repetido («+507-+50764701214», «+507-50767845323») o con extensión
-- («322-2022 ext 26906»). La versión anterior los convertía en números internacionales falsos (50750764701214), a los que
-- el WhatsApp nunca llegaría. Ahora: se descarta la extensión, se quita el prefijo del país repetido y, si tras el prefijo
-- no quedan 7 u 8 dígitos (número panameño), el teléfono se trata como inválido (el aviso queda «sin_telefono»).
create or replace function dgp_private.tel_e164(t text, pais text default '507')
returns text language sql immutable set search_path to 'public', 'pg_temp' as $$
  with a as (select regexp_replace(split_part(lower(coalesce(t, '')), 'ext', 1), '\D', '', 'g') as d),
       b as (select d, regexp_replace(d, '^(' || pais || ')+', '') as loc from a)
  select case
    when d = '' then null
    when length(d) in (7, 8) then pais || d
    when d like pais || '%' then case when length(loc) in (7, 8) then pais || loc else null end
    when length(d) between 10 and 15 then d
    else null end
  from b $$;
