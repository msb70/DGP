-- DGP · 3-dic-2026: la capacidad de cada vehículo se mide en MONTO de las órdenes (B/. = USD), no en cajas, peso ni volumen.
--   Camión grande DE2623 (Isuzu NQR 8 t): mínimo 5.000 · máximo 8.000.
--   Demás vehículos de carga:            mínimo 2.500 · máximo 3.500.
-- vehiculos.cap_valor = MÁXIMO (tope con que el motor llena el vehículo). vehiculos.min_valor = MÍNIMO (venta que justifica la ruta; solo avisa).
-- Mínimo y máximo se miden SIN ITBMS: pedidos.valor_neto (total de la orden − impuesto, lo llena la sincronización con Zoho).
-- pedidos.valor sigue siendo el total con ITBMS (cobros, monto mínimo por entrega). Sin valor_neto la plataforma usa el total.
-- Cajas, kg y m³ se conservan como referencia: el motor ya no los usa para limitar.
-- Idempotente. Los valores por vehículo se cargan UNA sola vez: volver a correrla no pisa lo que se edite después en «Capacidad».

-- 1. Regla general (vehículos sin valor propio) ────────────────────────────────────────────────
insert into reglas (clave, valor, descripcion, accion)
values ('maximo_ruta', '{"panel": 3500, "camion": 8000}',
        'Monto máximo de órdenes SIN ITBMS (B/.) que lleva cada vehículo: es la capacidad con que el motor lo llena. Se usa cuando el vehículo no tiene su propio máximo (vehiculos.cap_valor). «camion» = tipo camión; «panel» = los demás.',
        'planificacion')
on conflict (clave) do nothing;
update reglas set descripcion = 'Venta mínima SIN ITBMS (B/.) que debe llevar una ruta para justificar su costo. No es un tope: el tope es el monto máximo del vehículo (regla maximo_ruta o vehiculos.cap_valor). Bajo el mínimo se avisa a los dueños de las cuentas y al gerente comercial.'
 where clave = 'minimo_ruta' and descripcion is distinct from 'Venta mínima SIN ITBMS (B/.) que debe llevar una ruta para justificar su costo. No es un tope: el tope es el monto máximo del vehículo (regla maximo_ruta o vehiculos.cap_valor). Bajo el mínimo se avisa a los dueños de las cuentas y al gerente comercial.';

-- 1b. Monto sin ITBMS ────────────────────────────────────────────────────────────────────────────
alter table pedidos add column if not exists valor_neto numeric(12,2);
alter table rutas   add column if not exists valor_neto numeric(12,2);
comment on column pedidos.valor_neto is 'Monto de la orden SIN ITBMS (total − impuesto de Zoho). Mide la capacidad del camión. Vacío = se usa valor (total).';
comment on column rutas.valor_neto is 'Suma sin ITBMS de las órdenes de la ruta: se compara con el mínimo y el máximo del vehículo.';

-- 2. Coherencia de los montos ───────────────────────────────────────────────────────────────────
alter table vehiculos drop constraint if exists ck_vehiculos_cap_valor;
alter table vehiculos add constraint ck_vehiculos_cap_valor check (cap_valor is null or cap_valor > 0);
alter table vehiculos drop constraint if exists ck_vehiculos_min_max;
alter table vehiculos add constraint ck_vehiculos_min_max check (min_valor is null or cap_valor is null or min_valor <= cap_valor);
comment on column vehiculos.cap_valor is 'Capacidad: monto máximo de órdenes SIN ITBMS (B/.) que lleva el vehículo. Vacío = regla maximo_ruta.';
comment on column vehiculos.min_valor is 'Venta mínima SIN ITBMS (B/.) de la ruta del vehículo (aviso, no tope). Vacío = regla minimo_ruta.';

-- 3. Valores de DGP por vehículo (una sola vez) ─────────────────────────────────────────────────
do $$ begin
  if not exists (select 1 from auditoria where entidad = 'vehiculos' and accion = 'capacidad_por_monto') then
    update vehiculos set cap_valor = 8000, min_valor = 5000 where placa = 'DE2623';
    update vehiculos set cap_valor = 3500, min_valor = 2500 where placa <> 'DE2623' and coalesce(tipo, '') <> 'otro';   -- «otro» (Forthing M5) no carga
    insert into auditoria (entidad, accion, detalle, actor, automatico)
    values ('vehiculos', 'capacidad_por_monto',
            'Capacidad por monto de las órdenes sin ITBMS (B/.): DE2623 mínimo 5.000 / máximo 8.000; demás vehículos de carga mínimo 2.500 / máximo 3.500. Cajas, kg y m³ quedan como referencia.',
            'Claude (migración)', true);
  end if;
end $$;
