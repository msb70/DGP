// Capacidad por MONTO de las órdenes (3-dic-2026). Corre el motor real de planificación (public/js/app.js) con la flota
// de DGP y verifica que cada vehículo se llena hasta su máximo en B/. y no por cajas, peso o volumen.
// Uso: node tests/qa/capacidad-monto.mjs   (sin base de datos ni navegador)
import fs from 'node:fs';
import vm from 'node:vm';
const app = fs.readFileSync('public/js/app.js', 'utf8');
const flota = fs.readFileSync('public/js/flota.js', 'utf8');
const sql = fs.readFileSync('supabase/migraciones/2026-12-03_capacidad_por_monto.sql', 'utf8');
const results = [];
async function test(name, fn) { try { await fn(); results.push({ name, ok: true }); } catch (e) { results.push({ name, ok: false, error: e.message }); } }
const assert = (c, m) => { if (!c) throw Error(m); };

// ---- piezas reales del código ----
const linea = (src, re) => { const l = src.split('\n').find(x => re.test(x)); if (!l) throw Error('no encontrado ' + re); return l; };
const consts = ['fmt', 'f1', 'cli', 'veh', 'zona', 'zonaPed', 'dst', 'DIAS', 'diasTxt', 'diaIso', 'planFecha', 'fechaEntregaPed', 'ocupaVehiculo', 'fechaLarga', 'fmtFecha', 'rutasDiaSel', 'rutasDiaGuardar', 'saleDiaPorRegla', 'saleDia', 'minimoDe', 'maximoDe', 'cts', 'neto', 'monto', 'tipoVeh', 'QN', 'ordenPedidos', 'CERRADAS', 'esViajeManualCausa', 'esViajeManual', 'viajeFijado', 'pedFijado', 'aptoVeh'];   // +F1 (10-dic-2026)
const piezas = consts.map(n => linea(app, new RegExp(`^const ${n} = `)));
piezas.push(linea(app, /^function cabe\(/), linea(app, /^function totalesDe\(/), linea(app, /^function sugerenciaAnexo\(/));
piezas.push(app.slice(app.indexOf('const prefijoViaje ='), app.indexOf('const claroHex =')));   // código del viaje (7R-01)
piezas.push(app.slice(app.indexOf('function repartirMinimos('), app.indexOf('async function planificar(')));
piezas.push(app.slice(app.indexOf('async function planificar('), app.indexOf('function sugerenciaAnexo(')));
piezas.push(linea(flota, /^function capDe\(/), linea(flota, /^function fraccion\(/));

function motor({ vehiculos, pedidos, reglas = {}, compras = [], proveedores = [] }) {
  const db = { rutas: [], pedidos: [], audit: [], alertas: [], serv: {} };
  const S = { zonas: [{ codigo: 'R1', nombre: 'Ruta 1 · Centro', color: '#2563EB', dias: [] }, { codigo: 'R2', nombre: 'Ruta 2 · Este', color: '#0D9488', dias: [] }],
    clientes: [{ id: 'c1', zona_codigo: 'R1', lat: 9.0, lng: -79.5 }, { id: 'c2', zona_codigo: 'R2', lat: 9.05, lng: -79.45 }],
    vehiculos, pedidos, rutas: [], paradas: [], reglas, compras, proveedores, bodega: { codigo: 'VA', lat: 8.956, lng: -79.672 }, planFecha: '2026-12-04' };
  const ctx = vm.createContext({
    S, R: k => S.reglas[k] || {}, hoy: () => '2026-12-03', exige: () => true, usarEnPlan: v => v && v.activo !== false, toast: () => { }, render: () => { }, loadAll: async () => { }, simAbrir: () => { },
    $: () => ({ innerHTML: '' }), esc: x => String(x), ACTOR: 'QA', secuenciar: async r => { r._stops = []; db.serv[r.id] = r._serv || []; },
    DB: { uuid: (() => { let i = 0; return () => 'u' + (++i); })(), remove: async () => { }, insert: async (t, rows) => { if (t === 'rutas') db.rutas.push(...rows); },
      update: async (t, m, u) => { if (t === 'pedidos') db.pedidos.push(Object.assign({ id: m.id }, u)); }, audit: async (...a) => db.audit.push(a), alerta: async (...a) => db.alertas.push(a) },
    Intl, Date, Math, console
  });
  vm.runInContext(piezas.join('\n') + '\nthis.planificar = planificar; this.cabe = cabe; this.pulirViajes = pulirViajes; this.fueraDeZona = fueraDeZona; this.totalesDe = totalesDe; this.maximoDe = maximoDe; this.minimoDe = minimoDe; this.fraccion = fraccion; this.capDe = capDe;', ctx);
  return { ctx, db, S };
}
// Flota real de DGP con los valores de la migración (cajas/kg/m³ del listado: ya no limitan)
const flotaDGP = () => [
  { id: 'v1', placa: 'DE2623', tipo: 'camion', cap_valor: 8000, min_valor: 5000, cap_cajas: 620, cap_peso_kg: 3000, cap_volumen_m3: 9 },
  { id: 'v2', placa: 'CY1330', tipo: 'panel_baja', cap_valor: 3500, min_valor: 2500, cap_cajas: 86, cap_peso_kg: 1000, cap_volumen_m3: 4 },
  { id: 'v3', placa: 'ED1349', tipo: 'panel_baja', cap_valor: 3500, min_valor: 2500, cap_cajas: 86, cap_peso_kg: 1000, cap_volumen_m3: 4 },
  { id: 'v4', placa: 'DE9093', tipo: 'panel_alta', cap_valor: 3500, min_valor: 2500, cap_cajas: 120, cap_peso_kg: 2000, cap_volumen_m3: 5 }
];
let nso = 0;
const ped = (valor, zona = 'R1', extra = {}) => ({ id: 'p' + (++nso), numero_so: 'SO-' + String(nso).padStart(3, '0'), numero_factura: 'F' + nso, cliente_id: zona === 'R1' ? 'c1' : 'c2', zona_codigo: zona, estado: 'elegible', prioridad: 3, valor, cajas: 5, peso_kg: 50, volumen_m3: 0.2, ...extra });
const cargaPorVeh = (db, S) => Object.fromEntries(db.rutas.map(r => [S.vehiculos.find(v => v.id === r.vehiculo_id).placa, +(+r.valor).toFixed(2)]));

await test('maximoDe/minimoDe: valores del vehículo, regla general y respaldo fijo', () => {
  const { ctx } = motor({ vehiculos: [], pedidos: [], reglas: { maximo_ruta: { panel: 3600, camion: 8100 }, minimo_ruta: { panel: 2500, camion: 5000 } } });
  assert(ctx.maximoDe({ tipo: 'camion', cap_valor: 8000 }) === 8000, 'camión con valor propio');
  assert(ctx.maximoDe({ tipo: 'panel_alta', cap_valor: null }) === 3600 && ctx.maximoDe({ tipo: 'camion' }) === 8100, 'no usa la regla maximo_ruta');
  assert(ctx.maximoDe({ tipo: 'otro' }) === 0, 'un vehículo «otro» sin valor no debe cargar');
  const sinRegla = motor({ vehiculos: [], pedidos: [] }).ctx;
  assert(sinRegla.maximoDe({ tipo: 'camion' }) === 8000 && sinRegla.maximoDe({ tipo: 'panel_baja' }) === 3500, 'respaldo fijo 8.000/3.500 incorrecto');
});
await test('cabe(): límite exacto en céntimos y exceso por un céntimo', () => {
  const { ctx } = motor({ vehiculos: [], pedidos: [] }); const v = { tipo: 'panel_baja', cap_valor: 3500 };
  assert(ctx.cabe({ valor: 3499.9 }, v, { valor: 0.1 }).valor === true, '0,1 + 3.499,9 = 3.500 rechazado (coma flotante)');
  assert(ctx.cabe({ valor: 3499.99 }, v, { valor: 0.02 }).valor === false, 'exceso de 1 céntimo aceptado');
  assert(ctx.cabe({ valor: 0 }, v, { valor: 1, cajas: 9999, peso_kg: 99999, volumen_m3: 999 }).valor === true, 'cajas/peso/volumen todavía limitan');
  assert(Object.keys(ctx.cabe({ valor: 0 }, v, { valor: 1 })).join() === 'valor,capota', 'cabe() debe medir solo monto (y la capota baja desde el 11-dic)');
});
await test('Simulación: fracción de llenado = monto / máximo', () => {
  const { ctx } = motor({ vehiculos: [], pedidos: [] });
  const f = ctx.fraccion({ valor: 6000, cajas: 1000 }, ctx.capDe({ tipo: 'camion', cap_valor: 8000 }));
  assert(Math.abs(f - 0.75) < 1e-9, 'llenado ' + f);
});
await test('Motor: llena primero el camión grande hasta B/. 8.000 y reparte el resto en paneles ≤ 3.500', async () => {
  // Ruta 1 con B/. 14.000 en 14 órdenes de 1.000 (y muchas cajas: antes el límite habría sido físico)
  const pedidos = Array.from({ length: 14 }, () => ped(1000, 'R1', { cajas: 40, peso_kg: 300 }));
  const { ctx, db, S } = motor({ vehiculos: flotaDGP(), pedidos }); await ctx.planificar();
  const c = cargaPorVeh(db, S);
  assert(c.DE2623 >= 5000, 'el camión grande no se usó: ' + JSON.stringify(c));
  for (const [pl, v] of Object.entries(c)) assert(v >= (pl === 'DE2623' ? 5000 : 2500), `${pl} quedó bajo su mínimo: ${v} (${JSON.stringify(c)})`);
  for (const [pl, v] of Object.entries(c)) assert(v <= (pl === 'DE2623' ? 8000 : 3500), `${pl} excede su máximo: ${v}`);
  assert(Object.values(c).reduce((s, x) => s + x, 0) === 14000, 'no se planificó todo: ' + JSON.stringify(c));
  assert(!pedidos.some(p => p.estado !== 'planificado'), 'quedaron órdenes fuera');
});
await test('Motor: una ruta que cabe en un viaje va en el vehículo más pequeño que la lleva', async () => {
  const pedidos = [ped(1500), ped(1500)];     // 3.000 → cabe en un panel (3.500); no debe usar el camión
  const { ctx, db, S } = motor({ vehiculos: flotaDGP(), pedidos }); await ctx.planificar();
  const c = cargaPorVeh(db, S); assert(Object.keys(c).length === 1 && !c.DE2623 && Object.values(c)[0] === 3000, 'asignación: ' + JSON.stringify(c));
});
await test('Motor: B/. 6.000 van en el camión (ningún panel llega) y cumplen su mínimo de 5.000', async () => {
  const pedidos = [ped(2000), ped(2000), ped(2000)];
  const { ctx, db, S } = motor({ vehiculos: flotaDGP(), pedidos }); await ctx.planificar();
  const c = cargaPorVeh(db, S); assert(c.DE2623 === 6000 && Object.keys(c).length === 1, 'asignación: ' + JSON.stringify(c));
  assert(!db.rutas[0].bajo_minimo, 'marcada bajo el mínimo con 6.000 ≥ 5.000');
});
await test('Motor: orden mayor que el máximo del camión (B/. 9.000) queda fuera con el motivo en monto', async () => {
  const grande = ped(9000), chica = ped(500);
  const { ctx } = motor({ vehiculos: flotaDGP(), pedidos: [grande, chica] }); await ctx.planificar();
  assert(grande.estado === 'diferido' && /^No cabe en ningún vehículo/.test(grande.causa) && /B\/\. 9[.,]000[.,]00/.test(grande.causa) && /8[.,]000[.,]00 \(DE2623\)/.test(grande.causa), 'causa: ' + grande.causa);
  assert(chica.estado === 'planificado', 'la orden chica no se planificó');
});
await test('Motor: sin vehículos suficientes, lo que sobra queda «Sin vehículo libre» con montos', async () => {
  const pedidos = Array.from({ length: 10 }, () => ped(2000));   // 20.000 > 8.000 + 3×3.500 = 18.500
  const { ctx, db, S } = motor({ vehiculos: flotaDGP(), pedidos }); await ctx.planificar();
  const fuera = pedidos.filter(p => p.estado === 'diferido');
  assert(fuera.length && fuera.every(p => /^Sin vehículo libre/.test(p.causa) && /B\/\./.test(p.causa)), 'causas: ' + fuera.map(p => p.causa).join(' | '));
  for (const [pl, v] of Object.entries(cargaPorVeh(db, S))) assert(v <= (pl === 'DE2623' ? 8000 : 3500), `${pl} excede: ${v}`);
});
await test('Motor: un panel con B/. 2.000 queda bajo su mínimo de 2.500 (avisa, no bloquea)', async () => {
  const { ctx, db } = motor({ vehiculos: flotaDGP(), pedidos: [ped(2000)] }); await ctx.planificar();
  assert(db.rutas.length === 1 && db.rutas[0].bajo_minimo === true && db.rutas[0].minimo === 2500, 'ruta: ' + JSON.stringify(db.rutas[0]));
  assert(db.alertas.some(a => a[0] === 'minimo_ruta'), 'sin alerta de mínimo');
});
await test('Reparto: B/. 8.914 → ningún viaje bajo su mínimo (antes 7.794 + 1.121)', async () => {
  // caso de la demo: 13 órdenes; llenar el camión primero dejaba un panel con 1.121
  const vals = [583.88, 54.56, 1118.92, 822.36, 442.2, 329.56, 755.04, 365.64, 1418.0, 960.0, 700.0, 860.0, 504.24];
  const pedidos = vals.map(x => ped(x));
  const { ctx, db, S } = motor({ vehiculos: flotaDGP(), pedidos }); await ctx.planificar();
  const c = cargaPorVeh(db, S), total = +vals.reduce((s, x) => s + x, 0).toFixed(2);
  assert(Object.keys(c).length === 2, 'debe usar 2 viajes: ' + JSON.stringify(c));
  assert(+Object.values(c).reduce((s, x) => s + x, 0).toFixed(2) === total, 'se perdieron órdenes');
  for (const [pl, v] of Object.entries(c)) { const [mn, mx] = pl === 'DE2623' ? [5000, 8000] : [2500, 3500]; assert(v >= mn && v <= mx, `${pl}: ${v} fuera de ${mn}–${mx} (${JSON.stringify(c)})`); }
  assert(db.rutas.every(r => !r.bajo_minimo), 'quedó una ruta marcada bajo el mínimo');
});
await test('Reparto: si no alcanza para todos los mínimos, no deja a nadie bajo el suyo por ceder', () => {
  const { ctx } = motor({ vehiculos: [], pedidos: [] });
  const camion = { tipo: 'camion', cap_valor: 8000, min_valor: 5000 }, panel = { tipo: 'panel_baja', cap_valor: 3500, min_valor: 2500 };
  const mk = (v, vals) => ({ v, peds: vals.map(x => ped(x)), t: null });
  const a = mk(camion, [3000, 2500]), b = mk(panel, [500]);           // 5.500 + 500: el camión solo puede ceder 500
  for (const x of [a, b]) x.t = ctx.totalesDe(x.peds);
  ctx.repartirMinimos([a, b]);
  assert(a.t.valor_neto >= 5000, 'el camión cedió por debajo de su mínimo: ' + a.t.valor_neto);
  assert(a.t.valor_neto + b.t.valor_neto === 6000, 'se perdió monto');
});
await test('ITBMS: la capacidad se mide CON ITBMS (total); valor_neto es solo informativo', async () => {
  const { ctx } = motor({ vehiculos: [], pedidos: [] }); const v = { tipo: 'panel_baja', cap_valor: 3500 };
  assert(ctx.cabe({ valor: 3400, valor_neto: 3177.57 }, v, { valor: 107, valor_neto: 100 }).valor === false, '3.400 + 107 con ITBMS = 3.507 debe superar 3.500');
  assert(ctx.cabe({ valor: 3393 }, v, { valor: 107, valor_neto: 100 }).valor === true, '3.393 + 107 = 3.500 exacto rechazado');
  // 8 órdenes de 1.070 con ITBMS (1.000 netas) = 8.560: ya no caben enteras en el camión (máx 8.000 con ITBMS)
  const pedidos = Array.from({ length: 8 }, () => ped(1070, 'R1', { valor_neto: 1000 }));
  const m = motor({ vehiculos: flotaDGP(), pedidos }); await m.ctx.planificar();
  const c = cargaPorVeh(m.db, m.S);
  assert(Object.keys(c).length === 2 && Object.values(c).every(x => x <= 8000), 'debe repartir en 2 viajes por el total con ITBMS: ' + JSON.stringify(c));
  assert(m.db.rutas.every(r => r.valor_neto < r.valor), 'la ruta debe guardar también el monto sin ITBMS (informativo)');
});
await test('Compras: la orden pendiente de la ruta entra como recogida en el primer viaje; sin ubicación del proveedor, aviso', async () => {
  const hoyF = '2026-12-04';
  const proveedores = [{ id: 'pv1', nombre: 'Importadora Fiambreras', lat: 9.02, lng: -79.49, direccion: 'Río Abajo' }, { id: 'pv2', nombre: 'Sin Ubicación S.A.', lat: null, lng: null }];
  const compras = [{ id: 'c1', numero: 'OC-1', proveedor_id: 'pv1', proveedor: 'Importadora Fiambreras', zona_codigo: 'R1', fecha_entrega: hoyF, estado: 'pendiente', lineas: [{ sku: 'F', articulo: 'Fiambrera', cantidad: 20 }] },
    { id: 'c2', numero: 'OC-2', proveedor_id: 'pv1', zona_codigo: 'R1', fecha_entrega: '2026-12-20', estado: 'pendiente', lineas: [] },
    { id: 'c3', numero: 'OC-3', proveedor_id: 'pv2', zona_codigo: 'R1', fecha_entrega: hoyF, estado: 'pendiente', lineas: [] },
    { id: 'c4', numero: 'OC-4', proveedor_id: 'pv1', zona_codigo: 'R2', fecha_entrega: hoyF, estado: 'pendiente', lineas: [] }];
  const pedidos = Array.from({ length: 10 }, () => ped(1000, 'R1'));   // R1 en dos viajes; R2 sin pedidos
  const { ctx, db } = motor({ vehiculos: flotaDGP(), pedidos, compras, proveedores }); await ctx.planificar();
  const viajesR1 = db.rutas.filter(r => r.zona_codigo === 'R1'); assert(viajesR1.length === 2, 'R1 debía ir en 2 viajes');
  const serv = viajesR1.map(r => (db.serv[r.id] || []).map(x => x.referencia));
  assert(JSON.stringify(serv) === '[["OC-1"],[]]', 'recogidas por viaje: ' + JSON.stringify(serv) + ' (solo OC-1, en el primer viaje; OC-2 es para el 20-dic)');
  const r1 = db.serv[viajesR1[0].id][0]; assert(r1.subtipo === 'recogida' && r1.compra_id === 'c1' && r1.lat === 9.02 && r1.detalle.esperado[0].cantidad === 20, 'parada de recogida mal armada: ' + JSON.stringify(r1));
  assert(db.alertas.some(a => a[0] === 'compras' && /sin ubicación/.test(a[2]) && /OC-3/.test(a[3])), 'sin aviso del proveedor sin ubicación');
  assert(db.alertas.some(a => a[0] === 'compras' && /sin viaje/.test(a[2]) && /OC-4/.test(a[3])), 'sin aviso de la orden cuya ruta no tiene viaje');
});
await test('Migración: DE2623 5.000–8.000, demás 2.500–3.500, regla maximo_ruta y una sola carga', () => {
  assert(/cap_valor = 8000, min_valor = 5000 where placa = 'DE2623'/.test(sql), 'camión');
  assert(/cap_valor = 3500, min_valor = 2500 where placa <> 'DE2623'/.test(sql), 'demás');
  assert(/'maximo_ruta', '\{"panel": 3500, "camion": 8000\}'/.test(sql), 'regla');
  assert(/alter table pedidos add column if not exists valor_neto/.test(sql) && /alter table rutas   add column if not exists valor_neto/.test(sql), 'columnas valor_neto');
  assert(/if not exists \(select 1 from auditoria where entidad = 'vehiculos' and accion = 'capacidad_por_monto'\)/.test(sql), 'sin guarda de una sola vez');
});

// 8-dic-2026 (Miguel): «que los camiones se llenen con la mejor ruta según su destino». Una zona al OESTE de la bodega (ángulos
// cerca de ±180°, donde antes empezaba y terminaba el barrido) y otra al ESTE: cada panel debe llevar un solo sector.
await test('Optimización: cada camión cubre un sector contiguo (el barrido no parte una zona que cruza los ±180°)', async () => {
  const W = [[8.96, -79.80], [8.95, -79.81], [8.965, -79.79], [8.94, -79.80], [8.97, -79.805], [8.945, -79.795]], E = [[9.0, -79.45], [9.01, -79.44], [8.99, -79.46], [9.02, -79.45], [9.0, -79.43], [8.98, -79.44]];
  const peds = [...W.map(([la, ln]) => ped(500, 'R1', { direccion_id: 'd', entrega_lat: la, entrega_lng: ln, lado: 'W' })), ...E.map(([la, ln]) => ped(500, 'R1', { direccion_id: 'd', entrega_lat: la, entrega_lng: ln, lado: 'E' }))];
  const veh2 = flotaDGP().filter(v => v.tipo !== 'camion').slice(0, 2);
  const { ctx, db, S } = motor({ vehiculos: veh2, pedidos: peds }); await ctx.planificar(true);
  const lados = db.rutas.map(r => new Set(db.pedidos.filter(u => u.ruta_id === r.id).flatMap(u => [].concat(u.id)).map(id => (peds.find(p => p.id === id) || {}).lado).filter(Boolean)));
  assert(db.rutas.length === 2, 'se esperaban 2 viajes, hubo ' + db.rutas.length);
  assert(lados.every(l => l.size === 1), 'un camión mezcla oeste y este: ' + lados.map(l => [...l].join('+')).join(' | '));
});
await test('Optimización: un paquete suelto va al camión cuyo destino está más cerca', () => {
  const { ctx } = motor({ vehiculos: [], pedidos: [] });
  const v = { tipo: 'panel_baja', cap_valor: 3500, min_valor: 0 };
  const mk = (la, ln) => ({ id: 'x' + Math.random(), valor: 100, direccion_id: 'd', entrega_lat: la, entrega_lng: ln, cliente_id: 'c1' });
  const A = { v, peds: [mk(9.0, -79.5), mk(9.0, -79.51), mk(9.2, -79.0)] }, B = { v, peds: [mk(9.2, -79.01), mk(9.21, -79.0)] };
  A.t = ctx.totalesDe(A.peds); B.t = ctx.totalesDe(B.peds);
  const n = ctx.pulirViajes([A, B]);
  assert(n === 1 && B.peds.length === 3 && A.peds.every(p => p.entrega_lng < -79.4), 'no movió el paquete lejano al camión cercano');
});

await test('Fuera de zona: detecta el destino que desvía el viaje (datos reales 8-dic) y no marca un viaje compacto', () => {
  const { ctx } = motor({ vehiculos: [], pedidos: [] }); const B = { lat: 8.956, lng: -79.672 };
  const a = ctx.fueraDeZona([{ id: 1, lat: 8.9801, lng: -79.5238 }, { id: 2, lat: 8.5029, lng: -80.3647 }], B);
  assert(a.length === 1 && a[0].paradas[0].id === 2 && a[0].km > 150, 'no marcó el destino de Penonomé en una ruta de Panamá Centro');
  const b = ctx.fueraDeZona([{ id: 1, lat: 9.0302, lng: -79.4711 }, { id: 2, lat: 9.0273, lng: -79.4529 }, { id: 3, lat: 9.0672, lng: -79.3869 }], B);
  assert(b.length === 0, 'marcó un viaje compacto');
  const c = ctx.fueraDeZona([{ id: 1, lat: 8.9517, lng: -79.5562 }, { id: 2, lat: 8.9767, lng: -79.5314 }, { id: 3, lat: 8.538, lng: -80.7821 }, { id: 4, lat: 8.0707, lng: -80.9042 }], B);
  assert(c.length === 2, 'con dos destinos lejanos en la misma dirección debe marcar los dos, marcó ' + c.length);
});

// 10-dic-2026 (F1): rehacer la propuesta conserva el viaje fijado entero y su camión no entra en el reparto.
await test('F1: rehacer la propuesta conserva el viaje fijado y no usa su camión', async () => {
  const flota = flotaDGP(); const cam = flota.find(v => v.tipo === 'camion');
  const fijo = { id: 'rf', codigo: '1R-01', fecha: '2026-12-04', estado: 'simulada', zona_codigo: 'R1', vehiculo_id: cam.id, fijado: true, origen: 'manual' };
  const suyo = ped(1000, 'R1', { ruta_id: 'rf', estado: 'planificado' });
  const otros = [ped(1500), ped(1200), ped(900)];
  const { ctx, db, S } = motor({ vehiculos: flota, pedidos: [suyo, ...otros] }); S.rutas.push(fijo);
  await ctx.planificar(true);
  assert(S.rutas.some(r => r.id === 'rf'), 'el viaje fijado se borró');
  const tiene = (u, id) => [].concat(u.id).includes(id);   // actualizarEnLote manda lotes de ids
  assert(!db.pedidos.some(u => tiene(u, suyo.id)), 'el paquete del viaje fijado se volvió a repartir');
  assert(db.rutas.length >= 1 && db.rutas.every(r => r.vehiculo_id !== cam.id), 'el motor usó el camión del viaje fijado');
  assert(otros.every(p => db.pedidos.some(u => tiene(u, p.id) && u.ruta_id && u.ruta_id !== 'rf')), 'los demás paquetes no se repartieron');
});
await test('F1: un viaje con la columna fijado=false no se conserva aunque sea manual por causa', () => {
  const { ctx } = motor({ vehiculos: [], pedidos: [] });
  const r = { id: 'm', codigo: '1R-02', estado: 'simulada', fijado: false, origen: 'manual' };
  assert(vm.runInContext('viajeFijado', ctx)(r) === false, 'el usuario soltó el viaje y sigue fijado');
  assert(vm.runInContext('viajeFijado', ctx)({ id: 'n', codigo: '1R-03', estado: 'simulada', origen: 'manual' }) === true, 'sin columna, un viaje manual debe contar como fijado');
  assert(vm.runInContext('pedFijado', ctx)({ ruta_id: null, fijado: true }) === false, 'un paquete sin viaje no cuenta como fijado');
});

// 10-dic-2026 (F4): con margen_reserva 10 % ningún viaje del motor pasa del 90 % de su máximo (salvo un paquete solo).
await test('F4: la propuesta deja libre el margen de reserva (10 %) y un paquete grande solo sigue cabiendo', async () => {
  const pedidos = [...Array(20)].map(() => ped(700)).concat([ped(3400, 'R2')]);
  const { ctx, db } = motor({ vehiculos: flotaDGP(), pedidos, reglas: { margen_reserva: { pct: 10 } } }); await ctx.planificar();
  const flota = flotaDGP(); const max = r => ctx.maximoDe(flota.find(v => v.id === r.vehiculo_id));
  assert(db.rutas.length > 0, 'no hubo viajes');
  for (const r of db.rutas) { const solo = db.pedidos.filter(u => [].concat(u.id).length && u.ruta_id === r.id).flatMap(u => [].concat(u.id)).length === 1;
    assert(solo || r.valor <= max(r) * 0.9 + 0.01, `${r.codigo} lleva B/. ${r.valor} de ${max(r)} (más del 90 %)`); }
  assert(db.rutas.some(r => r.zona_codigo === 'R2' && r.valor === 3400), 'el paquete de B/. 3.400 (97 % de un panel) quedó fuera');
});

// 11-dic-2026 (DGP): capota baja, clientes fijos del Isuzu y prioridad de instalación
const rutaDe = (db, id) => { const u = db.pedidos.filter(u => [].concat(u.id).includes(id) && 'ruta_id' in u).pop(); return u && db.rutas.find(r => r.id === u.ruta_id); };
const estadoDe = (db, id) => { const u = db.pedidos.filter(u => [].concat(u.id).includes(id) && 'estado' in u).pop(); return u && u.estado; };
await test('Capota baja: el pedido marcado solo va en un panel de capota baja', async () => {
  const cap = ped(500, 'R1', { capota_baja: true }); const pedidos = [...Array(8)].map(() => ped(800)).concat([cap]);
  const flota = flotaDGP(); const { ctx, db } = motor({ vehiculos: flota, pedidos }); await ctx.planificar();
  const r = rutaDe(db, cap.id); assert(r, 'el pedido de capota baja quedó sin viaje');
  assert(flota.find(v => v.id === r.vehiculo_id).tipo === 'panel_baja', `fue en ${flota.find(v => v.id === r.vehiculo_id).placa} (no es capota baja)`);
});
await test('Capota baja: sin panel de capota baja libre queda en excepción (no diferido)', async () => {
  const cap = ped(500, 'R1', { capota_baja: true }); const pedidos = [ped(900), cap];
  const flota = flotaDGP().filter(v => v.tipo !== 'panel_baja'); const { ctx, db } = motor({ vehiculos: flota, pedidos }); await ctx.planificar();
  assert(!rutaDe(db, cap.id), 'el pedido de capota baja se subió a un vehículo de capota alta');
  assert(estadoDe(db, cap.id) === 'en_excepcion', 'debía quedar en excepción: ' + estadoDe(db, cap.id));
});
await test('Isuzu: clientes fijos de R1+R2 en un solo viaje, sin máximo', async () => {
  const flota = flotaDGP(); Object.assign(flota[0], { clientes_fijos: ['sysco', 'femsa'], fijos_sin_maximo: true, rutas_juntas: 'R1+R2' });
  const sysco = ped(10000, 'R2', { cliente_id: 'sysco' }), femsa = ped(1000, 'R1', { cliente_id: 'femsa' });
  const pedidos = [sysco, femsa, ...[...Array(4)].map(() => ped(700))];
  const { ctx, db } = motor({ vehiculos: flota, pedidos }); await ctx.planificar();
  const r1 = rutaDe(db, sysco.id), r2 = rutaDe(db, femsa.id);
  assert(r1 && r2 && r1 === r2 && r1.vehiculo_id === 'v1', 'Sysco y FEMSA no van juntos en el Isuzu');
  assert(Math.round(r1.valor) === 11000, 'el Isuzu debía llevar B/. 11.000 (sin máximo para fijos) y lleva ' + r1.valor);
});
await test('Isuzu: con poca carga fija se completa hasta su máximo con pedidos de sus rutas', async () => {
  const flota = flotaDGP(); Object.assign(flota[0], { clientes_fijos: ['femsa'], fijos_sin_maximo: true, rutas_juntas: 'R1+R2' });
  const femsa = ped(1000, 'R1', { cliente_id: 'femsa' }); const pedidos = [femsa, ...[...Array(6)].map(() => ped(1000)), ped(1000, 'R2'), ped(1000, 'R2'), ped(1000, 'R2')];
  const { ctx, db } = motor({ vehiculos: flota, pedidos }); await ctx.planificar();
  const r = rutaDe(db, femsa.id); assert(r && r.vehiculo_id === 'v1', 'FEMSA no fue en el Isuzu');
  assert(r.valor <= 8000 + 0.01 && r.valor >= 7000, 'el Isuzu debía completarse hasta ~8.000 y lleva ' + r.valor);
});
await test('Isuzu: con máximo 15.000 el relleno se detiene en su tope de 8.000', async () => {
  const flota = flotaDGP(); Object.assign(flota[0], { cap_valor: 15000, relleno_hasta: 8000, clientes_fijos: ['femsa'], fijos_sin_maximo: true, rutas_juntas: 'R1+R2' });
  const femsa = ped(1000, 'R1', { cliente_id: 'femsa' }); const pedidos = [femsa, ...[...Array(12)].map(() => ped(1000))];
  const { ctx, db } = motor({ vehiculos: flota, pedidos }); await ctx.planificar();
  const r = rutaDe(db, femsa.id); assert(r && r.vehiculo_id === 'v1' && r.valor <= 8000.01 && r.valor >= 7000, 'el Isuzu debía completarse hasta 8.000 y lleva ' + (r && r.valor));
});
await test('Isuzu: con fijos en rutas distintas lleva el grupo de mayor carga; el otro va en otro camión', async () => {
  const flota = flotaDGP(); Object.assign(flota[0], { clientes_fijos: ['acp', 'sysco'], fijos_sin_maximo: true, rutas_juntas: null });
  const acp = ped(3000, 'R1', { cliente_id: 'acp' }), sysco = ped(9000, 'R2', { cliente_id: 'sysco' });
  const { ctx, db } = motor({ vehiculos: flota, pedidos: [acp, sysco] }); await ctx.planificar();
  assert((rutaDe(db, sysco.id) || {}).vehiculo_id === 'v1', 'Sysco (mayor carga) no fue en el Isuzu');
  const ra = rutaDe(db, acp.id); assert(ra && ra.vehiculo_id !== 'v1', 'ACP debía ir en otro camión');
});
await test('Forthing: toma primero los pedidos con instalación de la ruta donde más suman', async () => {
  const flota = flotaDGP().concat([{ id: 'v5', placa: 'DI5594', tipo: 'panel_baja', cap_valor: 2500, min_valor: 1100, prioriza_instalacion: true }]);
  const i1 = ped(600, 'R2', { instalacion: true }), i2 = ped(500, 'R2', { instalacion: true });
  const pedidos = [i1, i2, ...[...Array(6)].map(() => ped(900)), ped(800, 'R2'), ped(700, 'R2')];
  const { ctx, db } = motor({ vehiculos: flota, pedidos }); await ctx.planificar();
  assert((rutaDe(db, i1.id) || {}).vehiculo_id === 'v5' && (rutaDe(db, i2.id) || {}).vehiculo_id === 'v5', 'los pedidos con instalación no fueron en la Forthing');
  assert(rutaDe(db, i1.id).valor <= 2500 + 0.01, 'la Forthing pasó su máximo');
});

for (const r of results) console.log((r.ok ? 'PASS ' : 'FAIL ') + r.name + (r.error ? ' — ' + r.error : ''));
console.log(`${results.filter(r => r.ok).length}/${results.length} pruebas en verde`);
process.exitCode = results.some(r => !r.ok) ? 1 : 0;
