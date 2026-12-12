-- DGP · 12-dic-2026: revisión de seguridad, hallazgo C1 (XSS almacenado en la bitácora de eventos).
-- La pantalla de Seguimiento pinta eventos.tipo con innerHTML; cualquier usuario que pueda insertar en eventos
-- (la app del conductor lo hace) podía guardar HTML en tipo y ejecutarlo en el panel de quien mira la bitácora.
-- Arreglo en dos capas:
--   1. public/js/app.js escapa e.tipo con esc() (mismo commit).
--   2. Aquí: la tabla eventos recibe el mismo trigger tr_sin_html que ya tienen las demás tablas
--      (quita < y > de las columnas de texto en origen: tipo, actor).
-- La función dgp_private.sin_html() la crea v3_produccion.sql; esta migración solo añade el trigger.
-- Idempotente.
drop trigger if exists tr_sin_html on public.eventos;
create trigger tr_sin_html before insert or update on public.eventos for each row execute function dgp_private.sin_html();

-- Limpia filas antiguas que tuvieran < o > (el 12-dic no había ninguna; el trigger las sanea al actualizarlas).
update public.eventos set tipo = tipo where tipo ~ '[<>]' or actor ~ '[<>]';
