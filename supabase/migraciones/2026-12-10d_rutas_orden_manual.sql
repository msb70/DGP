-- 10-dic-2026 (Miguel) · Módulo «Configuración de rutas»: el planificador ordena a mano las paradas de un camión (arrastrar y
-- soltar) y ese orden es el que ve el conductor. rutas.orden_manual = true hace que rehacer el viaje (anexar, mover, encajar)
-- conserve el orden puesto a mano: los paquetes nuevos se insertan donde menos km agregan, sin reordenar el resto.
-- Solo añade una columna con valor por defecto: el código anterior sigue funcionando. Idempotente.
alter table public.rutas add column if not exists orden_manual boolean not null default false;
comment on column public.rutas.orden_manual is 'El orden de las paradas lo fijó un usuario (Configuración de rutas); rehacer el viaje lo conserva.';
