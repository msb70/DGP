-- DGP · 3-dic-2026: un viaje que no llega a su mínimo ni repartiendo las órdenes de su ruta se advierte; el planificador lo agrega
-- a otro camión o decide que salga igualmente. Aquí queda registrado quién lo aceptó y cuándo. Idempotente; solo agrega columnas.
alter table rutas add column if not exists minimo_aceptado_por text;
alter table rutas add column if not exists minimo_aceptado_at timestamptz;
comment on column rutas.minimo_aceptado_por is 'Quién decidió que el viaje salga aunque no llegue a su mínimo (vacío = sin decidir o no aplica).';
comment on column rutas.minimo_aceptado_at is 'Cuándo se aceptó que el viaje salga bajo el mínimo.';
