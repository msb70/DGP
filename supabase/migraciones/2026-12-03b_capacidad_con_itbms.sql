-- DGP · 3-dic-2026 (tarde): mínimo y máximo de los vehículos se miden CON ITBMS (total de la orden, pedidos.valor).
-- Sustituye el criterio «sin ITBMS» de 2026-12-03_capacidad_por_monto. Los montos (5.000–8.000 camión DE2623; 2.500–3.500 demás) no cambian.
-- pedidos.valor_neto y rutas.valor_neto (sin ITBMS) se conservan como dato informativo. Solo cambia texto: idempotente.
update reglas set descripcion = 'Monto máximo de órdenes CON ITBMS (B/., total de la orden) que lleva cada vehículo: es la capacidad con que el motor lo llena. Se usa cuando el vehículo no tiene su propio máximo (vehiculos.cap_valor). «camion» = tipo camión; «panel» = los demás.'
 where clave = 'maximo_ruta';
update reglas set descripcion = 'Venta mínima CON ITBMS (B/., total de las órdenes) que debe llevar una ruta para justificar su costo. No es un tope: el tope es el monto máximo del vehículo (regla maximo_ruta o vehiculos.cap_valor). Bajo el mínimo se avisa a los dueños de las cuentas y al gerente comercial.'
 where clave = 'minimo_ruta';
comment on column vehiculos.cap_valor is 'Capacidad: monto máximo de órdenes CON ITBMS (B/.) que lleva el vehículo. Vacío = regla maximo_ruta.';
comment on column vehiculos.min_valor is 'Venta mínima CON ITBMS (B/.) de la ruta del vehículo (aviso, no tope). Vacío = regla minimo_ruta.';
comment on column pedidos.valor_neto is 'Monto de la orden SIN ITBMS (total − impuesto de Zoho). Informativo: la capacidad del camión se mide con el total (valor).';
comment on column rutas.valor_neto is 'Suma sin ITBMS de las órdenes de la ruta (informativo). La capacidad se compara con rutas.valor (con ITBMS).';
