/* DGP · Torre de Control · lógica de la aplicación */
const $ = id => document.getElementById(id);
const fmt = n => (+n || 0).toLocaleString('es-PA', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const f1 = n => (+n || 0).toLocaleString('es-PA', { minimumFractionDigits: 1, maximumFractionDigits: 1 });
const hhmm = m => { const t = ((Math.round(m) % 1440) + 1440) % 1440; return `${String(Math.floor(t / 60)).padStart(2, '0')}:${String(t % 60).padStart(2, '0')}`; }; // TIME-001: se redondea el total antes de separar (nunca minuto 60); pasada la medianoche vuelve a 00:00
const tmin = s => { if (!s) return null; const [a, b] = s.split(':').map(Number); return a * 60 + b; };
const hoy = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Panama' }).format(new Date()); // COD-06: fecha operativa en Panamá (UTC-5 todo el año), no la del dispositivo ni UTC
const fechaPA = d => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Panama' }).format(d);
const esc = s => String(s ?? '').replace(/[&<>"'`]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;', '`': '&#96;' }[c]));   // C1: también comillas simples
/* Usuario actual y permisos por rol (A2/A5). En producción: inicio de sesión con Google Workspace de DGP (I1) vía Supabase Auth. */
let ACTOR = (() => { try { return localStorage.getItem('dgp_user') || 'Lorena Ábrego'; } catch (e) { return 'Lorena Ábrego'; } })();
const ROL_N = { admin: 'Administración', planificador: 'Planificación', verificador: 'Verificador', encargado_bodega: 'Encargado de bodega', bodega: 'Bodega', gestion_documental: 'Gestión documental', ejecutivo: 'Ejecutivo de cuenta', gerente_comercial: 'Gerente comercial', facturacion: 'Facturación', cxc: 'Cuentas por cobrar', mantenimiento: 'Mantenimiento', gerente_operaciones: 'Gerente de operaciones', conductor: 'Conductor', ayudante: 'Ayudante' };
const PERM = { 'conductor.cambiar': ['admin', 'gerente_operaciones'], 'cobros.gestionar': ['admin', 'cxc', 'gerente_comercial', 'gerente_operaciones', 'facturacion'], 'cobros.liquidar': ['admin', 'cxc', 'gerente_operaciones', 'encargado_bodega'], 'recepcion.registrar': ['admin', 'encargado_bodega', 'bodega', 'verificador', 'gerente_operaciones'], reglas: ['admin', 'facturacion', 'bodega', 'encargado_bodega'], planificar: ['planificador', 'admin', 'gerente_operaciones', 'encargado_bodega'], verificar: ['verificador', 'encargado_bodega', 'admin'], gd: ['encargado_bodega', 'gestion_documental', 'admin'], promesa: ['ejecutivo', 'cxc', 'gerente_comercial', 'admin'], incentivos: ['gerente_operaciones', 'admin', 'encargado_bodega'], costos: ['admin', 'facturacion', 'bodega', 'encargado_bodega', 'gerente_operaciones', 'gerente_comercial', 'planificador'] };
const PROD = !!(window.DGP_CONFIG && window.DGP_CONFIG.produccion);
/* v3: en producción los permisos vienen del perfil (Supabase Auth + roles/permisos en la base). Claves de la v2 → permiso. */
const PERM_MAP = { 'ver.mesa': 'ver.plan', 'ver.rutascfg': 'ver.plan', 'ver.dirrevisar': 'ver.plan', reglas: 'reglas.editar', planificar: 'planificar', verificar: 'verificar', gd: 'gd', promesa: 'pedidos.promesa', incentivos: 'incentivos.gestionar', costos: 'costos.gestionar' };
const DEMO_LIBRE = ['pedidos.validar', 'manifiesto.cargar', 'catalogo.editar', 'seguimiento.incidencias', 'ia.usar', 'notificaciones.enviar', 'sistema.reset', 'ver.config'];
const rolActual = () => Auth.activo ? Auth.perfil.rol : ((S.personas.find(p => p.nombre === ACTOR) || {}).rol || 'admin');
const puede = k => { const p = PERM_MAP[k] || k; if (Auth.activo) return Auth.puede(p); if (PERM[k]) return PERM[k].includes(rolActual()); return DEMO_LIBRE.includes(p) || p.startsWith('ver.') ? true : rolActual() === 'admin'; };
function exige(k) { if (puede(k)) return true; toast(Auth.activo ? `Tu rol (${Auth.perfil.rol_nombre || ROL_N[rolActual()] || rolActual()}) no tiene permiso para esta acción.` : `Tu rol (${ROL_N[rolActual()] || rolActual()}) no puede hacer esto. Cambia de usuario abajo a la izquierda.`); return false; }
let S = { zonas: [], clientes: [], articulos: [], vehiculos: [], personas: [], reglas: {}, reglasRows: [], pedidos: [], lineas: [], rutas: [], paradas: [], manifiestos: [], mlineas: [], eventos: [], alertas: [], auditoria: [], incidencias: [], costos: [], peajes: [], posiciones: [], bodega: null, pedTab: 'todos', catTab: 'clientes', view: 'torre', difSel: new Set() };
let map, layers = { rutas: {}, clientes: null, bodega: null, veh: {} }, hidden = new Set();
const IA = { dir: {}, busy: false };
function modal(html) { $('modal-body').classList.remove('wide'); $('modal-body').innerHTML = html; $('modal').classList.add('on'); $('modal').onclick = e => { if (e.target === $('modal')) closeModal(); }; }
function closeModal() { if (typeof Camara !== 'undefined') Camara.cerrar(); $('modal').classList.remove('on'); }
const R = k => S.reglas[k] || {};
/* Escaneo (27-nov): DGP guarda el código de barras en el SKU (de proveedor o propio); el campo EAN-13 casi nunca está lleno.
   Un código leído coincide con el SKU o con el EAN-13, sin distinguir mayúsculas, espacios ni guiones, y en los numéricos
   sin ceros a la izquierda (la pistola puede leer UPC-A de 12 dígitos donde el sistema tiene el EAN-13 con un 0 delante). */
const codNorm = v => String(v ?? '').trim().toUpperCase().replace(/[\s\-_.]/g, '');
const codNum = v => /^\d+$/.test(v) ? v.replace(/^0+/, '') : null;
function codigoIgual(a, v) {
  const x = codNorm(v); if (!x || !a) return false; const xn = codNum(x);
  return [a.sku, a.codigo_barras].some(c => { const k = codNorm(c); if (!k) return false; if (k === x) return true; const kn = codNum(k); return xn != null && kn != null && kn === xn && kn.length >= 6; });
}
/* P2 (8-dic-2026): índice por id (antes find lineal sobre ~5.000 clientes en cada fila de cada tabla). Se rehace si cambia el arreglo. */
const cli = id => { const a = S.clientes, x = cli.ix; if (!x || x.arr !== a || x.len !== a.length) cli.ix = { arr: a, len: a.length, m: new Map(a.map(c => [c.id, c])) }; return cli.ix.m.get(id); };
const veh = id => S.vehiculos.find(v => v.id === id);
const zona = code => S.zonas.find(z => z.codigo === code) || { nombre: code || 'Sin ruta', color: '#64748B' }; // clientes de Zoho llegan sin zona
// Ruta del pedido: la preestablecida que viene de Zoho (campo «Rutas»); si no hay, la zona del cliente
const zonaPed = p => p.zona_codigo || (cli(p.cliente_id) || {}).zona_codigo || null;
// Punto de entrega del pedido: la dirección de envío de esa orden (un cliente puede tener varias); si no hay, la del cliente
const dst = p => { const c = cli(p.cliente_id) || {}; return p.direccion_id || p.encomienda_id || p.entrega_lat != null ? Object.assign({}, c, { lat: p.entrega_lat, lng: p.entrega_lng, direccion: p.direccion_entrega || c.direccion, geo_estado: p.entrega_geo_estado }) : c; };
// 6-dic-2026: el código del viaje lleva el número de su ruta delante (7R-01 = viaje 1 de la Ruta 7) para no confundir
// viajes de rutas distintas. Se numera por ruta y día: el siguiente libre entre los viajes de ese día (+ los de la tanda en curso).
const prefijoViaje = z => { const m = /^R(\d+)$/i.exec(String(z || '')); return m ? `${m[1]}R` : (z ? `${String(z).toUpperCase()}-R` : 'R'); };
function codigoViaje(z, F, base = [], extra = []) {
  const p = prefijoViaje(z) + '-', usados = [...base, ...extra].filter(r => r.fecha === F && String(r.codigo || '').startsWith(p)).map(r => +String(r.codigo).slice(p.length) || 0);
  return p + String(Math.max(0, ...usados) + 1).padStart(2, '0');
}
// 6-dic-2026: muchas filas en pocas llamadas: agrupa las que reciben el mismo cambio y manda lotes de ids
// (antes una llamada por pedido: 900+ al planificar, ~1 minuto).
async function actualizarEnLote(tabla, filas) {
  const grupos = new Map(), ahora = new Date().toISOString();
  for (const { id, ...patch } of filas) { if ('updated_at' in patch) patch.updated_at = ahora; const k = JSON.stringify(patch); if (!grupos.has(k)) grupos.set(k, { patch, ids: [] }); grupos.get(k).ids.push(id); }
  const tareas = []; for (const { patch, ids } of grupos.values()) for (let i = 0; i < ids.length; i += 150) tareas.push([patch, ids.slice(i, i + 150)]);
  for (let i = 0; i < tareas.length; i += 6) await Promise.all(tareas.slice(i, i + 6).map(([patch, ids]) => DB.update(tabla, { id: ids }, patch)));
}
const claroHex = c => { const n = parseInt(String(c || '#64748B').replace('#', ''), 16); return ((n >> 16) * 299 + ((n >> 8) & 255) * 587 + (n & 255) * 114) / 1000 > 150; };
const DIAS = ['', 'lunes', 'martes', 'miércoles', 'jueves', 'viernes', 'sábado', 'domingo'];
const diasTxt = d => !d || !d.length ? 'cualquier día' : d.length === 7 ? 'todos los días' : d.map(x => DIAS[x]).join(', ');
const diaIso = f => { const d = new Date(f + 'T12:00:00').getDay(); return d === 0 ? 7 : d; };
// Propuesta agrupada por ruta preestablecida (Ruta 1, Ruta 7…), en el orden de Zoho; dentro, sus viajes (vehículos)
function gruposRuta(rutas) {
  const g = new Map(); rutas.forEach(r => { const k = r.zona_codigo || ''; if (!g.has(k)) g.set(k, []); g.get(k).push(r); });
  return [...g.entries()].map(([k, rs]) => ({ z: k, zona: zona(k), rutas: rs.sort((a, b) => a.codigo.localeCompare(b.codigo)) }))
    .sort((a, b) => (+a.zona.orden || 99) - (+b.zona.orden || 99) || a.z.localeCompare(b.z));
}
function cabeceraRuta(g) {
  const peds = S.pedidos.filter(p => g.rutas.some(r => r.id === p.ruta_id)); const t = totalesDe(peds); const c = g.zona.color || '#64748B';
  return `<div class="grupo-ruta" style="grid-column:1/-1;display:flex;align-items:center;gap:10px;flex-wrap:wrap;margin:14px 0 2px;padding:8px 12px;border-left:6px solid ${c};background:${c}14;border-radius:8px">
    <span class="swatch" style="background:${c}"></span><b>${esc(g.zona.nombre || 'Sin ruta')}</b>
    <span class="mini">${g.zona.dias !== undefined ? 'sale ' + diasTxt(g.zona.dias) + ' · ' : ''}${g.rutas.length} ${g.rutas.length === 1 ? 'viaje' : 'viajes'} · ${nPF(peds)} · ${t.cajas} cajas · ${f1(t.peso_kg)} kg · B/. ${fmt(t.valor)}</span></div>`;
}
/* Día de planificación (20-nov): se elige en el calendario de Planificación; por defecto hoy (Panamá).
   La propuesta, las rutas que se muestran y la aprobación son las de ese día; las rutas preestablecidas salen según su día de la semana. */
/* 7-dic-2026: la unidad es el PAQUETE de Zoho (numero_so = «OV · CD-PQT-…»). paqDe → número de paquete; facDe → factura
   (u orden); nPF(L) → «N paquetes · M facturas». */
const paqDe = p => { const x = String((p && p.numero_so) || '').split(' · '); return x.length > 1 ? x[1] : ''; };
const facDe = p => (p && (p.numero_factura || String(p.numero_so || '').split(' · ')[0])) || '';
const nPF = L => { const n = L.length, f = new Set(L.map(facDe)).size; return `${n} ${n === 1 ? 'paquete' : 'paquetes'} · ${f} ${f === 1 ? 'factura' : 'facturas'}`; };
const planFecha = () => S.planFecha || (S.planFecha = hoy());
const rutasPlanDia = () => S.rutas.filter(r => (r.fecha || hoy()) === planFecha());
const CERRADAS = ['cerrada', 'conciliada', 'cancelada'];
// Para hoy también cuenta una ruta de un día anterior que no se ha cerrado (el camión no ha vuelto); para un día futuro, solo las de ese día.
/* Fecha desde la que se puede entregar un pedido: la que fijó DGP al sacarlo del manifiesto; la de Zoho solo si la regla lo pide. */
/* 4-dic-2026: pedidos del día F (mismo día que Planificación): los que van en un viaje de F y los que aún no tienen camión,
   cuya ruta sale F y cuya fecha de entrega programada no es posterior a F. */
const pedDelDia = (p, F) => { if (p.ruta_id) { const r = S.rutas.find(x => x.id === p.ruta_id); return !!r && r.fecha === F; }
  if (!['pendiente_validar', 'elegible', 'en_excepcion', 'diferido', 'pendiente_autorizacion'].includes(p.estado)) return false;   // 7-dic: «Cerrado en Zoho» no es del día
  const fe = fechaEntregaPed(p); if (fe && fe > F) return false;
  const z = zona(zonaPed(p)) || {}; return z.tipo === 'retiro' || saleDia(z, F); };
/* 8-dic-2026 (Miguel): al planificar vienen marcadas las rutas que tocan ese día (zonas.dias), pero el planificador puede agregar o
   quitar rutas para ese día. La selección se guarda por fecha en la base (tabla rutas_dia): todos los usuarios ven la misma.
   Sin fila para esa fecha, mandan los días de cada ruta. */
const rutasDiaSel = F => { const v = ((typeof S !== 'undefined' && S.rutasDia) || {})[F]; return Array.isArray(v) ? new Set(v) : null; };
const rutasDiaGuardar = (F, set) => { S.rutasDia = S.rutasDia || {}; if (set) S.rutasDia[F] = [...set]; else delete S.rutasDia[F]; return (set ? DB.upsert('rutas_dia', [{ fecha: F, zonas: [...set], actor: typeof ACTOR !== 'undefined' ? ACTOR : null, updated_at: new Date().toISOString() }], 'fecha') : DB.remove('rutas_dia', { fecha: F })).catch(e => toast('No se pudo guardar la selección de rutas del día: ' + (e.message || e))); };
/* 8-dic (Miguel): al marcar una ruta para un día que no es el suyo, sus paquetes que esperaban «su día» pasan a elegibles
   (se ven en «Elegibles sin camión» y entran al generar la propuesta). Los diferidos a una fecha concreta no se tocan. */
async function liberarDeRutasDia(F, set) {
  const L = S.pedidos.filter(p => !p.ruta_id && p.estado === 'diferido' && !p.fecha_programada && set.has(zonaPed(p)) && /se planifica ese día|se planifica en su próxima salida/.test(p.causa || ''));
  if (!L.length) return; L.forEach(p => { p.estado = 'elegible'; p.causa = null; });
  try { await actualizarEnLote('pedidos', L.map(p => ({ id: p.id, estado: 'elegible', causa: null }))); toast(`${L.length} paquete(s) pasan a elegibles: genera la propuesta para asignarles camión`); render(); } catch (e) { toast('No se pudieron liberar los paquetes: ' + (e.message || e)); }
}
/* Mejor viaje para una parada nueva: el que menos se desvía al insertarla (km estimados de carretera). */
function sugerirViaje(pt, rutas) {
  const B0 = { lat: +S.bodega.lat, lng: +S.bodega.lng }; let best = null; const todos = [];
  for (const r of rutas) { const st = S.paradas.filter(x => x.ruta_id === r.id && x.lat != null && x.tipo !== 'almuerzo' && !['atendida', 'parcial', 'no_entregada'].includes(x.estado)).sort((a, b) => a.secuencia - b.secuencia).map(x => ({ lat: +x.lat, lng: +x.lng }));
    const L = [B0, ...st, B0]; let m = Infinity; for (let i = 0; i < L.length - 1; i++) m = Math.min(m, kmGeo(L[i], pt) + kmGeo(pt, L[i + 1]) - kmGeo(L[i], L[i + 1]));
    const o = { r, km: Math.max(0, m * 1.35) }; todos.push(o); if (!best || o.km < best.km) best = o; }
  return { best, todos };
}
const cargarRutasDia = async () => { try { const L = await DB.all('rutas_dia', null, 'fecha', { gte: { fecha: diasAtras(7).slice(0, 10) } }); S.rutasDia = Object.fromEntries(L.map(x => [String(x.fecha).slice(0, 10), x.zonas || []])); } catch (e) { S.rutasDia = S.rutasDia || {}; } };
/* 10-dic-2026 (F5): estado del plan de cada día (borrador / cerrado), compartido por todos los usuarios. Sin la tabla, vacío. */
const cargarPlanDia = async () => { try { const L = await DB.all('planificacion_dia', null, 'fecha', { gte: { fecha: diasAtras(7).slice(0, 10) } }); S.planDia = Object.fromEntries(L.map(x => [String(x.fecha).slice(0, 10), x])); } catch (e) { S.planDia = S.planDia || {}; } };
const saleDiaPorRegla = (z, F) => !!z && z.tipo !== 'retiro' && (R('rutas_por_dia').activo === false || !z.dias || !z.dias.length || z.dias.includes(diaIso(F)));
const saleDia = (z, F) => { if (!z || z.tipo === 'retiro') return false; const sel = rutasDiaSel(F); return sel ? sel.has(z.codigo) : saleDiaPorRegla(z, F); };
const fechaEntregaPed = p => { const rg = R('respetar_fecha_entrega'); if (rg.activo === false) return null; return p.fecha_programada || (rg.usar_fecha_zoho ? p.fecha : null) || null; };
/* 9-dic-2026: viaje creado a mano = simulado cuyo pedido de origen conserva la causa «Viaje nuevo <código> con <placa>» (crearViajeManual).
   10-dic-2026 (F1): ahora lo dice la base (rutas.origen = 'manual'); la causa queda solo para filas anteriores a la migración. */
const esViajeManualCausa = r => (S.pedidos || []).some(p => p.ruta_id === r.id && String(p.causa || '').startsWith(`Viaje nuevo ${r.codigo} `));
const esViajeManual = r => r.estado === 'simulada' && (r.origen === 'manual' || (r.origen === undefined && esViajeManualCausa(r)));
/* 10-dic-2026 (F1): viaje fijado = el motor lo conserva entero al rehacer la propuesta y no usa su camión. Con la columna
   rutas.fijado manda la base (el usuario puede soltarlo); sin ella (datos anteriores en demo), los viajes manuales. */
const viajeFijado = r => r.estado === 'simulada' && (r.fijado !== undefined && r.fijado !== null ? r.fijado === true : esViajeManual(r));
/* Paquete fijado: se queda en su viaje al rehacer la propuesta. Solo cuenta si está en un viaje. */
const pedFijado = p => !!p.ruta_id && p.fijado === true;
const ocupaVehiculo = (r, F) => r.estado !== 'simulada' && ((r.fecha || F) === F || (F === hoy() && (r.fecha || F) < F && !CERRADAS.includes(r.estado)));
// 8-dic (Miguel): todas las fechas se muestran día/mes/año (dd/mm/aaaa). Los datos se guardan en ISO (aaaa-mm-dd).
// 8-dic: filtros de fecha de cada pantalla (input type=date). Arrancan en hoy; vacío = todas las fechas.
const fechaFiltro = id => { const e = document.getElementById(id); if (!e) return hoy(); if (e.dataset.ini !== '1') { e.dataset.ini = '1'; if (!e.value) e.value = hoy(); } return e.value; };
const enFecha = (r, F) => !F || r.fecha === F;
const usd = v => '$' + fmt(v);   // 8-dic: montos en dólares
const fmtFecha = f => { const m = String(f || '').match(/^(\d{4})-(\d{2})-(\d{2})/); return m ? `${m[3]}/${m[2]}/${m[1]}` : (f || ''); };
const fmtFechaHora = t => { if (!t) return '—'; const d = new Date(t); if (isNaN(d)) return String(t); const p = Object.fromEntries(new Intl.DateTimeFormat('en-GB', { timeZone: 'America/Panama', day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false }).formatToParts(d).map(x => [x.type, x.value])); return `${p.day}/${p.month}/${p.year} ${p.hour}:${p.minute}`; };
/* 13-dic-2026 (Miguel): fecha de la ruta en Pedidos → «jue 17/12/2026». */
const diaRuta = f => { const d = new Date(String(f).slice(0, 10) + 'T12:00:00'); return isNaN(d) ? fmtFecha(f) : `${d.toLocaleDateString('es-PA', { weekday: 'short' }).replace('.', '')} ${fmtFecha(f)}`; };
const fechaLarga = f => { const d = new Date(String(f).slice(0, 10) + 'T12:00:00'); return isNaN(d) ? (f || '') : `${d.toLocaleDateString('es-PA', { weekday: 'long' })} ${fmtFecha(f)}`; };
const sumarDias = (f, n) => { const d = new Date(f + 'T12:00:00'); d.setDate(d.getDate() + n); return d.toISOString().slice(0, 10); };
function renderPlanDia() {
  const box = $('plan-dia'); if (!box) return; const F = planFecha(), dia = diaIso(F);
  const fi = $('plan-fecha'); if (fi && fi.value !== F) fi.value = F;
  const porDia = R('rutas_por_dia').activo !== false;
  const zs = S.zonas.filter(z => z.activa !== false).sort((a, b) => (+a.orden || 99) - (+b.orden || 99) || a.codigo.localeCompare(b.codigo));
  const sale = z => saleDia(z, F); const selMan = rutasDiaSel(F);
  const salen = zs.filter(sale), noSalen = zs.filter(z => !sale(z) && z.tipo !== 'retiro');
  const RD = rutasPlanDia(); const pend = z => S.pedidos.filter(p => !p.ruta_id && ['elegible', 'diferido', 'pendiente_validar'].includes(p.estado) && zonaPed(p) === z.codigo);
  const tarjeta = z => { const rs = RD.filter(r => r.zona_codigo === z.codigo).sort((a, b) => a.codigo.localeCompare(b.codigo)); const ps = pend(z); const c = z.color || '#64748B';
    return `<div style="border-left:6px solid ${c};background:${c}14;border-radius:8px;padding:8px 10px;min-width:0">
      <div style="display:flex;align-items:center;gap:6px"><span class="swatch" style="background:${c}"></span><b>${esc(z.nombre.split(' ·')[0])}</b></div>
      <div class="mini">${esc(diasTxt(z.dias))}</div>
      <div style="margin-top:4px">${rs.length ? rs.map(r => `<div class="mini"><span class="code">${esc(r.codigo)}</span> · ${esc((veh(r.vehiculo_id) || {}).placa || '')} ${rpill(r.estado)}</div>`).join('') : '<div class="mini" style="color:var(--mut)">Sin viajes planificados</div>'}</div>
      ${ps.length ? `<div class="mini" style="margin-top:4px"><b>${ps.length}</b> paquete${ps.length > 1 ? 's' : ''} por planificar · B/. ${fmt(ps.reduce((s, p) => s + +p.valor, 0))}</div>` : ''}</div>`; };
  const nViajes = RD.length, nPend = salen.reduce((s, z) => s + pend(z).length, 0);
  box.innerHTML = `<div class="hd"><div><h2>${esc(fechaLarga(F).replace(/^./, c => c.toUpperCase()))}${F === hoy() ? ' <span class="pill p-ok nodot" style="text-transform:none">hoy</span>' : F < hoy() ? ' <span class="pill p-mut nodot" style="text-transform:none">pasado · solo consulta</span>' : ''}</h2>
    <div class="sub">${salen.length} ruta${salen.length === 1 ? '' : 's'} sale${salen.length === 1 ? '' : 'n'} este día · ${nViajes} viaje${nViajes === 1 ? '' : 's'} planificado${nViajes === 1 ? '' : 's'} · ${nPend} paquete${nPend === 1 ? '' : 's'} por planificar${porDia ? '' : ' · la regla «rutas por día» está desactivada: salen todas'}</div></div></div>
    ${salen.length ? `<div style="display:grid;grid-template-columns:repeat(auto-fill,minmax(210px,1fr));gap:8px">${salen.map(tarjeta).join('')}</div>` : '<div class="empty">Ninguna ruta preestablecida sale este día.</div>'}
    <div class="mini" style="margin-top:10px"><b>Rutas de este día</b> ${selMan ? '(elegidas a mano)' : '(las que tocan por su día; marca o desmarca para cambiar)'}:
      <div class="row" style="gap:6px 14px;flex-wrap:wrap;margin-top:4px">${zs.filter(z => z.tipo !== 'retiro').map(z => `<label style="white-space:nowrap" title="${esc(diasTxt(z.dias))}"><input type="checkbox" data-plzona="${esc(z.codigo)}" ${sale(z) ? 'checked' : ''} ${F < hoy() ? 'disabled' : ''}> <span class="swatch" style="background:${z.color || '#64748B'}"></span>${esc(z.nombre.split(' ·')[0])}${saleDiaPorRegla(z, F) ? '' : ' <span class="mini">(no es su día)</span>'}</label>`).join('')}
      ${selMan ? `<a href="#" id="plzona-reset">Volver a las rutas de su día</a>` : ''}</div></div>`;
  box.querySelectorAll('[data-plzona]').forEach(x => x.onchange = () => { const set = new Set([...box.querySelectorAll('[data-plzona]')].filter(c => c.checked).map(c => c.dataset.plzona)); const porRegla = zs.filter(z => saleDiaPorRegla(z, F)).map(z => z.codigo); const igual = set.size === porRegla.length && porRegla.every(c => set.has(c)); rutasDiaGuardar(F, igual ? null : set); if (typeof PEDF !== 'undefined' && PEDF.sel) { set.forEach(z => PEDF.sel.add(z)); pedFGuardar(); }   /* la ruta agregada también se ve en el filtro «Rutas» de Pedidos */ liberarDeRutasDia(F, set); DB.audit('planificacion', 'rutas_del_dia', `${fmtFecha(F)}: ${[...set].join(', ') || 'ninguna'}${igual ? ' (las de su día)' : ' (elegidas a mano)'}`, ACTOR, false); render(); });
  const rs0 = $('plzona-reset'); if (rs0) rs0.onclick = e => { e.preventDefault(); rutasDiaGuardar(F, null); render(); };
}
const viajeDe = (g, r) => { const v = veh(r.vehiculo_id) || {}; const d = `${v.placa || ''}${v.nombre ? ' · ' + v.nombre : ''}`; return g.rutas.length > 1 ? `Camión ${g.rutas.indexOf(r) + 1} de ${g.rutas.length} · ${d}` : `Camión único · ${d}`; };
/* 14-dic-2026 (Miguel): «debe dar un mensaje tanto si al grabar fue correcta como si falló, y por qué falló».
   toast(t, tipo): 'error' | 'ok' | (vacío = se deduce del texto). Los errores salen en rojo, 8 s, y se cierran al tocarlos. */
const TOAST_ERR = /^(⚠|no se|no tienes|no pud|no hay|no es posible|no puede|no está|no existe|error|fall[óo]|falta|tu sesión|sin permiso|solo quien|imposible)/i;
const toast = (t, tipo) => { const e = $('toast'); const txt = String(t == null ? '' : t); const err = tipo === 'error' || (tipo !== 'ok' && TOAST_ERR.test(txt.trim()));
  e.textContent = (err && !/^⚠/.test(txt) ? '⚠ ' : '') + txt; e.classList.toggle('err', err); e.classList.add('on'); e.onclick = () => e.classList.remove('on');
  clearTimeout(e._t); e._t = setTimeout(() => e.classList.remove('on'), err ? 8000 : 3000); };
// Mensajes dentro de ventanas (elementos «…-msg»): antes eran una línea gris que pasaba desapercibida. Ahora, al escribirse,
// se pintan como aviso rojo (error) o verde (éxito) y se muestran en pantalla.
(function () {
  const OK = /^(✓|✅|listo|guardad|conectad|correcto|enviad|cread)/i;
  const marcar = el => { const t = (el.textContent || '').trim(); el.classList.remove('msg-err', 'msg-ok'); if (!t) return; el.classList.add(OK.test(t) ? 'msg-ok' : 'msg-err'); try { el.scrollIntoView({ block: 'nearest', behavior: 'smooth' }); } catch (x) { } };
  const obs = new MutationObserver(ms => { const vistos = new Set(); ms.forEach(m => { let el = m.target.nodeType === 3 ? m.target.parentElement : m.target; while (el && !(el.id && /-msg$/.test(el.id))) el = el.parentElement; if (el && !vistos.has(el)) { vistos.add(el); marcar(el); } }); });
  const iniciar = () => obs.observe(document.body, { subtree: true, childList: true, characterData: true });
  if (document.body) iniciar(); else document.addEventListener('DOMContentLoaded', iniciar);
})();
// Errores al pulsar un botón que no son de una petición (excepciones síncronas): antes no se veía nada.
window.addEventListener('error', ev => {
  const f = String(ev.filename || ''); if (!/\/js\//.test(f) || !ev.message || /ResizeObserver/i.test(ev.message)) return;
  console.error('[DGP]', ev.error || ev.message);
  const ahora = Date.now(); if (window.__ultErr && ahora - window.__ultErr < 3000) return; window.__ultErr = ahora;
  toast('No se pudo completar la acción: ' + String(ev.message).replace(/^Uncaught\s+/, ''), 'error');
});

// ===================== CARGA =====================
/* Producción: la operación se carga por ventana (rutas y pedidos abiertos o de los últimos días) y los historiales
   por los últimos N registros, para que la torre no se vuelva más lenta cada día. En demo se carga todo como en la v2. */
const diasAtras = n => fechaPA(new Date(Date.now() - n * 864e5));
async function porIds(table, col, ids, order, cols) { if (!ids.length) return []; const out = []; for (let i = 0; i < ids.length; i += 120) out.push(...await DB.all(table, { [col]: ids.slice(i, i + 120) }, order, cols ? { cols } : {})); if (order) out.sort((a, b) => (a[order] > b[order] ? 1 : a[order] < b[order] ? -1 : 0)); return out; }
const ABIERTOS = '(pendiente_validar,elegible,en_excepcion,planificado,pendiente_autorizacion,diferido,no_entregado)';   // 13-dic: los no entregados siguen cargados para reprogramarlos
async function cargarOperacion(sinLineas) {   // sinLineas: el sondeo en vivo no las usa (5.000+ filas cada 10 s)
  if (!PROD || DB.getMode() !== 'supabase') {
    const [pedidos, lineas, rutas, paradas, manifiestos, mlineas, costos, peajes, paquetes, abast] = await Promise.all([DB.all('pedidos', null, 'numero_so'), DB.all('pedido_lineas'), DB.all('rutas', null, 'codigo'), DB.all('paradas', null, 'secuencia'), DB.all('manifiestos'), DB.all('manifiesto_lineas'), DB.all('costos_ruta'), DB.all('peajes'), DB.all('paquetes', null, 'numero'), DB.all('abastecimientos')]);
    return { pedidos, lineas, rutas, paradas, manifiestos, mlineas, costos, peajes, paquetes, abast };
  }
  const d = diasAtras(+(R('ventana_operacion').dias || 3));
  const [rutas, pedidos] = await Promise.all([DB.all('rutas', null, 'codigo', { or: `fecha.gte.${d},estado.not.in.(cerrada,conciliada)` }), DB.all('pedidos', null, 'numero_so', { or: `fecha.gte.${d},estado.in.${ABIERTOS}` })]);
  // 14-dic-2026: un paquete abierto puede estar en un viaje viejo y cerrado (p. ej. «sin gestionar»: CD-PQT-55971 en 2R-01 del 10-dic).
  // Ese viaje no entra en la ventana de arriba y Pedidos no mostraba ni el camión ni la fecha. Se cargan aparte, solo como referencia
  // (S.rutasRef), para no meterlos en Planificación, Seguimiento ni Gestión documental.
  const enVentana = new Set(rutas.map(r => r.id)); const faltan = [...new Set(pedidos.map(p => p.ruta_id).filter(x => x && !enVentana.has(x)))];
  const rutasRef = faltan.length ? await porIds('rutas', 'id', faltan, 'codigo') : [];
  const rid = rutas.map(r => r.id), pid = pedidos.map(p => p.id);
  const [paradas, manifiestos, costos, peajes, paquetes, abast, lineas] = await Promise.all([porIds('paradas', 'ruta_id', rid, 'secuencia', DB.PARADAS_LIGERO), porIds('manifiestos', 'ruta_id', rid), porIds('costos_ruta', 'ruta_id', rid), porIds('peajes', 'ruta_id', rid), porIds('paquetes', 'ruta_id', rid, 'numero'), porIds('abastecimientos', 'ruta_id', rid), sinLineas ? Promise.resolve([]) : porIds('pedido_lineas', 'pedido_id', pid)]);
  const mlineas = await porIds('manifiesto_lineas', 'manifiesto_id', manifiestos.map(m => m.id));
  return { pedidos, lineas, rutas, rutasRef, paradas, manifiestos, mlineas, costos, peajes, paquetes, abast };
}
const hist = (t, o, n, gte) => PROD && DB.getMode() === 'supabase' ? DB.recent(t, o, n, gte) : DB.all(t, null, o);
async function loadAll() {
  // P5 (8-dic-2026): estas 10 lecturas iban una tras otra (≈10 viajes a la base antes de empezar las demás); ahora en paralelo.
  const sb = DB.getMode() === 'supabase', vacio = () => [];
  const [reglas, integ, causas, compras, proveedores, causasCobro, causasEntrega, tiposIncidente, motivosCambioConductor, motivosIntervencion] = await Promise.all([DB.all('reglas'),
    sb ? DB.all('integraciones').catch(vacio) : [], DB.all('causas_resolucion', null, 'orden').catch(vacio), DB.all('compras').catch(vacio), DB.all('proveedores').catch(vacio),
    DB.all('causas_no_cobro', null, 'orden').catch(vacio), DB.all('causas_entrega', null, 'orden').catch(vacio), DB.all('tipos_incidente', null, 'orden').catch(vacio), DB.all('motivos_cambio_conductor', null, 'orden').catch(vacio), DB.all('motivos_intervencion', null, 'orden').catch(vacio)]);
  S.reglasRows = reglas; S.reglas = {}; reglas.forEach(r => S.reglas[r.clave] = r.valor);
  Object.assign(S, { integraciones: integ, causas, compras, proveedores, causasCobro, causasEntrega, tiposIncidente, motivosCambioConductor, motivosIntervencion });
  await Promise.all([cargarRutasDia(), cargarPlanDia()]);
  const d = diasAtras(3);
  const [bod, zonas, clientes, articulos, vehiculos, personas, op, eventos, alertas, auditoria, posiciones, actas, incentivos, notificaciones] = await Promise.all([
    DB.all('bodegas'), DB.all('zonas'), DB.all('clientes', null, 'codigo'), DB.all('articulos', null, 'sku'), DB.all('vehiculos', null, 'placa'), DB.all('personas', null, 'nombre'), cargarOperacion(),
    hist('eventos', 'created_at', 1500, { created_at: d }), hist('alertas', 'created_at', 400), puede('ver.reglas') || puede('ver.usuarios') || puede('ver.incent') || !Auth.activo ? hist('auditoria', 'created_at', 600) : Promise.resolve([]),
    hist('posiciones', 'ts', 4000, { ts: diasAtras(1) }), hist('actas_gd', 'created_at', 200), PROD && DB.getMode() === 'supabase' ? DB.all('incentivos', null, 'fecha', { gte: { fecha: diasAtras(120) } }) : DB.all('incentivos', null, 'fecha'), hist('notificaciones', 'created_at', 600)]);
  const { pedidos, lineas, rutas, paradas, manifiestos, mlineas, costos, peajes, paquetes, abast } = op;
  S.bodegas = bod; S.bodega = bod.find(b => b.codigo === 'VA') || bod[0]; S.paquetes = paquetes; S.actas = actas.reverse(); S.incentivos = incentivos; S.notificaciones = notificaciones.reverse(); S.abast = abast; S.zonas = zonas; S.clientes = clientes; S.articulos = articulos; S.vehiculos = vehiculos; S.personas = personas;
  S.pedidos = pedidos; S.lineas = lineas; S.rutas = rutas; S.rutasRef = op.rutasRef || []; S.paradas = paradas; S.manifiestos = manifiestos; S.mlineas = mlineas; S.eventos = eventos.reverse(); S.alertas = alertas.reverse(); S.auditoria = auditoria.reverse(); S.incidencias = await (PROD && DB.getMode() === 'supabase' ? porIds('incidencias', 'ruta_id', rutas.map(r => r.id)) : DB.all('incidencias')); S.costos = costos; S.peajes = peajes; S.posiciones = posiciones;
}
// 6-dic-2026: el sondeo no se encima consigo mismo ni corre con una ventana abierta (p. ej. registrando envíos en Zoho)
let vivoEnCurso = false;
async function refreshLive() { // sondeo ligero para seguimiento
  if (vivoEnCurso || $('modal').classList.contains('on')) return; vivoEnCurso = true;
  try { await refreshLiveYa(); } finally { vivoEnCurso = false; }
}
async function refreshLiveYa() {
  await Promise.all([cargarRutasDia(), cargarPlanDia()]);   // 8-dic: rutas del día compartidas · 10-dic: estado del plan
  // 9-dic (Miguel): también los camiones. «Cambio de conductor» seguía mostrando el estado de antes de que el camión llegara
  // hasta recargar la página, porque esa vista no entraba en el sondeo y el sondeo no traía vehículos.
  const [op, eventos, alertas, posiciones, notificaciones, vehiculos] = await Promise.all([cargarOperacion(true), hist('eventos', 'created_at', 1500, { created_at: diasAtras(3) }), hist('alertas', 'created_at', 400), hist('posiciones', 'ts', 4000, { ts: diasAtras(1) }), hist('notificaciones', 'created_at', 600), DB.all('vehiculos', null, 'placa')]);
  S.vehiculos = vehiculos;
  const incidencias = await (PROD && DB.getMode() === 'supabase' ? porIds('incidencias', 'ruta_id', op.rutas.map(r => r.id)) : DB.all('incidencias'));
  S.paquetes = op.paquetes; S.notificaciones = notificaciones.reverse(); S.paradas = op.paradas; S.rutas = op.rutas; S.rutasRef = op.rutasRef || []; S.eventos = eventos.reverse(); S.alertas = alertas.reverse(); S.posiciones = posiciones; S.pedidos = op.pedidos; S.incidencias = incidencias;
  $('ctx-sync').textContent = 'Actualizado ' + new Date().toLocaleTimeString('es-PA', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
  render();
}

// ===================== VALIDACIÓN =====================
async function validar() {
  if (!exige('pedidos.validar')) return;
  const min = +R('monto_minimo').valor || 40; const byCli = {}; const upd = [];
  const excepcionOperativa = p => p.estado === 'en_excepcion' && /^No entregado en /.test(p.causa || '');   // la deja Recepción (2026-12-11b)
  // 7-dic: solo se validan los pedidos abiertos sin camión. Antes «Cerrado en Zoho» (entregado_zoho) volvía a «elegible» y el motor
  // lo metía de nuevo en un camión.
  // 14-dic-2026: las excepciones que deja Recepción («No entregado en R-xx…», p. ej. rechazo con nota de crédito) las decide el
  // ejecutivo, no el motor. Antes esta validación las pasaba a «elegible» y borraba la causa (CD-FCT-0054464, 12-dic) y el paquete
  // podía volver a salir. Se dejan tal cual y no cuentan para el mínimo del cliente.
  await cargarPuntosZona();   // 15-dic-2026: control de zona (dirección no confirmada lejos de su ruta)
  S.pedidos.forEach(p => { if (p.ruta_id || !['pendiente_validar', 'elegible', 'en_excepcion', 'diferido'].includes(p.estado) || excepcionOperativa(p)) return; p.estado = 'elegible'; p.causa = null; p.grupo = null; (byCli[p.cliente_id] = byCli[p.cliente_id] || []).push(p); });
  const nuevasAlertas = [];
  Object.values(byCli).forEach(ps => { const r = evaluarCliente(cli(ps[0].cliente_id), ps, min); upd.push(...r.upd); nuevasAlertas.push(...r.alertas); });
  await actualizarEnLote('pedidos', upd);
  await DB.remove('alertas', { tipo: ['credito', 'direccion', 'minimo'] });
  for (const a of nuevasAlertas) await DB.alerta(a[0], a[1], a[2], a[3], 'pedido', a[4]);
  const ex = S.pedidos.filter(p => p.estado === 'en_excepcion' && !excepcionOperativa(p)).length;
  await DB.audit('pedidos', 'validacion', `Validación automática: ${Object.values(byCli).flat().length - ex} elegibles, ${ex} a bandeja de excepciones (mínimo ${min}, crédito, dirección)`, 'motor de reglas', true);
  toast(`${Object.values(byCli).flat().length - ex} paquetes elegibles · ${ex} excepciones`); await loadAll(); render();
}

/* 15-dic-2026 (Miguel): control de zona. Entregas con ubicación confirmada de los últimos 120 días, por ruta de Zoho
   (RPC puntos_zona). Una dirección NO confirmada cuyo punto queda a más de control_zona.km de la entrega confirmada más
   cercana de su misma ruta va a excepción: el buscador la ubicó en otro sitio (p. ej. GSQ de Juan Díaz en el centro del país). */
async function cargarPuntosZona() {
  if (typeof DB === 'undefined' || typeof DB.getMode !== 'function' || DB.getMode() !== 'supabase' || typeof DB.rpc !== 'function') { S.puntosZona = null; return null; }
  try { const L = await DB.rpc('puntos_zona'); const m = {}; (L || []).forEach(x => (m[x.zona_codigo] = m[x.zona_codigo] || []).push({ lat: +x.lat, lng: +x.lng })); S.puntosZona = m; }
  catch (e) { console.warn('puntos_zona', e); S.puntosZona = null; }
  return S.puntosZona;
}
function dirFueraDeRuta(p) {
  const cz = R('control_zona').valor || {}; if (cz.activo === false || !S.puntosZona) return null;
  if (p.encomienda_id || zona(zonaPed(p)).tipo === 'retiro') return null;
  const d = dst(p); if (d.lat == null || GEO.confirmada(d.geo_estado)) return null;
  const pts = S.puntosZona[zonaPed(p)] || []; if (pts.length < (+cz.minimo_puntos || 3)) return null;
  let min = Infinity; for (const q of pts) { const k = GEO.km({ lat: +d.lat, lng: +d.lng }, q); if (k < min) min = k; }
  return min > (+cz.km || 15) ? { km: min } : null;
}

/* Evaluación canónica de elegibilidad de los pedidos de UN cliente (la usan validar() y promesaPago()).
   COD-04/05 · LOGIC-001: crédito, dirección y mínimo son condiciones independientes; la promesa de pago solo levanta el crédito. */
function evaluarCliente(c, ps, min) {
  const upd = [], alertas = [];
  const retiro = p => zona(zonaPed(p)).tipo === 'retiro';                  // retiro en bodega: no necesita coordenada
  const dirMal = p => { if (retiro(p)) return false; const d = dst(p); return d.geo_estado === 'dudosa' || d.lat == null; };
  const sinRuta = p => !zonaPed(p) && !!p.zoho_salesorder_id;
  // 10-dic-2026 (Miguel): Ruta 9 = encomiendas. Sin «Empresa de encomienda / Dirección» en el «Método de entrega» de la orden → excepción
  const sinEnc = p => zonaPed(p) === 'R9' && !p.encomienda_id;
  const lejos = p => !retiro(p) && !dirMal(p) && dirFueraDeRuta(p);
  const pasan = ps.filter(p => !(c.credito_bloqueado && !p.promesa_pago) && !dirMal(p) && !lejos(p) && !sinRuta(p) && !sinEnc(p));
  const tot = pasan.reduce((s, p) => s + +p.valor, 0);
  ps.forEach(p => {
    p.estado = 'elegible'; p.causa = null; p.grupo = null;
    const notaCredito = c.credito_bloqueado && p.promesa_pago ? `Liberado con promesa de pago de ${p.promesa_pago.ejecutivo} para el ${fmtFecha(p.promesa_pago.fecha)}` : null;
    if (c.credito_bloqueado && !p.promesa_pago) { p.estado = 'en_excepcion'; p.causa = `Crédito: antigüedad de saldo o límite adicional excedido en Zoho Books · lo libera ${c.ejecutivo} registrando la promesa de pago`; alertas.push(['credito', 'alta', `${p.numero_so} · ${c.nombre}`, p.causa, c.ejecutivo]); }
    else if (sinRuta(p)) { p.estado = 'en_excepcion'; p.causa = (p.ruta_zoho ? `Ruta de Zoho «${p.ruta_zoho}» no reconocida` : 'La orden no tiene ruta en Zoho (campo «Rutas»)') + ' · corregir en Zoho y volver a sincronizar' + (notaCredito ? ' · ' + notaCredito : ''); alertas.push(['direccion', 'alta', `${p.numero_so} · ${c.nombre}`, p.causa, c.ejecutivo]); }
    else if (sinEnc(p)) { p.estado = 'en_excepcion'; p.causa = `Ruta 9 (encomiendas): la orden no trae «Empresa de encomienda / Dirección» en «Método de entrega»${p.metodo_entrega_orden ? ' (trae «' + String(p.metodo_entrega_orden).slice(0, 60) + '»)' : ''} · corregir en Zoho y volver a sincronizar` + (notaCredito ? ' · ' + notaCredito : ''); }
    else if (p.encomienda_id && dirMal(p)) { p.estado = 'en_excepcion'; p.causa = `Encomienda «${p.encomienda_empresa || ''}» sin ubicación · completarla en Catálogo de datos → Encomiendas y validar de nuevo` + (notaCredito ? ' · ' + notaCredito : ''); }
    else if (dirMal(p)) { const d = dst(p); p.estado = 'en_excepcion'; p.causa = (d.lat != null && d.geo_estado === 'dudosa' ? `Dirección sin confirmar: el buscador solo ubicó la zona${d.direccion ? ' (' + String(d.direccion).slice(0, 60) + ')' : ''} · confirmarla en «Direcciones por revisar» o con 📍` : `Dirección de entrega sin coordenadas${d.direccion ? ' (' + String(d.direccion).slice(0, 60) + ')' : ''} · geocodificar en Integraciones o confirmar a mano`) + (notaCredito ? ' · ' + notaCredito : ''); alertas.push(['direccion', 'alta', `${p.numero_so} · ${c.nombre}`, p.causa, c.ejecutivo]); }
    else if (lejos(p)) { const fz = dirFueraDeRuta(p); p.estado = 'en_excepcion'; p.causa = `Dirección fuera de la zona de su ruta: el punto del buscador queda a ${f1(fz.km)} km de la entrega confirmada más cercana de ${zona(zonaPed(p)).nombre.split(' ·')[0]} · confirmarla en «Direcciones por revisar» o con 📍` + (notaCredito ? ' · ' + notaCredito : ''); alertas.push(['direccion', 'alta', `${p.numero_so} · ${c.nombre}`, p.causa, c.ejecutivo]); }
    else if (+p.valor < min && !retiro(p)) {                          // retiro en bodega: no hay viaje, el mínimo no aplica
      if (tot >= min && pasan.length > 1) { p.grupo = c.codigo; p.causa = `Complementario: ${pasan.length} facturas del mismo cliente suman B/. ${fmt(tot)} ≥ ${min}` + (notaCredito ? ' · ' + notaCredito : ''); }
      else { p.estado = 'en_excepcion'; p.causa = `Monto B/. ${fmt(p.valor)} < mínimo B/. ${min} · ${c.ejecutivo ? 'notificado ' + c.ejecutivo : 'sin ejecutivo asignado'}: agrupar con otro pedido o diferir` + (notaCredito ? ' · ' + notaCredito : ''); alertas.push(['minimo', 'media', `${p.numero_so} · ${c.nombre}`, p.causa, c.ejecutivo]); }
    }
    else if (notaCredito) p.causa = notaCredito;
    upd.push({ id: p.id, estado: p.estado, causa: p.causa, grupo: p.grupo, updated_at: new Date().toISOString() });
  });
  return { upd, alertas };
}

async function promesaPago(pedId) {
  const p = S.pedidos.find(x => x.id === pedId); const c = cli(p.cliente_id);
  modal(`<div class="hd"><div><h2>Promesa de pago · ${esc(c.nombre)}</h2><div class="mini">${p.numero_so} · ${p.numero_factura || 'sin factura'} · B/. ${fmt(p.valor)} · ejecutivo ${esc(c.ejecutivo)}</div></div></div>
  <div class="note" style="margin-bottom:10px">Cuestionario D3: el crédito se bloquea por antigüedad o límite adicional; lo libera el ejecutivo responsable de la cuenta llenando la promesa de pago. En producción dispara el flujo de aprobación existente en Zoho.</div>
  <div class="grid g2" style="gap:10px"><label class="f">Fecha comprometida<input type="date" id="pp-f" value="${fechaPA(new Date(Date.now() + 7 * 864e5))}"></label><label class="f">Monto B/.<input type="number" id="pp-m" step="0.01" value="${(+p.valor).toFixed(2)}"></label></div>
  <label class="f" style="margin-top:8px">Nota<textarea id="pp-n" rows="2">Cliente confirma pago por transferencia.</textarea></label>
  <div class="row" style="margin-top:14px;justify-content:flex-end"><button class="btn sec" id="pp-x">Cancelar</button><button class="btn" id="pp-ok">Registrar y liberar</button></div>`);
  $('pp-x').onclick = closeModal;
  $('pp-ok').onclick = async () => { if (!exige('promesa')) return; const pp = { ejecutivo: ACTOR, fecha: $('pp-f').value, monto: +$('pp-m').value, nota: $('pp-n').value, ts: new Date().toISOString() };
    // LOGIC-001: la promesa SOLO resuelve el crédito. Se guarda en los pedidos pendientes del cliente y se reevalúa con la misma
    // regla de validar(): dirección dudosa, sin coordenadas o bajo el mínimo siguen en excepción.
    const ABIERTOS = ['pendiente_validar', 'elegible', 'en_excepcion', 'diferido'];
    const ps = S.pedidos.filter(x => x.cliente_id === p.cliente_id && ABIERTOS.includes(x.estado));
    ps.forEach(x => { x.promesa_pago = pp; });
    const r = evaluarCliente(c, ps, +R('monto_minimo').valor || 40);
    for (const u of r.upd) await DB.update('pedidos', { id: u.id }, Object.assign({ promesa_pago: pp }, u));
    for (const a of r.alertas) await DB.alerta(a[0], a[1], a[2], a[3], 'pedido', a[4]);
    const libres = r.upd.filter(u => u.estado === 'elegible').length, siguen = r.upd.length - libres;
    await DB.notificar('correo', 'Cuentas por cobrar', 'cxc', `Promesa de pago · ${c.nombre}`, `${ACTOR} registró promesa de pago de B/. ${fmt(pp.monto)} para el ${fmtFecha(pp.fecha)}. Crédito liberado: ${libres} pedido(s) elegibles${siguen ? `, ${siguen} siguen en excepción por otra causa` : ''}. ${pp.nota}`, 'liberación de crédito (D3)');
    await DB.audit('pedidos', 'promesa_pago', `${c.nombre}: promesa B/. ${fmt(pp.monto)} al ${fmtFecha(pp.fecha)} · crédito liberado · ${libres} elegibles, ${siguen} en excepción por dirección o mínimo`, ACTOR, false, p.id);
    closeModal(); toast(siguen ? `Crédito liberado · ${siguen} pedido(s) siguen en excepción por dirección o monto mínimo` : 'Crédito liberado con promesa de pago'); await loadAll(); render(); };
}
/* Conciliación con datos reales (producción): una RPC atómica por ruta cerrada. Sin odómetros o sin abastecimientos la ruta
   queda pendiente con la lista de lo que falta; nunca se inventan km, consumo ni peajes. Repetirla no duplica nada. */
async function conciliarReal() {
  const rutas = S.rutas.filter(r => r.estado === 'cerrada'); if (!rutas.length) { toast('No hay rutas cerradas que conciliar'); return; }
  const umbral = +R('desviacion_consumo').pct || 15; const ok = [], pend = [], err = [];
  for (const r of rutas) {
    try {
      const res = await DB.rpc('conciliar_ruta', { rid: r.id });
      if (res.ya) continue;
      if (res.conciliada) {
        ok.push(res.ruta);
        if (res.desviacion_pct != null && res.desviacion_pct > umbral) { await DB.alerta('consumo', 'alta', `${res.placa}: consumo ${f1(res.desviacion_pct)} % sobre lo esperado`, `Ruta ${res.ruta}. Umbral ${umbral} %. Revisar con Mantenimiento. RF-051/056.`, 'vehiculo', 'Mantenimiento'); }
      } else pend.push(`${res.ruta}: falta ${res.faltantes.join(' y ')}`);
    } catch (e) { err.push(`${r.codigo}: ${Auth.errorTexto(e)}`); }
  }
  if (ok.length) await DB.audit('rutas', 'conciliacion', `Conciliación con datos reales: ${ok.join(', ')}${pend.length ? ` · pendientes: ${pend.join('; ')}` : ''}`, ACTOR, false);
  toast([ok.length ? `${ok.length} conciliadas` : '', pend.length ? `${pend.length} pendientes de datos` : '', err.length ? `${err.length} con error` : ''].filter(Boolean).join(' · ') || 'Nada que conciliar');
  if (pend.length || err.length) modal(`<div class="hd"><h2>Conciliación incompleta</h2></div><ul class="mini">${pend.concat(err).map(x => `<li>${esc(x)}</li>`).join('')}</ul><div class="row" style="justify-content:flex-end;margin-top:12px"><button class="btn" data-accion="cerrar">Entendido</button></div>`);
  await loadAll(); render();
}
// ===================== PLANIFICACIÓN =====================
/* 3-dic-2026 (DGP): la capacidad de cada vehículo se mide en MONTO de las órdenes (B/. = USD), no en cajas, peso ni volumen.
   Camión grande (DE2623): mínimo 5.000 y máximo 8.000. Demás vehículos: mínimo 2.500 y máximo 3.500.
   El MÁXIMO (vehiculos.cap_valor, o la regla maximo_ruta) es el tope con que el motor llena el vehículo.
   El MÍNIMO (vehiculos.min_valor, o la regla minimo_ruta) es la venta que justifica la ruta: avisa, no bloquea.
   Mínimo y máximo se miden CON ITBMS: el total de la orden (pedidos.valor). Decisión de DGP del 3-dic-2026, tras probar sin ITBMS.
   pedidos.valor_neto (sin ITBMS, de Zoho) y rutas.valor_neto quedan como dato informativo.
   Si un viaje queda bajo su mínimo, el motor le pasa órdenes de otros viajes de la misma ruta (repartirMinimos).
   Cajas, kg y m³ quedan como dato informativo. Urgencia y horario ordenan (D4). */
const minimoDe = v => +(v && v.min_valor) || +(R('minimo_ruta')[v && v.tipo === 'camion' ? 'camion' : 'panel']) || 2500;
const maximoDe = v => !v ? 0 : +v.cap_valor > 0 ? +v.cap_valor : v.tipo === 'otro' ? 0 : +(R('maximo_ruta')[v.tipo === 'camion' ? 'camion' : 'panel']) || (v.tipo === 'camion' ? 8000 : 3500);
const cts = x => Math.round((+x || 0) * 100);                     // comparar montos en céntimos (sin errores de coma flotante)
const neto = x => !x ? 0 : x.valor_neto != null && x.valor_neto !== '' ? +x.valor_neto : +x.valor || 0;   // sin ITBMS: solo informativo
const monto = x => +(x && x.valor) || 0;                          // capacidad: total de la orden o ruta CON ITBMS
const tipoVeh = t => ({ camion: 'Camión', panel_alta: 'Panel capota alta', panel_baja: 'Panel capota baja', otro: 'Otro (no carga)' }[t] || t || '');
/* 11-dic-2026 (DGP): pedido con la casilla «Capota Baja» de Zoho (edificio con sótano) solo en vehículos de capota baja. */
const aptoVeh = (v, p) => !(p && p.capota_baja) || !!(v && v.tipo === 'panel_baja');
function cabe(r, v, p) { const m = (typeof S !== 'undefined' && +S.margenPlan) || 0; const lim = m > 0 && cts(monto(r)) > 0 ? maximoDe(v) * (1 - m / 100) : maximoDe(v); return { valor: cts(monto(r)) + cts(monto(p)) <= cts(lim), capota: aptoVeh(v, p) }; }   // 10-dic (F4): S.margenPlan solo vale durante planificar(); un paquete solo en un viaje vacío usa el 100 %
const QN = { valor: 'el monto máximo', capota: 'la capota baja (el pedido va a un edificio con sótano: solo vehículos de capota baja)' };
const ordenPedidos = (a, b) => (+a.prioridad || 3) - (+b.prioridad || 3) || (cli(a.cliente_id).ventana_inicio ? 0 : 1) - (cli(b.cliente_id).ventana_inicio ? 0 : 1) || a.numero_so.localeCompare(b.numero_so);
function totalesDe(peds) { const t = peds.reduce((t, p) => ({ valor: t.valor + +p.valor, valor_neto: t.valor_neto + neto(p), peso_kg: t.peso_kg + +p.peso_kg, volumen_m3: t.volumen_m3 + +p.volumen_m3, cajas: t.cajas + +p.cajas }), { valor: 0, valor_neto: 0, peso_kg: 0, volumen_m3: 0, cajas: 0 }); t.valor_neto = cts(t.valor_neto) / 100; return t; }
/* 3-dic-2026 (DGP: «que se repartan»): un viaje bajo su mínimo recibe órdenes de otros viajes de la misma ruta, siempre que
   el que cede siga en su mínimo y el que recibe no pase su máximo. Cada paso reduce lo que falta, así que termina.
   Prefiere la orden más pequeña que cubre lo que falta; si ninguna lo cubre, la mayor que se pueda pasar. */
function repartirMinimos(viajes) {
  const tot = t => t.t.valor;
  for (let guard = 0; guard < 1000; guard++) {
    let mov = null;
    for (const rec of viajes.filter(t => cts(tot(t)) < cts(minimoDe(t.v))).sort((a, b) => (tot(a) - minimoDe(a.v)) - (tot(b) - minimoDe(b.v)))) {
      const falta = minimoDe(rec.v) - tot(rec);
      for (const don of viajes) {
        if (don === rec) continue; const holgura = tot(don) - minimoDe(don.v); if (cts(holgura) <= 0) continue;
        for (const p of don.peds) {
          const x = monto(p); if (!aptoVeh(rec.v, p) || cts(x) > cts(holgura) || cts(tot(rec)) + cts(x) > cts(maximoDe(rec.v))) continue;
          const nota = x >= falta ? x - falta : 1e9 - x; if (!mov || nota < mov.nota) mov = { rec, don, p, nota };
        }
      }
      if (mov) break;
    }
    if (!mov) return;
    mov.don.peds.splice(mov.don.peds.indexOf(mov.p), 1); mov.don.t = totalesDe(mov.don.peds);
    mov.rec.peds.push(mov.p); mov.rec.t = totalesDe(mov.rec.peds);
  }
}
/* 8-dic-2026 (Miguel): «que los camiones se llenen con la mejor ruta según su destino».
   kmGeo: distancia en línea recta (km) sin depender de GEO (lo usa también la prueba del motor).
   inicioBarrido: el barrido angular empieza después del MAYOR hueco entre destinos, para no partir una zona contigua en dos viajes.
   pulirViajes: tras llenar, cada paquete pasa al viaje cuyo centro está claramente más cerca de su destino (≥ 25 % y ≥ 1,5 km),
   si cabe en ese vehículo y el viaje de origen no queda bajo su mínimo por ello. Así cada camión cubre un sector compacto. */
function kmGeo(a, b) { const R0 = 6371, dLa = (b.lat - a.lat) * Math.PI / 180, dLo = (b.lng - a.lng) * Math.PI / 180, x = Math.sin(dLa / 2) ** 2 + Math.cos(a.lat * Math.PI / 180) * Math.cos(b.lat * Math.PI / 180) * Math.sin(dLo / 2) ** 2; return 2 * R0 * Math.asin(Math.sqrt(x)); }
/* 8-dic-2026: destinos fuera de zona. Con los viajes reales del 6 al 8-dic, 2 de cada 3 km planificados eran desvíos a un solo
   destino con la coordenada en otra región (p. ej. un cliente de Ruta 1 ubicado en Penonomé). Un destino está «fuera de zona» si
   quitarlo ahorra ≥ 60 km de carretera estimada y ≥ 15 % del viaje. No bloquea: avisa para revisar la coordenada o la ruta. */
function fueraDeZona(paradas, bod) {
  const B0 = { lat: +bod.lat, lng: +bod.lng }; const g = new Map();
  for (const p of paradas) { if (p.lat == null || p.lng == null || p.tipo === 'almuerzo') continue; const k = (+p.lat).toFixed(4) + ',' + (+p.lng).toFixed(4); if (!g.has(k)) g.set(k, { lat: +p.lat, lng: +p.lng, paradas: [] }); g.get(k).paradas.push(p); }
  let pts = [...g.values()]; const tour = L => { let k = 0, at = B0; for (const x of L) { k += kmGeo(at, x); at = x; } return (k + kmGeo(at, B0)) * 1.35; };
  const total = tour(pts), out = []; if (pts.length < 2) return out;
  for (let i = 0; i < 5 && pts.length > 1; i++) { const base = tour(pts); let m = null; for (const x of pts) { const a = base - tour(pts.filter(y => y !== x)); if (!m || a > m.a) m = { x, a }; }
    if (!m || m.a < 60 || m.a < 0.15 * total) break; out.push({ km: Math.round(m.a), lat: m.x.lat, lng: m.x.lng, paradas: m.x.paradas }); pts = pts.filter(y => y !== m.x); }
  return out;
}
function inicioBarrido(angs) { const v = angs.filter(a => a < 50).sort((a, b) => a - b); if (v.length < 2) return -Math.PI; let gap = (v[0] + 2 * Math.PI) - v[v.length - 1], ini = v[0]; for (let i = 1; i < v.length; i++) if (v[i] - v[i - 1] > gap) { gap = v[i] - v[i - 1]; ini = v[i]; } return ini; }
function centroViaje(t) { const ps = t.peds.map(p => dst(p)).filter(d => d && d.lat != null); if (!ps.length) return null; return { lat: ps.reduce((s, d) => s + +d.lat, 0) / ps.length, lng: ps.reduce((s, d) => s + +d.lng, 0) / ps.length }; }
function pulirViajes(viajes) {
  if (viajes.length < 2) return 0; let movs = 0;
  for (let vuelta = 0; vuelta < 6; vuelta++) {
    let cambio = false; const cs = viajes.map(centroViaje);
    for (const [ia, A] of viajes.entries()) for (const p of A.peds.slice()) {
      const d = dst(p); if (!d || d.lat == null || !cs[ia]) continue; const pt = { lat: +d.lat, lng: +d.lng }; const dA = kmGeo(pt, cs[ia]);
      let mejor = null; for (const [ib, B] of viajes.entries()) { if (ib === ia || !cs[ib]) continue; const dB = kmGeo(pt, cs[ib]); if (dB < dA * 0.75 && dA - dB >= 1.5 && cabe(B.t, B.v, p).valor && aptoVeh(B.v, p) && (!mejor || dB < mejor.dB)) mejor = { B, dB }; }
      if (!mejor) continue;
      const quedaA = A.t.valor - monto(p); if (A.peds.length === 1 || (cts(A.t.valor) >= cts(minimoDe(A.v)) && cts(quedaA) < cts(minimoDe(A.v)))) continue;
      A.peds.splice(A.peds.indexOf(p), 1); A.t = totalesDe(A.peds); mejor.B.peds.push(p); mejor.B.t = totalesDe(mejor.B.peds); movs++; cambio = true;
    }
    if (!cambio) break;
  }
  return movs;
}
/* 3-dic-2026: órdenes de compra de proveedores con ruta en Zoho. Las pendientes de la ruta con fecha de entrega hasta el día
   planificado entran como parada de recogida en el primer viaje de esa ruta (el del vehículo más grande). Sin ubicación del
   proveedor no se puede secuenciar: queda pendiente con aviso. La base pasa la compra a «planificada» al crear la parada. */
function recogidasDe(z, F) {
  const regla = R('compras'); if (regla.activo === false) return { listas: [], sinUbic: [] };
  const prov = id => (S.proveedores || []).find(x => x.id === id) || {};
  const pend = (S.compras || []).filter(c => c.estado === 'pendiente' && c.zona_codigo === z && (!c.fecha_entrega || c.fecha_entrega <= F));
  const listas = [], sinUbic = [];
  for (const c of pend) { const pv = prov(c.proveedor_id); if (pv.lat == null || pv.lng == null) { sinUbic.push(c); continue; }
    listas.push({ tipo: 'servicio', subtipo: 'recogida', compra_id: c.id, referencia: c.numero, lugar: c.proveedor || pv.nombre, cliente_id: null, lat: +pv.lat, lng: +pv.lng,
      duracion_min: +regla.duracion_min || 20, detalle: { esperado: (c.lineas || []).map(l => ({ articulo: l.articulo || l.sku, cantidad: +l.cantidad })), direccion: pv.direccion || null, orden_compra: c.numero },
      notas: `Orden de compra ${c.numero}${c.fecha_entrega ? ' · entrega ' + c.fecha_entrega : ''}`, prioridad: 0 }); }
  return { listas, sinUbic };
}
/* 10-dic-2026 (F4/F5): la propuesta deja libre el margen de reserva (regla margen_reserva) y no se rehace con el plan cerrado. */
async function planificar(confirmado) {
  const F0 = planFecha(), pd = (S.planDia || {})[F0];
  if (pd && pd.estado === 'cerrado') { toast(`El plan del ${fmtFecha(F0)} está cerrado${pd.cerrada_por ? ' (' + pd.cerrada_por + ')' : ''}: usa «Encajar nuevos» o «Asignar camión…», o reábrelo para regenerar.`); return; }
  S.margenPlan = Math.min(30, Math.max(0, +(R('margen_reserva') || {}).pct || 0));
  try { return await planificarMotor(confirmado); } finally { S.margenPlan = 0; }
}
async function planificarMotor(confirmado) {
  if (!exige('planificar')) return;
  const F = planFecha(); if (F < hoy()) { toast('No se planifica un día pasado: elige hoy o una fecha futura.'); return; }
  // 4-dic-2026: si ya hay una propuesta de ese día, avisar qué se pierde antes de rehacerla.
  // 5-dic-2026: también una propuesta de un día ANTERIOR que nunca se publicó: retiene sus pedidos (no son candidatos) y
  // se veía junto a la del día. Se avisa y, al planificar, se libera: sus pedidos vuelven a ser candidatos.
  const vencida = r => r.estado === 'simulada' && r.fecha && r.fecha < hoy() && r.fecha !== F;
  // 9-dic-2026 (Miguel): los viajes creados a mano (Asignar camión / Resolver excepción → viaje nuevo) del día se CONSERVAN al
  // rehacer la propuesta, con todo lo que lleven (también lo que se les pasó a mano). Su camión no lo usa el motor.
  // 10-dic-2026 (F1): se conservan los viajes FIJADOS (los manuales nacen fijados) y, en los viajes del motor, los paquetes
  // fijados: ese viaje sigue con su camión y solo sus paquetes fijados; los demás vuelven a ser candidatos.
  const manuales = S.rutas.filter(r => r.fecha === F && viajeFijado(r)), idsMan = new Set(manuales.map(r => r.id));
  const conFijos = S.rutas.filter(r => r.estado === 'simulada' && r.fecha === F && !idsMan.has(r.id) && S.pedidos.some(p => p.ruta_id === r.id && pedFijado(p)));
  const idsCons = new Set([...idsMan, ...conFijos.map(r => r.id)]);
  const pedsFijos = S.pedidos.filter(p => pedFijado(p) && conFijos.some(r => r.id === p.ruta_id));
  if (confirmado !== true) {
    const sim = S.rutas.filter(r => r.estado === 'simulada' && r.fecha === F && !idsMan.has(r.id)), ids = new Set(sim.map(r => r.id)), peds = S.pedidos.filter(p => ids.has(p.ruta_id) && !pedFijado(p));
    const venc = S.rutas.filter(vencida), idsV = new Set(venc.map(r => r.id)), pedsV = S.pedidos.filter(p => idsV.has(p.ruta_id));
    const pub = S.rutas.filter(r => r.estado !== 'simulada' && r.fecha === F);
    if (peds.length || pedsV.length) {
      const manual = peds.filter(p => /Anexado|consentimiento|reorganización|urgencia/i.test(p.causa || ''));
      const sobre = sim.filter(r => cts(monto(r)) > cts(maximoDe(veh(r.vehiculo_id) || {})));
      const acept = sim.filter(r => r.minimo_aceptado_por);
      const diasV = [...new Set(venc.map(r => r.fecha))].sort().map(fechaLarga).join(', ');
      const sumaB = L => fmt(L.reduce((s, p) => s + +p.valor, 0));
      modal(`<h2>${peds.length ? `Ya hay una propuesta del ${esc(fechaLarga(F))}` : 'Hay una propuesta anterior sin publicar'}</h2>
        ${peds.length ? `<p class="mini" style="margin-top:0">${sim.length} ${sim.length === 1 ? 'viaje' : 'viajes'} con ${peds.length} pedidos (B/. ${sumaB(peds)}). Si vuelves a planificar:</p>` : `<p class="mini" style="margin-top:0">Si planificas el ${esc(fechaLarga(F))}:</p>`}
        <ul class="mini" style="margin:6px 0 0 18px;line-height:1.6">
          ${peds.length ? `<li>Se borran esos ${sim.length} viajes y sus secuencias, y <b>todos sus pedidos vuelven a ser candidatos</b>: el motor los reparte otra vez desde cero (puede cambiar qué camión lleva cada factura).</li>` : ''}
          ${pedsV.length ? `<li><b>Se descarta la propuesta sin publicar del ${esc(diasV)}</b> (${venc.length} ${venc.length === 1 ? 'viaje' : 'viajes'}, ${pedsV.length} pedidos, B/. ${sumaB(pedsV)}). Nunca salió y retenía esos pedidos: vuelven a ser candidatos. Los de rutas que no salen el ${esc(fechaLarga(F))} quedan diferidos para su día.</li>` : ''}
          ${manual.length ? `<li><b>Se pierden ${manual.length} cambios hechos a mano</b> (camión cambiado o pedido anexado${manual.some(p => /consentimiento/i.test(p.causa || '')) ? ', incluidos los anexos con consentimiento' : ''}).</li>` : ''}
          ${sobre.length ? `<li>${sobre.length} ${sobre.length === 1 ? 'viaje cargado' : 'viajes cargados'} por encima del máximo con consentimiento vuelven a su máximo: lo que sobra queda fuera.</li>` : ''}
          ${acept.length ? `<li>Se pierden ${acept.length} «que salga igualmente» de viajes bajo el mínimo.</li>` : ''}
          <li>Las facturas diferidas con fecha posterior no entran; las diferidas sin fecha sí pueden volver a entrar.</li>
          ${pub.length ? `<li>Los ${pub.length} viajes ya publicados de ese día no se tocan.</li>` : ''}
          ${manuales.length ? `<li><b>Se conservan ${manuales.length === 1 ? 'el viaje fijado' : `los ${manuales.length} viajes fijados`}</b> (${manuales.map(r => esc(r.codigo + ' · ' + ((veh(r.vehiculo_id) || {}).placa || ''))).join(', ')}) con todo lo que llevan; su camión no se usa en la propuesta.</li>` : ''}
          ${pedsFijos.length ? `<li><b>Se conservan ${pedsFijos.length === 1 ? 'el paquete fijado' : `los ${pedsFijos.length} paquetes fijados`}</b> en su camión (${conFijos.map(r => esc(r.codigo)).join(', ')}); el resto de esos viajes vuelve a repartirse.</li>` : ''}
          <li class="mini">Para que el motor no toque un viaje o un paquete, fíjalo con el candado. Para meter solo los paquetes nuevos sin rehacer nada, usa «Encajar nuevos».</li>
        </ul>
        <div class="row" style="justify-content:flex-end;margin-top:14px"><button class="btn sec" data-accion="cerrar">Cancelar</button><button class="btn" id="pl-rehacer">${peds.length ? 'Rehacer la propuesta' : 'Planificar'}</button></div>`);
      $('pl-rehacer').onclick = () => { closeModal(); planificar(true); };   // pasa otra vez por el envoltorio (margen)
      return;
    }
  }
  const ocupPub = new Set(S.rutas.filter(r => ocupaVehiculo(r, F) || idsCons.has(r.id)).map(r => r.vehiculo_id));   // solo vehículos activos y marcados en «Flota para esta planificación»
  if (!S.vehiculos.some(v => usarEnPlan(v) && !ocupPub.has(v.id))) { toast('No hay vehículos activos seleccionados y libres. Márcalos en «Flota para esta planificación».'); return; }
  // Rehacer la propuesta: primero se deshace la anterior (rutas simuladas) y TODOS sus pedidos vuelven a ser candidatos.
  // Antes, un pedido que seguía ligado a la propuesta vieja quedaba fuera de la nueva (p. ej. tras sincronizar con Zoho).
  const viejas = S.rutas.filter(r => r.estado === 'simulada' && !idsCons.has(r.id) && (r.fecha === F || vencida(r))); const idsViejas = new Set(viejas.map(r => r.id));
  for (const r of viejas) { await DB.update('pedidos', { ruta_id: r.id }, { ruta_id: null, estado: 'elegible' }); await DB.remove('paradas', { ruta_id: r.id }); await DB.remove('rutas', { id: r.id }); }
  S.pedidos.forEach(p => { if (p.ruta_id && idsViejas.has(p.ruta_id)) { p.ruta_id = null; if (['planificado', 'pendiente_autorizacion'].includes(p.estado)) p.estado = 'elegible'; } });
  S.rutas = S.rutas.filter(r => !idsViejas.has(r.id)); S.paradas = S.paradas.filter(x => !idsViejas.has(x.ruta_id));
  // 10-dic (F1): viajes del motor con paquetes fijados: se quedan solo con esos paquetes (el viaje se re-secuencia)
  if (conFijos.length) {
    const sueltos = S.pedidos.filter(p => p.ruta_id && conFijos.some(r => r.id === p.ruta_id) && !pedFijado(p));
    if (sueltos.length) await actualizarEnLote('pedidos', sueltos.map(p => ({ id: p.id, ruta_id: null, estado: 'elegible' })));
    sueltos.forEach(p => { p.ruta_id = null; p.estado = 'elegible'; });   // se re-secuencian abajo, tras rellenarlos
  }
  const candidatos = S.pedidos.filter(p => ['elegible', 'diferido'].includes(p.estado) && !p.ruta_id);
  if (!candidatos.length) { toast('No hay pedidos elegibles sin ruta. Valida primero.'); await loadAll(); render(); return; }
  // Rutas preestablecidas: la de retiro en bodega no va en camión; las demás salen solo sus días (regla rutas_por_dia)
  const porDia = R('rutas_por_dia').activo !== false, dia = diaIso(F); const fueraDia = [];
  let elegibles = candidatos.filter(p => {
    const fe = fechaEntregaPed(p);   // 27-nov: factura que se sacó del manifiesto para otro día (o fecha de envío de Zoho, si la regla lo pide)
    if (fe && fe > F) { const c = `Entrega programada para el ${fechaLarga(fe)}: se planifica ese día`; if (p.estado !== 'diferido' || p.causa !== c) { p.estado = 'diferido'; p.causa = c; fueraDia.push(p); } return false; }
    const z = zona(zonaPed(p));
    if (z.tipo === 'retiro') { if (p.causa !== 'Retiro en bodega: no se planifica en camión') { p.causa = 'Retiro en bodega: no se planifica en camión'; fueraDia.push(p); } return false; }
    if (!saleDia(z, F)) { const c = rutasDiaSel(F) && saleDiaPorRegla(z, F) ? `${z.nombre.split(' ·')[0]} no se seleccionó para el ${fmtFecha(F)}: se planifica en su próxima salida` : `${z.nombre.split(' ·')[0]} sale ${diasTxt(z.dias)}: se planifica ese día`; if (p.estado !== 'diferido' || p.causa !== c) { p.estado = 'diferido'; p.causa = c; fueraDia.push(p); } return false; }
    return true;
  });
  if (fueraDia.length) await actualizarEnLote('pedidos', fueraDia.map(p => ({ id: p.id, estado: p.estado, causa: p.causa })));   // solo los que cambian, en lotes
  // 10-dic (F1): un viaje que conserva paquetes fijados se rellena primero con paquetes de su ruta (los más cercanos a los que
  // lleva) hasta su máximo. Si no, quedaba casi vacío y el motor gastaba otro camión en esa ruta.
  // 15-dic: un retorno cuyo camión sale libre hoy se reserva para ese camión (lo arma el bloque de retornos, más abajo)
  const retornoDeOtro = (p, vid) => !!p.vehiculo_preferido && p.vehiculo_preferido !== vid && S.vehiculos.some(v => v.id === p.vehiculo_preferido && usarEnPlan(v) && !ocupPub.has(v.id) && maximoDe(v) > 0);
  if (conFijos.length) {
    const rell = [];
    for (const r of conFijos) {
      const w = veh(r.vehiculo_id) || {}, t = { peds: S.pedidos.filter(p => p.ruta_id === r.id) }; let tot = totalesDe(t.peds); const c = centroViaje(t);
      const dist = p => { const d = dst(p); return c && d && d.lat != null ? kmGeo({ lat: +d.lat, lng: +d.lng }, c) : 999; };
      for (const p of elegibles.filter(p => zonaPed(p) === r.zona_codigo && !retornoDeOtro(p, r.vehiculo_id)).sort((a, b) => (+a.prioridad || 3) - (+b.prioridad || 3) || dist(a) - dist(b))) {
        if (!cabe(tot, w, p).valor || !aptoVeh(w, p)) continue;
        p.ruta_id = r.id; p.estado = 'planificado'; p.causa = null; tot = totalesDe(t.peds.concat(rell.filter(x => x.ruta_id === r.id), [p])); rell.push(p);
      }
    }
    if (rell.length) { await actualizarEnLote('pedidos', rell.map(p => ({ id: p.id, ruta_id: p.ruta_id, estado: 'planificado', causa: null, fijado: false }))); elegibles = elegibles.filter(p => !rell.includes(p)); }
    for (const r of conFijos) await rehacerRuta(r, 'propuesta rehecha: se conservan sus paquetes fijados');
  }
  if (!elegibles.length) { toast(`Ninguna ruta preestablecida sale el ${fechaLarga(F)} con pedidos elegibles (${fueraDia.length} pedidos esperan su día o son retiro en bodega).`); await loadAll(); render(); return; }

  $('plan-msg').innerHTML = '<div class="note">Calculando rutas y trazando calles con OSRM…</div>';
  await DB.remove('alertas', { tipo: ['capacidad', 'minimo_ruta', 'flota', 'compras'] });
  const ocupados = new Set(S.rutas.filter(r => ocupaVehiculo(r, F) || idsCons.has(r.id)).map(r => r.vehiculo_id));
  const libres = S.vehiculos.filter(v => usarEnPlan(v) && !ocupados.has(v.id) && maximoDe(v) > 0).sort((a, b) => maximoDe(b) - maximoDe(a));
  const flotaSel = libres.slice(); const n0 = x => (+x || 0).toLocaleString('es-PA', { maximumFractionDigits: 1 });
  // Por qué un pedido no cabe en ningún vehículo seleccionado: su monto supera el máximo del vehículo de mayor capacidad
  const porQueNoCabe = p => { const vm = flotaSel.reduce((m, v) => maximoDe(v) > maximoDe(m) ? v : m, flotaSel[0]);
    return `la orden suma B/. ${fmt(monto(p))} y el máximo por vehículo es B/. ${fmt(maximoDe(vm))} (${vm.placa}). Dividir la orden en dos entregas`; };
  // 11-dic-2026 (DGP): vehículos dedicados, antes del reparto por ruta.
  //  · Clientes fijos (Isuzu: Sysco, FEMSA, Supply Serv, Minera, ACP): UN viaje al día con el grupo de rutas (rutas_juntas, p. ej.
  //    R1+R2) donde esos clientes suman más carga; sus pedidos no respetan el máximo (fijos_sin_maximo); luego se completa hasta su
  //    máximo con pedidos de esas rutas, los más cercanos. Los fijos de otras rutas van en otros camiones.
  //  · Prioriza instalación (Forthing): toma primero los pedidos con «Instalación» de la ruta donde más suman, hasta su máximo.
  //  Capota baja: un vehículo dedicado solo lleva pedidos de capota baja si él lo es.
  // 15-dic-2026 (Miguel): RETORNOS. Un paquete que volvió sin entregar sigue en el camión (no lo bajan si sale al día siguiente):
  // va PRIMERO y en ESE camión (pedidos.vehiculo_preferido, lo pone la recepción). Ese camión arma su viaje con sus retornos y se
  // completa con paquetes de la ruta donde más suman, como un vehículo dedicado. Si el camión no está libre o seleccionado ese día,
  // el paquete entra con prioridad 1 en cualquier camión de su ruta. Si el cliente pidió otra fecha, ya viene diferido a esa fecha.
  const preViajes = [], fijosDe = v => Array.isArray(v.clientes_fijos) ? v.clientes_fijos : [];
  const retDe = (v, p) => !!p.vehiculo_preferido && p.vehiculo_preferido === v.id && aptoVeh(v, p);
  const anclaDe = (v, p) => aptoVeh(v, p) && (fijosDe(v).includes(p.cliente_id) || (!!v.prioriza_instalacion && !!p.instalacion));
  const hayRet = v => elegibles.some(p => retDe(v, p));
  const dedic = libres.filter(v => fijosDe(v).length || v.prioriza_instalacion || hayRet(v)).sort((a, b) => (hayRet(b) ? 1 : 0) - (hayRet(a) ? 1 : 0) || (fijosDe(b).length ? 1 : 0) - (fijosDe(a).length ? 1 : 0) || maximoDe(b) - maximoDe(a));
  for (const v of dedic) {
    const ret = elegibles.filter(p => retDe(v, p));
    const ancla = elegibles.filter(p => !ret.includes(p) && anclaDe(v, p)); if (!ancla.length && !ret.length) continue;
    const grupos = String(v.rutas_juntas || '').split(',').map(g => g.split('+').map(x => x.trim().toUpperCase()).filter(Boolean)).filter(g => g.length > 1);
    const grupoDe = z => (grupos.find(g => g.includes(z)) || [z]).join('+');
    const porG = {}; (ret.length ? ret : ancla).forEach(p => { const g = grupoDe(zonaPed(p)); (porG[g] = porG[g] || []).push(p); });   // con retornos, la ruta del viaje la marcan ellos
    const gk = Object.keys(porG).sort((a, b) => totalesDe(porG[b]).valor - totalesDe(porG[a]).valor)[0]; const zg = gk.split('+');
    const lleva = [];
    for (const p of ret.slice().sort((a, b) => monto(b) - monto(a))) if (cabe(totalesDe(lleva), v, p).valor || !lleva.length) lleva.push(p);   // ya van en el camión: primero, todos los que caben
    for (const p of ancla.filter(p => zg.includes(zonaPed(p))).sort((a, b) => monto(b) - monto(a))) if ((v.fijos_sin_maximo && fijosDe(v).includes(p.cliente_id)) || cabe(totalesDe(lleva), v, p).valor) lleva.push(p);
    if (!lleva.length) continue;
    const nRet = lleva.filter(p => ret.includes(p)).length;
    const c = centroViaje({ peds: lleva }); const dist = p => { const d = dst(p); return c && d && d.lat != null ? kmGeo({ lat: +d.lat, lng: +d.lng }, c) : 999; };
    const deOtro = p => dedic.some(w => w !== v && libres.includes(w) && (anclaDe(w, p) || retDe(w, p)));   // 15-dic: tampoco los retornos de otro camión
    const tope = +v.relleno_hasta > 0 ? Math.min(+v.relleno_hasta, maximoDe(v)) : maximoDe(v);   // DGP: el Isuzu se completa hasta 8.000 aunque su máximo sea mayor
    for (const p of elegibles.filter(p => !lleva.includes(p) && zg.includes(zonaPed(p)) && aptoVeh(v, p) && !deOtro(p)).sort((a, b) => (+a.prioridad || 3) - (+b.prioridad || 3) || dist(a) - dist(b)))
      if (cabe(totalesDe(lleva), v, p).valor && cts(totalesDe(lleva).valor) + cts(monto(p)) <= cts(tope)) lleva.push(p);
    const porZ = {}; lleva.forEach(p => { const z = zonaPed(p); porZ[z] = (porZ[z] || 0) + monto(p); });
    const z0 = Object.keys(porZ).sort((a, b) => porZ[b] - porZ[a])[0];
    const nAncla = lleva.filter(p => !ret.includes(p) && anclaDe(v, p)).length, quedan = ancla.length - nAncla, nRetFuera = ret.length - nRet;
    preViajes.push({ v, peds: lleva, t: totalesDe(lleva), zona: z0, dedicado: true });
    libres.splice(libres.indexOf(v), 1); elegibles = elegibles.filter(p => !lleva.includes(p));
    if (nRet) await DB.audit('rutas', 'regla_retorno_camion', `${v.placa}: ${nRet} paquete(s) que volvieron sin entregar en este camión van primero (${lleva.filter(p => ret.includes(p)).map(p => p.numero_factura || p.numero_so).join(', ')})${nRetFuera ? ` · ${nRetFuera} no caben en su máximo y van con prioridad en otro camión` : ''}`, 'motor de reglas', true);
    if (fijosDe(v).length || v.prioriza_instalacion) await DB.audit('rutas', 'regla_vehiculo_dedicado', `${v.placa}: ${fijosDe(v).length ? 'clientes fijos' : 'instalación'} · ${gk} · ${nRet ? nRet + ' retornos + ' : ''}${nAncla} prioritarios + ${lleva.length - nAncla - nRet} de relleno = B/. ${fmt(totalesDe(lleva).valor)}${v.fijos_sin_maximo && cts(totalesDe(lleva).valor) > cts(maximoDe(v)) ? ` (sobre su máximo de ${fmt(maximoDe(v))}: clientes fijos sin máximo)` : ''}${quedan ? ` · ${quedan} prioritario(s) de otras rutas van en otros camiones` : ''}`, 'motor de reglas', true);
  }
  const porZona = {}; elegibles.forEach(p => { const z = zonaPed(p); (porZona[z] = porZona[z] || []).push(p); });
  for (const pv of preViajes) if (!porZona[pv.zona]) porZona[pv.zona] = [];   // ruta del viaje dedicado aunque no le queden más pedidos
  const zonas = Object.keys(porZona).sort((a, b) => totalesDe(porZona[b]).valor - totalesDe(porZona[a]).valor);
  const nuevas = [], pedUpd = [], optim = { mov: 0, km0: 0, km1: 0 };   // 8-dic: lo que ganó la optimización
  for (const [iz, z] of zonas.entries()) {
    const quedanRutas = zonas.slice(iz + 1).filter(z2 => porZona[z2].length).length;   // 11-dic: una ruta que solo lleva su viaje dedicado no reserva vehículo                       // cada ruta que falta por planificar se reserva un vehículo
    // Viajes de la ruta: si toda la ruta cabe en un vehículo libre, el más pequeño que la lleva entera. Si no, barrido
    // geográfico: los pedidos se ordenan por el ángulo desde la bodega y se llenan los viajes en ese orden (cada viaje cubre
    // un sector contiguo de la ruta, no clientes dispersos). El último viaje, si quedó pequeño, se reparte en los anteriores
    // con espacio. Al final cada viaje baja al vehículo más pequeño que lleva su carga.
    const peds = porZona[z].slice().sort(ordenPedidos), dem = totalesDe(peds);
    const cabeCarga = (v, t, solo) => cts(t.valor) <= cts(solo || !(+S.margenPlan) ? maximoDe(v) : maximoDe(v) * (1 - S.margenPlan / 100));   // 10-dic (F4): margen de reserva
    const entra = (t, p) => { const o = cabe(t.t, t.v, p); return o.valor && o.capota; };
    const viajes = []; const sinVeh = [], grandes = []; let reservados = false;
    const unico = peds.length ? libres.filter(v => cabeCarga(v, dem) && peds.every(p => aptoVeh(v, p))).sort((a, b) => maximoDe(a) - maximoDe(b))[0] : null;
    if (unico) { libres.splice(libres.indexOf(unico), 1); viajes.push({ v: unico, peds: peds.slice(), t: dem }); }
    else if (peds.length) {
      const B = S.bodega || {}; const ang = p => { const d = dst(p); return d.lat == null ? 99 : Math.atan2(+d.lat - +B.lat, +d.lng - +B.lng); };
      const a0 = inicioBarrido(peds.map(ang)); const angR = p => { const a = ang(p); return a >= 50 ? 99 : (a - a0 + 4 * Math.PI) % (2 * Math.PI); };   // 8-dic: empieza tras el mayor hueco
      const barrido = peds.slice().sort((a, b) => angR(a) - angR(b) || (+a.prioridad || 3) - (+b.prioridad || 3));
      let t = null;
      for (const p of barrido) {
        if (t && entra(t, p)) { t.peds.push(p); t.t = totalesDe(t.peds); continue; }
        const dp = dst(p), cerca = x => { const c = centroViaje(x); return c && dp && dp.lat != null ? kmGeo({ lat: +dp.lat, lng: +dp.lng }, c) : 0; };
        const otro = viajes.filter(x => x !== t && entra(x, p)).sort((a, b) => cerca(a) - cerca(b))[0];   // hueco en el viaje anterior MÁS CERCANO (8-dic)
        if (otro) { otro.peds.push(p); otro.t = totalesDe(otro.peds); continue; }
        const v = libres.find(w => aptoVeh(w, p));                            // libres: de mayor a menor capacidad (capota baja: solo panel_baja)
        if (!v || (viajes.length && libres.length <= quedanRutas)) { if (v) reservados = true; sinVeh.push(p); continue; }
        if (!cabeCarga(v, totalesDe([p]), true)) { if (flotaSel.some(w => aptoVeh(w, p) && cabeCarga(w, totalesDe([p]), true))) sinVeh.push(p); else grandes.push(p); continue; }
        libres.splice(libres.indexOf(v), 1); t = { v, peds: [p], t: totalesDe([p]) }; viajes.push(t);
      }
      const ult = viajes[viajes.length - 1];                                   // repartir el último viaje si cabe en los demás
      if (viajes.length > 1 && ult.peds.every(p => viajes.slice(0, -1).some(x => entra(x, p)))) {
        for (const p of ult.peds) { const x = viajes.slice(0, -1).find(x => entra(x, p)); x.peds.push(p); x.t = totalesDe(x.peds); }
        viajes.pop(); libres.push(ult.v); libres.sort((a, b) => maximoDe(b) - maximoDe(a));
      }
    }
    for (const t of viajes) {                                       // cada viaje en el vehículo más pequeño que lleva su carga
      const menor = libres.filter(v => cabeCarga(v, t.t, t.peds.length === 1) && maximoDe(v) < maximoDe(t.v) && t.peds.every(p => aptoVeh(v, p))).sort((a, b) => maximoDe(a) - maximoDe(b))[0];
      if (menor) { libres.splice(libres.indexOf(menor), 1, t.v); libres.sort((a, b) => maximoDe(b) - maximoDe(a)); t.v = menor; }
    }
    if (viajes.length > 1) { const mv = pulirViajes(viajes); if (mv) optim.mov += mv; repartirMinimos(viajes); }   // sectores compactos y ningún viaje bajo su mínimo
    const nomR = zona(z).nombre.split(' ·')[0];
    // 11-dic (DGP): un pedido de capota baja sin vehículo de capota baja libre (o que no cabe en ninguno) queda en excepción
    const capExc = p => { p.estado = 'en_excepcion'; p.causa = `Capota baja (edificio con sótano): no quedó un vehículo de capota baja libre que lo lleve el ${fmtFecha(F)}. Asígnalo a mano a un panel de capota baja o difiérelo.`; pedUpd.push(p); };
    for (const p of grandes) { if (p.capota_baja) { capExc(p); continue; } p.estado = 'diferido'; p.causa = `No cabe en ningún vehículo seleccionado: ${porQueNoCabe(p)}.`; pedUpd.push(p); }
    if (sinVeh.length) {
      const fuera = totalesDe(sinVeh), usados = viajes.map(t => `${t.v.placa} B/. ${fmt(t.t.valor)} de ${fmt(maximoDe(t.v))}`).join(', ');
      const porque = `${nomR} suma B/. ${fmt(dem.valor)} en órdenes; ${viajes.length ? (viajes.length === 1 ? `su único viaje va lleno (${usados})` : `sus ${viajes.length} viajes van llenos (${usados})`) : 'no quedó ningún vehículo libre'}${reservados ? (libres.length === 1 ? ' y el vehículo que queda se reserva para otra ruta que sale hoy' : ` y los ${libres.length} vehículos que quedan se reservan para las otras rutas que salen hoy`) : ''}. Quedan fuera B/. ${fmt(fuera.valor)}`;
      for (const p of sinVeh) { if (p.capota_baja) { capExc(p); continue; } p.estado = 'diferido'; p.causa = `Sin vehículo libre: ${porque}. Activa o marca más vehículos, anéxalo a una ruta con espacio o difiérelo.`; pedUpd.push(p); }
      await DB.alerta('flota', 'alta', `${nomR}: ${sinVeh.length} pedidos sin vehículo`, porque + '.', 'ruta', ACTOR);
    }
    const preest = /^R\d+$/.test(z), nomZ = zona(z).nombre.split(' ·')[0];
    const recog = recogidasDe(z, F);
    if (recog.sinUbic.length) await DB.alerta('compras', 'media', `${nomR}: ${recog.sinUbic.length} orden(es) de compra sin ubicación del proveedor`, `${recog.sinUbic.map(c => c.numero + ' · ' + (c.proveedor || '')).join('; ')}. Fija la ubicación del proveedor en «Órdenes de compra por recoger» para que entren en la ruta.`, 'ruta', ACTOR);
    viajes.unshift(...preViajes.filter(x => x.zona === z));   // 11-dic: el viaje dedicado (Isuzu/Forthing) va primero en su ruta
    viajes.forEach((t, k) => {
      const cand = t.v;
      const r = { id: DB.uuid(), codigo: codigoViaje(z, F, S.rutas.filter(r => r.estado !== 'simulada' || idsCons.has(r.id)), nuevas), fecha: F, vehiculo_id: cand.id, conductor: cand.conductor, ayudante: cand.ayudante, zona_codigo: z, bodega_codigo: (S.bodega || {}).codigo || 'VA', estado: 'simulada', version: 1, cambios: 0, valor: 0, valor_neto: 0, peso_kg: 0, volumen_m3: 0, cajas: 0, posiciones: 0, limite: viajes.length > 1 ? 'capacidad por monto: la ruta se reparte en ' + viajes.length + ' viajes' : null, hora_salida: R('hora_salida').valor || '07:00', color: preest && zona(z).color ? zona(z).color : cand.color, color_nombre: preest ? nomZ + (viajes.length > 1 ? ` · Camión ${k + 1} de ${viajes.length} · ${cand.placa || ''}${cand.nombre ? ' (' + cand.nombre + ')' : ''}` : '') : (cand.color_nombre || ''), minimo: minimoDe(cand) }; // rutas preestablecidas: color de su etiqueta en Zoho
      r._ped = t.peds; if (k === 0 && recog.listas.length) r._serv = recog.listas;   // recogidas de órdenes de compra: primer viaje de la ruta
      for (const p of t.peds) { Object.assign(r, { valor: r.valor + +p.valor, valor_neto: cts(r.valor_neto + neto(p)) / 100, peso_kg: r.peso_kg + +p.peso_kg, volumen_m3: r.volumen_m3 + +p.volumen_m3, cajas: r.cajas + +p.cajas }); p.estado = 'planificado'; p.ruta_id = r.id; p.causa = null; pedUpd.push(p); }
      r.bajo_minimo = cts(r.valor) < cts(r.minimo); nuevas.push(r);
    });
    if (viajes.length > 1) await DB.audit('rutas', 'regla_capacidad_monto', `${nomZ}: B/. ${fmt(dem.valor)} no caben en un vehículo libre · ${viajes.length} viajes (${viajes.map(t => t.v.placa + ' B/. ' + fmt(t.t.valor) + '/' + fmt(maximoDe(t.v))).join(', ')})`, 'motor de reglas', true);
  }
  // Órdenes de compra de una ruta que sale hoy pero no tiene viaje (sin pedidos de clientes o sin vehículo): avisar, no se pierden
  { const zHoy = new Set(nuevas.map(r => r.zona_codigo)); const saleHoy = zc => saleDia(zona(zc), F);
    const sinViaje = (S.compras || []).filter(c => c.estado === 'pendiente' && c.zona_codigo && !zHoy.has(c.zona_codigo) && saleHoy(c.zona_codigo) && (!c.fecha_entrega || c.fecha_entrega <= F));
    if (sinViaje.length) await DB.alerta('compras', 'media', `${sinViaje.length} orden(es) de compra sin viaje el ${fechaLarga(F)}`, `Su ruta sale hoy pero no tiene viaje (sin pedidos de clientes o sin vehículo libre): ${sinViaje.map(c => `${c.numero} ${c.proveedor || ''} (${(zona(c.zona_codigo).nombre || c.zona_codigo).split(' ·')[0]})`).join('; ')}. Quedan pendientes para el siguiente viaje de su ruta, o agrégalas a mano como recogida.`, 'ruta', ACTOR); }
  for (const r of nuevas) await secuenciar(r);
  for (const r of nuevas) { const paradas = r._stops; const { _ped, _stops, _serv, _km0, _km1, ...row } = r; await DB.insert('rutas', [row]); await DB.insert('paradas', paradas.map(s => Object.assign({ ruta_id: r.id }, s))); }
  await actualizarEnLote('pedidos', pedUpd.map(p => ({ id: p.id, estado: p.estado, causa: p.causa, ruta_id: p.ruta_id || null, ...(p.fijado ? { fijado: false } : {}) })));   // 10-dic (F1): lo que reparte el motor no queda fijado
  for (const r of nuevas.filter(x => x.bajo_minimo)) { const v = veh(r.vehiculo_id); const sug = sugerenciaAnexo(r, nuevas); await DB.alerta('minimo_ruta', 'media', `${r.codigo} · ${v.placa}: venta B/. ${fmt(r.valor)} bajo el mínimo de B/. ${fmt(r.minimo)} (${tipoVeh(v.tipo)})`, `Falta B/. ${fmt(r.minimo - r.valor)} y no hay más órdenes de su ruta que pasarle. Agrégalo a otro camión o márcalo para que salga igualmente. ${sug ? 'Sugerencia: anexar a ' + sug + '. ' : ''}Al publicar se notifica a los dueños de las cuentas de la ruta y al gerente comercial (K6).`, 'ruta', 'Gerente comercial'); }
  await DB.audit('rutas', 'propuesta', `Propuesta del motor: ${nuevas.length} rutas con ${S.vehiculos.filter(usarEnPlan).length} vehículos seleccionados, ${nuevas.reduce((s, r) => s + r._ped.length, 0)} entregas · límite por monto máximo de cada vehículo · ${nuevas.filter(r => r.bajo_minimo).length} bajo el mínimo de venta`, 'motor de rutas', true);
  { const k0 = nuevas.reduce((s, r) => s + (+r._km0 || 0), 0), k1 = nuevas.reduce((s, r) => s + (+r._km1 || 0), 0);
    const txt = `Optimización: ${optim.mov ? `${optim.mov} paquete(s) reasignados al camión con destino más cercano; ` : ''}orden de paradas ${k0 - k1 > 0.5 ? `acortado ${f1(k0 - k1)} km en línea recta (${f1(k0)} → ${f1(k1)})` : 'ya era el más corto'}`;
    const fzT = nuevas.map(r => ({ r, fz: fueraDeZona(r._stops || [], S.bodega || {}) })).filter(x => x.fz.length);
    if (fzT.length) await DB.alerta('ruta', 'alta', `${fzT.reduce((t, x) => t + x.fz.length, 0)} destino(s) fuera de zona: +${fzT.reduce((t, x) => t + x.fz.reduce((a, y) => a + y.km, 0), 0)} km`, fzT.map(x => `${x.r.codigo}: ${x.fz.map(y => `${[...new Set(y.paradas.map(q => (cli(q.cliente_id) || {}).nombre || 'parada'))].join(', ')} (+${y.km} km)`).join('; ')}`).join(' · ').slice(0, 900) + '. Revisa su ubicación o su ruta en Zoho.', 'ruta', ACTOR);
    await DB.audit('rutas', 'optimizacion', `${fmtFecha(F)} · ${nuevas.length} viajes · ${txt}`, ACTOR, true);
    $('plan-msg').innerHTML = `<div class="note">${esc(txt)}.</div>`; }
  if (typeof planDiaRegistrar === 'function') await planDiaRegistrar(F);   // 10-dic (F5): el día queda con plan en borrador
  toast(`Propuesta: ${nuevas.length} rutas`); await loadAll(); render();
  if (nuevas.length) simAbrir(true);                                 // simulación animada del llenado de cada camión
}
function sugerenciaAnexo(r, rutas) { const v = veh(r.vehiculo_id); const peds = (r._ped || S.pedidos.filter(p => p.ruta_id === r.id)); const t = totalesDe(peds); const op = (rutas || S.rutas).filter(o => o.id !== r.id && !['liberada', 'en_ruta', 'cerrada', 'conciliada'].includes(o.estado) && o.fecha === r.fecha && (o.zona_codigo || '') === (r.zona_codigo || '')).map(o => ({ o, w: veh(o.vehiculo_id) })).filter(({ o, w }) => w && cts(monto(o)) + cts(t.valor) <= cts(maximoDe(w))); if (!op.length) return null; op.sort((a, b) => (a.o.zona_codigo === r.zona_codigo ? 0 : 1) - (b.o.zona_codigo === r.zona_codigo ? 0 : 1)); return `${op[0].o.codigo} (${op[0].w.placa}, tiene espacio)`; void v; }
async function secuenciar(r) {
  const B = S.bodega; let cur = { lat: +B.lat, lng: +B.lng }, t = tmin(r.hora_salida || '07:00'), rest = r._ped.slice().concat((r._serv || []).map(sv => ({ _serv: sv, prioridad: sv.prioridad || (/URGENTE/.test(sv.notas || '') ? 1 : 0) }))), stops = [];
  const dstS = p => p._serv ? { id: p._serv.cliente_id, lat: p._serv.lat != null ? +p._serv.lat : +B.lat, lng: p._serv.lng != null ? +p._serv.lng : +B.lng, tiempo_servicio_min: +p._serv.duracion_min || 30 } : dst(p);   // paradas de servicio (sin factura) se secuencian con las entregas
  const vel = +R('velocidad_media_kmh').valor || 24, tol = +R('ventana_tolerancia').minutos || 15, alm = R('almuerzo');
  const pick = () => { rest.sort((a, b) => { const ca = dstS(a), cb = dstS(b); const lim = (c, p) => c.ventana_inicio && tmin(c.ventana_inicio) > t + 60 ? 1e5 : c.ventana_fin ? tmin(c.ventana_fin) : +p.prioridad === 1 ? 600 : 9999; // urgente sin ventana = antes de las 10:00, sin romper ventanas estrictas
    const wa = lim(ca, a), wb = lim(cb, b); if (Math.abs(wa - wb) > 90) return wa - wb; return GEO.km(cur, ca) - GEO.km(cur, cb); }); return rest.shift(); };
  const legMin = [];   // minutos estimados de cada tramo, por si OSRM no responde
  // 7-dic: paradas sin factura sin coordenadas (p. ej. cobro a un cliente sin ubicación) no se secuencian: van al final
  const sinCoord = rest.filter(p => p._serv && (p._serv.lat == null || p._serv.lng == null)); rest = rest.filter(p => !sinCoord.includes(p));
  // 8-dic (Miguel): orden óptimo. 1) vecino más cercano respetando ventanas y urgentes (como antes); 2) mejora 2-opt: invierte
  // tramos si acorta los km sin dejar más paradas fuera de ventana ni urgentes tarde. Luego se arma el horario con ese orden.
  // 10-dic-2026 (Configuración de rutas): con orden_manual se conserva el orden que puso el usuario; los paquetes nuevos se
  // insertan después donde menos km agregan (sin 2-opt, para no deshacer lo que se ordenó a mano).
  const man = r.orden_manual ? (r._ordenManual || ordenGuardado(r)) : null, clave = p => p._serv ? 's:' + p._serv.id : 'p:' + p.id;
  let nuevosMan = [];
  if (man) { const pos = new Map(man.map((x, i) => [x, i])); nuevosMan = rest.filter(p => !pos.has(clave(p))); rest = rest.filter(p => pos.has(clave(p))).sort((a, b) => pos.get(clave(a)) - pos.get(clave(b))); }
  const t0 = t, orden = man ? rest.splice(0) : []; while (rest.length) { const p = pick(); const c = dstS(p); const d = GEO.kmVia(cur, c); t += d / vel * 60; if (c.ventana_inicio && t < tmin(c.ventana_inicio)) t = tmin(c.ventana_inicio); t += c.tiempo_servicio_min || (p._serv ? 30 : 15); cur = c; orden.push(p); }
  const evalO = o => { let km = 0, v = 0, tt = t0, at = { lat: +B.lat, lng: +B.lng }; for (const p of o) { const c = dstS(p); const d = kmGeo(at, { lat: +c.lat, lng: +c.lng }); km += d; tt += d * 1.35 / vel * 60; if (c.ventana_inicio && tt < tmin(c.ventana_inicio)) tt = tmin(c.ventana_inicio); if (c.ventana_fin && tt > tmin(c.ventana_fin) + tol) v++; if (+p.prioridad === 1 && !c.ventana_fin && tt > 600) v++; tt += c.tiempo_servicio_min || (p._serv ? 30 : 15); at = { lat: +c.lat, lng: +c.lng }; } return { km: km + kmGeo(at, { lat: +B.lat, lng: +B.lng }), v }; };
  for (const p of nuevosMan) { let mejor = 0, km = Infinity; for (let i = 0; i <= orden.length; i++) { const e = evalO(orden.slice(0, i).concat([p], orden.slice(i))).km; if (e < km) { km = e; mejor = i; } } orden.splice(mejor, 0, p); }
  let best = evalO(orden); const km0 = best.km;
  for (let pas = 0, mejora = true; !man && mejora && pas < 40 && orden.length > 3; pas++) { mejora = false;
    for (let i = 0; i < orden.length - 1; i++) for (let j = i + 1; j < orden.length; j++) { const o2 = orden.slice(0, i).concat(orden.slice(i, j + 1).reverse(), orden.slice(j + 1)); const e = evalO(o2); if (e.v <= best.v && e.km < best.km - 0.05) { orden.splice(0, orden.length, ...o2); best = e; mejora = true; } } }
  for (const [k, v] of [['_km0', km0], ['_km1', best.km]]) Object.defineProperty(r, k, { value: v, enumerable: false, writable: true, configurable: true });   // no se guardan en la base
  cur = { lat: +B.lat, lng: +B.lng }; t = t0;
  for (const p of orden) {
    const c = dstS(p); const d = GEO.kmVia(cur, c); legMin.push(d / vel * 60); t += d / vel * 60; let espera = 0;
    if (c.ventana_inicio && t < tmin(c.ventana_inicio)) { espera = tmin(c.ventana_inicio) - t; t = tmin(c.ventana_inicio); }
    const fuera = c.ventana_fin && t > tmin(c.ventana_fin) + tol;
    if (p._serv) { stops.push({ tipo: 'servicio', compra_id: p._serv.compra_id || null, subtipo: p._serv.subtipo || 'servicio', referencia: p._serv.referencia || null, lugar: p._serv.lugar || null, detalle: p._serv.detalle || null, pedido_id: null, cliente_id: p._serv.cliente_id || null, lat: p._serv.lat != null ? +c.lat : null, lng: p._serv.lng != null ? +c.lng : null, eta: hhmm(t), duracion_min: c.tiempo_servicio_min, km_tramo: +d.toFixed(2), estado: 'pendiente', notas: p._serv.notas }); t += c.tiempo_servicio_min; cur = c; continue; }
    stops.push({ tipo: 'entrega', pedido_id: p.id, cliente_id: c.id, lat: +c.lat, lng: +c.lng, eta: hhmm(t), ventana_inicio: c.ventana_inicio, ventana_fin: c.ventana_fin, duracion_min: c.tiempo_servicio_min || 15, km_tramo: +d.toFixed(2), estado: 'pendiente', notas: (+p.prioridad === 1 ? 'URGENTE. ' : '') + (espera > 1 ? `Espera ${Math.round(espera)} min por ventana. ` : '') + (fuera ? 'FUERA DE VENTANA' : '') });
    t += c.tiempo_servicio_min || 15; cur = c;
  }
  const back = GEO.kmVia(cur, B); legMin.push(back / vel * 60);
  let kmt = stops.reduce((s, x) => s + x.km_tramo, 0) + back;
  const pts = [{ lat: +B.lat, lng: +B.lng }, ...stops.map(s => ({ lat: s.lat, lng: s.lng })), { lat: +B.lat, lng: +B.lng }];
  const rt = stops.length ? await GEO.route(pts) : null;
  if (rt) { r.geometria = rt.coords.filter((_, i) => i % 2 === 0); kmt = rt.km; stops.forEach((s, i) => { s.km_tramo = +rt.legs[i].km.toFixed(2); }); }
  else r.geometria = null;
  const leg = i => rt ? rt.legs[i].min * 1.15 : legMin[i];
  /* 4-dic-2026: el almuerzo se coloca sobre el horario FINAL (con los tiempos reales de OSRM) y empieza entre «desde» (12:00)
     y «hasta» menos su duración (12:45 con 13:30 y 45 min). Antes se colocaba con la estimación y, al recalcular con OSRM,
     quedaba a las 9:33. Si un tramo cruza las 12:00, se almuerza en el camino. Si la ruta termina antes de las 12:00, no hay. */
  const aDur = +(alm && alm.duracion_min) || 45, aIni = tmin((alm && alm.desde) || '12:00'), aFin = Math.max(aIni, tmin((alm && alm.hasta) || '13:30') - aDur);
  let lunch = !alm || alm.activo === false, tt = tmin(r.hora_salida || '07:00'), pos = { lat: +B.lat, lng: +B.lng }; const out = [];
  const almorzar = (ini, lugar, nota) => { out.push({ tipo: 'almuerzo', lat: lugar.lat, lng: lugar.lng, eta: hhmm(ini), duracion_min: aDur, km_tramo: 0, estado: 'pendiente', notas: nota }); lunch = true; };
  const tramo = (i, dest, nombre) => {   // recorre el tramo i hacia «dest»; almuerza antes o en el camino si toca
    const L = leg(i);
    if (!lunch && tt >= aIni) { almorzar(tt, pos, tt > aFin ? 'Almuerzo del equipo (la parada anterior terminó tarde)' : 'Almuerzo del equipo'); tt += aDur; }
    else if (!lunch && tt + L > aIni) { const f = L > 0 ? (aIni - tt) / L : 0; almorzar(aIni, { lat: +(pos.lat + (dest.lat - pos.lat) * f).toFixed(6), lng: +(pos.lng + (dest.lng - pos.lng) * f).toFixed(6) }, `Almuerzo del equipo en el camino${nombre ? ' hacia ' + nombre : ''}`); tt += aDur; }
    tt += L;
  };
  stops.forEach((s, i) => {
    tramo(i, s, s.cliente_id ? ((cli(s.cliente_id) || {}).nombre || '') : (s.lugar || ''));
    if (s.ventana_inicio && tt < tmin(s.ventana_inicio)) tt = tmin(s.ventana_inicio);
    // 7-dic: varias facturas del mismo cliente en el mismo punto son UNA visita: todas con la hora de llegada de la primera
    // (el tiempo de descarga de cada factura se sigue sumando para la parada siguiente).
    const prev = out[out.length - 1]; const misma = prev && prev.tipo === 'entrega' && s.tipo === 'entrega' && prev.cliente_id && prev.cliente_id === s.cliente_id && +prev.lat === +s.lat && +prev.lng === +s.lng;
    s.eta = misma ? prev.eta : hhmm(tt); tt += s.duracion_min; out.push(s); pos = { lat: s.lat, lng: s.lng };
  });
  if (stops.length) tramo(stops.length, { lat: +B.lat, lng: +B.lng }, 'la bodega');
  t = tt;
  sinCoord.forEach(p => { const v = p._serv; out.push({ tipo: 'servicio', compra_id: v.compra_id || null, subtipo: v.subtipo || 'servicio', referencia: v.referencia || null, lugar: v.lugar || null, detalle: v.detalle || null, pedido_id: null, cliente_id: v.cliente_id || null, lat: null, lng: null, eta: null, duracion_min: +v.duracion_min || 10, km_tramo: 0, estado: 'pendiente', notas: v.notas || null }); });
  r._stops = out.map((s, i) => Object.assign({ secuencia: i + 1 }, s)); r.km_plan = +kmt.toFixed(1); r.hora_fin_prevista = hhmm(t);
}
/* 10-dic-2026: orden de las paradas guardado (entregas por paquete y servicios por su parada), para respetar orden_manual */
const ordenGuardado = r => S.paradas.filter(x => x.ruta_id === r.id && x.tipo !== 'almuerzo').sort((a, b) => a.secuencia - b.secuencia).map(x => x.tipo === 'servicio' ? 's:' + x.id : 'p:' + x.pedido_id);
/* B8: una ruta planificada cambia hasta 7 veces al día (urgencias, anexo de clientes). Mover/anexar re-secuencia, versiona y avisa. */
const editable = r => r && !['liberada', 'en_ruta', 'cerrada', 'conciliada'].includes(r.estado);
async function rehacerRuta(r, motivo) {
  const peds = S.pedidos.filter(p => p.ruta_id === r.id);
  if (!peds.length && !S.paradas.some(x => x.ruta_id === r.id && x.tipo === 'servicio')) { await DB.remove('paquetes', { ruta_id: r.id }); const man = S.manifiestos.find(m => m.ruta_id === r.id); if (man) { await DB.remove('manifiesto_lineas', { manifiesto_id: man.id }); await DB.remove('manifiestos', { id: man.id }); } await DB.remove('paradas', { ruta_id: r.id }); await DB.remove('rutas', { id: r.id }); await DB.audit('rutas', 'ruta_eliminada', `${r.codigo} quedó sin pedidos y se eliminó · ${motivo}`, ACTOR, false, r.id); return; }
  r._serv = r._serv || S.paradas.filter(x => x.ruta_id === r.id && x.tipo === 'servicio');   // las paradas de servicio no se pierden al rehacer
  const v = veh(r.vehiculo_id); const t = totalesDe(peds); Object.assign(r, t); r._ped = peds; r.minimo = minimoDe(v); r.bajo_minimo = cts(r.valor) < cts(r.minimo); if (!r.bajo_minimo && r.minimo_aceptado_por) { r.minimo_aceptado_por = null; r.minimo_aceptado_at = null; }
  r.limite = cts(t.valor) > cts(maximoDe(v)) ? `excede el monto máximo (B/. ${fmt(t.valor)} de ${fmt(maximoDe(v))})` : null;
  await secuenciar(r); await DB.remove('paradas', { ruta_id: r.id }); await DB.insert('paradas', r._stops.map(s => Object.assign({ ruta_id: r.id }, s)));
  const pub = r.estado !== 'simulada'; if (pub) { r.version = (+r.version || 1) + 1; r.cambios = (+r.cambios || 0) + 1; }
  const { _ped, _stops, _serv, _km0, _km1, ...row } = r; await DB.update('rutas', { id: r.id }, row);
  if (pub) await generarDocsRuta(r, true);
}
async function moverPedido(pedId, destId, motivo = 'reorganización', forzar = false, otraRuta = false) {
  if (!exige('planificar')) return;
  const p = S.pedidos.find(x => x.id === pedId); const dest = S.rutas.find(r => r.id === destId); const orig = S.rutas.find(r => r.id === p.ruta_id);
  if (!dest || !editable(dest)) { toast('La ruta destino ya salió o no existe'); return; }
  if (orig && !editable(orig)) { toast('La ruta origen ya fue liberada'); return; }
  // 4-dic-2026: una factura que ya va en un camión solo pasa a otro camión de su misma ruta y del mismo día
  if (!orig && !otraRuta && zonaPed(p) && dest.zona_codigo !== zonaPed(p)) { toast(`${p.numero_factura || p.numero_so} es de ${((zona(zonaPed(p)) || {}).nombre || zonaPed(p)).split(' ·')[0]}: solo se puede agregar a un camión de su ruta.`); return; }
  if (orig && otraRuta && dest.fecha !== orig.fecha) { toast('Solo se pasa a un camión del mismo día. Para otro día, usa «Diferir a otra fecha».'); return; }
  if (orig && !otraRuta && !mismosCamiones(orig).some(o => o.id === dest.id)) { toast(`${p.numero_factura || p.numero_so} solo se puede pasar a otro camión de ${((zona(orig.zona_codigo) || {}).nombre || 'su ruta').split(' ·')[0]} del ${fmtFecha(orig.fecha)}. Para otro día, usa «Diferir a otra fecha».`); return; }
  const w = veh(dest.vehiculo_id); const ok = cabe(dest, w, p); const f = Object.keys(ok).find(k => !ok[k]);
  if (f && !forzar) { toast(`No cabe en ${dest.codigo}: supera ${QN[f]} de ${w.placa} (B/. ${fmt(monto(dest) + monto(p))} de ${fmt(maximoDe(w))})`); return; }
  // 10-dic (F1): lo que se mueve a mano queda fijado: rehacer la propuesta no lo vuelve a repartir
  const fij = { fijado: true, fijado_por: ACTOR, fijado_en: new Date().toISOString() };
  await DB.update('pedidos', { id: p.id }, { ruta_id: dest.id, estado: 'planificado', causa: `Anexado a ${dest.codigo} (${motivo})`, ...fij }); Object.assign(p, { ruta_id: dest.id, estado: 'planificado' }, fij);
  if (orig) await rehacerRuta(orig, motivo); await rehacerRuta(dest, motivo);
  const max = +R('cambios_ruta').maximo_dia || 7;
  for (const r of [orig, dest].filter(Boolean)) {
    if (r.estado !== 'simulada' && S.rutas.some(x => x.id === r.id)) {
      await DB.notificar('telegram', r.conductor, 'conductor', `${r.codigo} cambió (v${r.version})`, `${r.codigo} v${r.version}: ${p.numero_factura || p.numero_so} (${cli(p.cliente_id).nombre}) ${orig && r.id === orig.id ? `sale de tu ruta: retirar su mercancía del área ${orig.color_nombre} y pasarla al área ${dest.color_nombre}` : `entra a tu ruta: reimprimir su paquete con color ${dest.color_nombre}`}.`, 'cambio de ruta (B8)', r.id);
      if (+r.cambios >= max) await DB.alerta('cambios', 'media', `${r.codigo}: ${r.cambios} cambios hoy`, `Supera los ${max} cambios esperados por día (B8). Revisar planificación.`, 'ruta', 'Gerente de operaciones');
    }
  }
  await DB.audit('pedidos', 'reasignacion', `${p.numero_so} ${orig ? orig.codigo + ' → ' : 'anexado a '}${dest.codigo} · motivo: ${motivo}`, ACTOR, false, p.id);
  if (dest.estado !== 'simulada' && typeof mdAvisarAdicional === 'function') await mdAvisarAdicional(dest.id, p.numero_factura || p.numero_so);   // 3-dic: manifiesto adicional
  toast(`${p.numero_factura || p.numero_so} → ${dest.codigo}`); await loadAll(); render();
}
/* 4-dic-2026: anexar un pedido sin camión a un camión de su ruta. Si no cabe (camión lleno o la orden sola supera cualquier
   máximo), se pide consentimiento explícito con motivo; queda a nombre de quien lo autoriza en la auditoría. */
async function anexarConsentido(pedId, destId, motivo, otraRuta = false) {
  if (!exige('planificar')) return;
  const p = S.pedidos.find(x => x.id === pedId), dest = S.rutas.find(r => r.id === destId); if (!p || !dest) return;
  const w = veh(dest.vehiculo_id) || {}; if (cabe(dest, w, p).valor) return moverPedido(pedId, destId, motivo, false, otraRuta);
  // 7-dic (Miguel): también al CAMBIAR de camión en Planificación. Las reglas de ruta y día se comprueban antes de pedir la autorización.
  const orig = p.ruta_id ? S.rutas.find(r => r.id === p.ruta_id) : null;
  if (!otraRuta && orig && !mismosCamiones(orig).some(o => o.id === dest.id)) return moverPedido(pedId, destId, motivo);
  if (!otraRuta && !orig && zonaPed(p) && dest.zona_codigo !== zonaPed(p)) return moverPedido(pedId, destId, motivo);
  const fac = p.numero_factura || p.numero_so, total = monto(dest) + monto(p), max = maximoDe(w), exceso = total - max;
  modal(`<h2>${orig ? 'Cambiar de camión' : 'Agregar'} por encima del máximo</h2>${orig ? `<p class="mini">${esc(fac)} pasa de ${esc(orig.codigo)} a ${esc(dest.codigo)}.</p>` : ''}
    <div class="alert warn" style="margin:8px 0"><span class="dot"></span><div><b>${esc(fac)} · B/. ${fmt(monto(p))} no cabe en ${esc(dest.codigo)} (${esc(w.placa || '')})</b><div class="mini">El camión quedaría con B/. ${fmt(total)} de un máximo de B/. ${fmt(max)}: se pasa por B/. ${fmt(exceso)}.${monto(p) > max ? ' La orden sola ya supera el máximo del camión.' : ''} Confirma que la carga física cabe.</div></div></div>
    <label class="f">Motivo *<input id="cs-nota" maxlength="200" placeholder="Ej.: es material liviano, cabe en el camión"></label>
    <label class="mini" style="display:block;margin-top:8px"><input type="checkbox" id="cs-ok"> Autorizo cargar ${esc(w.placa || 'el camión')} por encima de su monto máximo (queda a mi nombre en la auditoría)</label>
    <div class="form-err" id="cs-err" hidden></div>
    <div class="row" style="justify-content:flex-end;margin-top:12px"><button class="btn sec" data-accion="cerrar-render">Cancelar</button><button class="btn" id="cs-go">${orig ? 'Cambiar' : 'Agregar'}</button></div>`);
  $('cs-go').onclick = async () => {
    const nota = $('cs-nota').value.trim(); if (nota.length < 3) return formError('cs-err', 'Escribe el motivo.', 'cs-nota');
    if (!$('cs-ok').checked) return formError('cs-err', 'Marca la autorización para cargar por encima del máximo.', 'cs-ok');
    $('cs-go').disabled = true; closeModal();
    await DB.audit('rutas', 'capacidad_consentida', `${fac} (${p.numero_so}) a ${dest.codigo} ${w.placa || ''}: B/. ${fmt(total)} de un máximo de B/. ${fmt(max)} (exceso B/. ${fmt(exceso)}) · autorizó ${ACTOR} · motivo: ${nota}`, ACTOR, false, dest.id);
    await moverPedido(pedId, destId, `${motivo} · por encima del máximo con consentimiento de ${ACTOR}: ${nota}`, true, otraRuta);
  };
}
async function anexarRuta(origId, destId, nota = null) {
  if (!exige('planificar')) return;
  const orig = S.rutas.find(r => r.id === origId), dest = S.rutas.find(r => r.id === destId); if (!orig || !dest) return;
  if (!mismosCamiones(orig).some(o => o.id === dest.id)) { toast(`${orig.codigo} solo se puede agregar a otro camión de su ruta del mismo día.`); return; }   /* 4-dic-2026 */
  const peds = S.pedidos.filter(p => p.ruta_id === orig.id); const w = veh(dest.vehiculo_id) || {}; const t = totalesDe(peds);
  // 7-dic (Miguel): si el camión destino se pasa del máximo, se pide autorización con motivo (como al cambiar un paquete)
  if (cts(monto(dest)) + cts(t.valor) > cts(maximoDe(w)) && !nota) {
    const total = monto(dest) + t.valor, max = maximoDe(w), exceso = total - max;
    modal(`<h2>Agregar el viaje por encima del máximo</h2>
      <div class="alert warn" style="margin:8px 0"><span class="dot"></span><div><b>${esc(orig.codigo)} (${peds.length} ${peds.length === 1 ? 'paquete' : 'paquetes'} · B/. ${fmt(t.valor)}) no cabe en ${esc(dest.codigo)} (${esc(w.placa || '')})</b><div class="mini">El camión quedaría con B/. ${fmt(total)} de un máximo de B/. ${fmt(max)}: se pasa por B/. ${fmt(exceso)}. Confirma que la carga física cabe.</div></div></div>
      <label class="f">Motivo *<input id="cs-nota" maxlength="200" placeholder="Ej.: carga liviana, cabe en el camión"></label>
      <label class="mini" style="display:block;margin-top:8px"><input type="checkbox" id="cs-ok"> Autorizo cargar ${esc(w.placa || 'el camión')} por encima de su monto máximo (queda a mi nombre en la auditoría)</label>
      <div class="form-err" id="cs-err" hidden></div>
      <div class="row" style="justify-content:flex-end;margin-top:12px"><button class="btn sec" data-accion="cerrar-render">Cancelar</button><button class="btn" id="cs-go">Agregar</button></div>`);
    $('cs-go').onclick = async () => {
      const n = $('cs-nota').value.trim(); if (n.length < 3) return formError('cs-err', 'Escribe el motivo.', 'cs-nota');
      if (!$('cs-ok').checked) return formError('cs-err', 'Marca la autorización para cargar por encima del máximo.', 'cs-ok');
      $('cs-go').disabled = true; closeModal();
      await DB.audit('rutas', 'capacidad_consentida', `Viaje ${orig.codigo} (${peds.length} paquetes, B/. ${fmt(t.valor)}) a ${dest.codigo} ${w.placa || ''}: B/. ${fmt(total)} de un máximo de B/. ${fmt(max)} (exceso B/. ${fmt(exceso)}) · autorizó ${ACTOR} · motivo: ${n}`, ACTOR, false, dest.id);
      await anexarRuta(origId, destId, n);
    };
    return;
  }
  for (const p of peds) await DB.update('pedidos', { id: p.id }, { ruta_id: dest.id, causa: `Anexado desde ${orig.codigo} (ruta bajo mínimo)${nota ? ` · por encima del máximo con autorización de ${ACTOR}: ${nota}` : ''}`, fijado: true, fijado_por: ACTOR, fijado_en: new Date().toISOString() });   // 10-dic (F1)
  await loadAll(); const o2 = S.rutas.find(r => r.id === origId), d2 = S.rutas.find(r => r.id === destId); await rehacerRuta(o2, 'anexo de ruta bajo mínimo'); await rehacerRuta(d2, 'anexo de ruta bajo mínimo');
  if (dest.estado !== 'simulada' && typeof mdAvisarAdicional === 'function') await mdAvisarAdicional(dest.id, peds.map(p => p.numero_factura || p.numero_so).join(', '));
  await DB.remove('alertas', { tipo: 'minimo_ruta' }); await DB.audit('rutas', 'anexo', `${orig.codigo} (${peds.length} pedidos, B/. ${fmt(t.valor)}) anexada a ${dest.codigo}`, ACTOR, false, dest.id);
  toast(`${orig.codigo} anexada a ${dest.codigo}`); await loadAll(); render();
}
/* 4-dic-2026: camiones a los que se puede pasar una factura: los demás viajes editables de la MISMA ruta y el MISMO día. */
/* 10-dic-2026 (Miguel): camiones de OTRAS rutas del mismo día (cambio de ruta a mano; el paquete queda fijado) */
const camionesOtrasRutas = r => S.rutas.filter(o => o.id !== r.id && editable(o) && o.fecha === r.fecha && (o.zona_codigo || '') !== (r.zona_codigo || '')).sort((a, b) => a.codigo.localeCompare(b.codigo, 'es', { numeric: true }));
const mismosCamiones = r => S.rutas.filter(o => o.id !== r.id && editable(o) && o.fecha === r.fecha && (o.zona_codigo || '') === (r.zona_codigo || ''));
/* 4-dic-2026: un pedido sin camión (anexar, excepción, «no entra») solo va a un camión de SU ruta, del día elegido. */
const destinosDe = (p, f = planFecha()) => { const zp = zonaPed(p); return S.rutas.filter(r => editable(r) && r.fecha === f && (!zp || r.zona_codigo === zp)).sort((a, b) => a.codigo.localeCompare(b.codigo)); };
const optCamion = (r, p) => { const v = veh(r.vehiculo_id) || {}; const lleno = p && !cabe(r, v, p).valor; return `<option value="${r.id}">${esc(r.codigo)} · ${esc(v.placa || '')} ${esc(v.nombre || '')} · B/. ${fmt(monto(r))} de ${fmt(maximoDe(v))}${lleno ? ' · sin espacio' : ''}</option>`; };
/* Próximo día (después de «desde») en que sale la ruta; sin días fijos, el día siguiente. */
function proximaSalida(zc, desde) {
  const z = zona(zc) || {}; const dias = (R('rutas_por_dia').activo !== false && z.dias && z.dias.length) ? z.dias : null;
  for (let i = 1; i <= 14; i++) { const f = sumarDias(desde, i); if (!dias || dias.includes(diaIso(f))) return f; }
  return sumarDias(desde, 1);
}
/* 4-dic-2026: diferir con fecha real (antes «Diferir a mañana» no guardaba fecha y la factura volvía a entrar al rehacer la propuesta). */
async function diferir(pedId) {
  if (!exige('planificar')) return;
  const p = S.pedidos.find(x => x.id === pedId); if (!p) return;
  const r = S.rutas.find(x => x.id === p.ruta_id); if (r && !editable(r)) { toast(`${r.codigo} ya salió de bodega: la factura la devuelve el conductor como «no entregada».`); return; }
  const base = r ? r.fecha : planFecha(); const zc = zonaPed(p); const z = zona(zc) || {}; const nomZ = (z.nombre || 'su ruta').split(' ·')[0];
  const prop = proximaSalida(zc, base); const fac = p.numero_factura || p.numero_so; const c = cli(p.cliente_id) || {};
  modal(`<h2>Diferir ${esc(fac)}</h2><p class="mini" style="margin-top:0">${esc(c.nombre || '')}${r ? ` · sale de ${esc(r.codigo)} (${esc((veh(r.vehiculo_id) || {}).placa || '')})` : ''}. ${esc(nomZ)} sale ${esc(diasTxt(z.dias))}. La factura no vuelve a planificarse antes de la fecha que elijas.</p>
    <label class="f">Entregar el<input type="date" id="df-fecha" value="${prop}" min="${sumarDias(base, 1)}"></label><div id="df-hint" class="mini" style="margin-top:4px"></div>
    <label class="f" style="margin-top:8px">Motivo <span class="mini">(queda en la auditoría)</span><input id="df-nota" maxlength="200" placeholder="Ej.: el cliente pidió recibir el jueves"></label>
    <div class="form-err" id="df-err" hidden></div>
    <div class="row" style="justify-content:flex-end;margin-top:12px"><button class="btn sec" data-accion="cerrar">Cancelar</button><button class="btn" id="df-ok">Diferir</button></div>`);
  const pista = () => { const f = $('df-fecha').value; if (!f) { $('df-hint').textContent = ''; return; }
    const sale = R('rutas_por_dia').activo === false || !z.dias || !z.dias.length || z.dias.includes(diaIso(f));
    $('df-hint').innerHTML = sale ? `${esc(nomZ)} sale el ${esc(fechaLarga(f))}: entra en la planificación de ese día.` : `<b style="color:#B45309">${esc(nomZ)} no sale el ${esc(fechaLarga(f))}</b>: entrará el ${esc(fechaLarga(proximaSalida(zc, sumarDias(f, -1))))}, su siguiente salida.`; };
  $('df-fecha').oninput = pista; pista();
  $('df-ok').onclick = async () => {
    const f = $('df-fecha').value; if (!f || f <= base) return formError('df-err', `Elige una fecha posterior al ${fechaLarga(base)}.`, 'df-fecha');
    const nota = $('df-nota').value.trim(); $('df-ok').disabled = true;
    try {
      const causa = `Diferida al ${fechaLarga(f)}${r ? ` desde ${r.codigo} (${fmtFecha(r.fecha)})` : ''} por ${ACTOR}${nota ? ' · ' + nota : ''}`;
      await DB.update('pedidos', { id: p.id }, { estado: 'diferido', ruta_id: null, fecha_programada: f, causa, updated_at: new Date().toISOString() });
      // P3 (8-dic-2026): se aplica el cambio al estado local en vez de recargar todo (antes: 2 recargas completas + OSRM ≈ 10–20 s)
      Object.assign(p, { estado: 'diferido', ruta_id: null, fecha_programada: f, causa });
      if (r) { const rr = S.rutas.find(x => x.id === r.id); if (rr) await rehacerRuta(rr, `factura ${fac} diferida al ${fmtFecha(f)}`);
        if (r.estado !== 'simulada' && r.conductor) await DB.notificar('telegram', r.conductor, 'conductor', `${r.codigo}: sale ${fac}`, `${fac} (${c.nombre || ''}) ya no va en tu viaje ${r.codigo}: se entrega el ${fmtFecha(f)}. Retira su mercancía del área ${r.color_nombre || ''} y devuélvela a bodega.`, 'factura diferida', r.id); }
      await DB.audit('pedidos', 'diferido', `${fac} (${p.numero_so}) diferida al ${fmtFecha(f)}${r ? ' · sale de ' + r.codigo : ''}${nota ? ' · motivo: ' + nota : ''}`, ACTOR, false, p.id);
    } catch (e) { $('df-ok').disabled = false; return formError('df-err', 'No se pudo diferir: ' + (e.message || e)); }
    closeModal(); toast(`${fac} diferida al ${fechaLarga(f)}`); await loadAll(); render();
  };
}
/* 8-dic-2026 (Miguel): diferir varios paquetes marcados con la MISMA fecha. Misma regla que diferir(): solo viajes que no han salido,
   fecha posterior a la del viaje; cada viaje afectado se rehace una vez y su conductor recibe un solo aviso. */
async function diferirVarios(ids) {
  if (!exige('planificar')) return;
  const P = ids.map(id => S.pedidos.find(p => p.id === id)).filter(p => p && p.ruta_id);
  const rOf = p => S.rutas.find(x => x.id === p.ruta_id) || null;
  const ok = P.filter(p => editable(rOf(p))), sal = P.filter(p => !editable(rOf(p)));
  if (!ok.length) { toast('Los paquetes marcados ya salieron de bodega: los devuelve el conductor como «no entregada».'); return; }
  const base = ok.map(p => rOf(p).fecha).sort().pop();
  const zonasM = [...new Set(ok.map(zonaPed).filter(Boolean))];
  const prop = zonasM.length === 1 ? proximaSalida(zonasM[0], base) : sumarDias(base, 1);
  const lista = ok.map(p => `<li>${esc(p.numero_factura || p.numero_so)} · ${esc((cli(p.cliente_id) || {}).nombre || '')} · ${esc(rOf(p).codigo)}</li>`).join('');
  modal(`<h2>Diferir ${ok.length} ${ok.length === 1 ? 'paquete' : 'paquetes'}</h2>
    <ul class="mini" style="max-height:180px;overflow:auto;margin:4px 0 8px">${lista}</ul>${sal.length ? `<div class="mini" style="color:#B45309">${sal.length} marcado(s) ya salieron de bodega y no se difieren.</div>` : ''}
    <label class="f">Entregar el<input type="date" id="dv-fecha" value="${prop}" min="${sumarDias(base, 1)}"></label><div id="dv-hint" class="mini" style="margin-top:4px"></div>
    <label class="f" style="margin-top:8px">Motivo <span class="mini">(queda en la auditoría)</span><input id="dv-nota" maxlength="200" placeholder="Ej.: el cliente pidió recibir el jueves"></label>
    <div class="form-err" id="dv-err" hidden></div>
    <div class="row" style="justify-content:flex-end;margin-top:12px"><button class="btn sec" data-accion="cerrar">Cancelar</button><button class="btn" id="dv-ok">Diferir ${ok.length}</button></div>`);
  const pista = () => { const f = $('dv-fecha').value; if (!f) { $('dv-hint').textContent = ''; return; }
    const no = zonasM.filter(zc => { const z = zona(zc) || {}; return !(R('rutas_por_dia').activo === false || !z.dias || !z.dias.length || z.dias.includes(diaIso(f))); });
    $('dv-hint').innerHTML = no.length ? `<b style="color:#B45309">${no.map(zc => esc(((zona(zc) || {}).nombre || zc).split(' ·')[0])).join(', ')} no ${no.length > 1 ? 'salen' : 'sale'} el ${esc(fechaLarga(f))}</b>: sus paquetes entran en su siguiente salida.` : `Entran en la planificación del ${esc(fechaLarga(f))}.`; };
  $('dv-fecha').oninput = pista; pista();
  $('dv-ok').onclick = async () => {
    const f = $('dv-fecha').value; if (!f || f <= base) return formError('dv-err', `Elige una fecha posterior al ${fechaLarga(base)}.`, 'dv-fecha');
    const nota = $('dv-nota').value.trim(); $('dv-ok').disabled = true;
    try {
      const porRuta = {};
      // P3 (8-dic-2026): escrituras en paralelo y estado local; una sola recarga al final (antes: serie + 2 recargas completas)
      await Promise.all(ok.map(async p => { const r = rOf(p); const fac = p.numero_factura || p.numero_so;
        const causa = `Diferida al ${fechaLarga(f)} desde ${r.codigo} (${fmtFecha(r.fecha)}) por ${ACTOR}${nota ? ' · ' + nota : ''}`;
        await DB.update('pedidos', { id: p.id }, { estado: 'diferido', ruta_id: null, fecha_programada: f, causa, updated_at: new Date().toISOString() });
        await DB.audit('pedidos', 'diferido', `${fac} (${p.numero_so}) diferida al ${fmtFecha(f)} · sale de ${r.codigo} · en bloque (${ok.length})${nota ? ' · motivo: ' + nota : ''}`, ACTOR, false, p.id);
        (porRuta[r.id] = porRuta[r.id] || { r, facs: [] }).facs.push(fac); S.difSel.delete(p.id); Object.assign(p, { estado: 'diferido', ruta_id: null, fecha_programada: f, causa }); }));
      for (const { r, facs } of Object.values(porRuta)) { const rr = S.rutas.find(x => x.id === r.id); if (rr) await rehacerRuta(rr, `${facs.length} factura(s) diferidas al ${fmtFecha(f)}`);
        if (r.estado !== 'simulada' && r.conductor) await DB.notificar('telegram', r.conductor, 'conductor', `${r.codigo}: salen ${facs.length} factura(s)`, `${facs.join(', ')} ya no van en tu viaje ${r.codigo}: se entregan el ${fmtFecha(f)}. Retira su mercancía del área ${r.color_nombre || ''} y devuélvela a bodega.`, 'factura diferida', r.id); }
    } catch (e) { $('dv-ok').disabled = false; return formError('dv-err', 'No se pudo diferir: ' + (e.message || e)); }
    closeModal(); toast(`${ok.length} paquete(s) diferidos al ${fechaLarga(f)}`); await loadAll(); render();
  };
}
/* 10-dic-2026 (Miguel): cambiar de camión varios paquetes a la vez (mismas casillas que «Diferir seleccionados»). Misma regla que
   el cambio de uno en uno: solo a otro camión de su misma ruta y del mismo día. Si el camión destino supera su máximo en dinero,
   se pide un motivo (consentimiento) como en anexarConsentido. Escrituras en paralelo; cada camión se rehace una sola vez. */
async function cambiarVarios(ids) {
  if (!exige('planificar')) return;
  const rOf = p => S.rutas.find(x => x.id === p.ruta_id) || null;
  const P = ids.map(id => S.pedidos.find(p => p.id === id)).filter(p => p && p.ruta_id);
  const ok = P.filter(p => editable(rOf(p))), sal = P.filter(p => !editable(rOf(p)));
  if (!ok.length) { toast('Los paquetes marcados ya salieron de bodega: no se pueden cambiar de camión.'); return; }
  if (new Set(ok.map(p => rOf(p).fecha)).size > 1) { toast('Marca paquetes de un solo día: solo se cambian a un camión de ese mismo día.'); return; }
  const r0 = rOf(ok[0]); const zonasSel = new Set(ok.map(p => rOf(p).zona_codigo || ''));
  // 10-dic-2026 (Miguel): también a camiones de OTRA ruta del mismo día. Primero los de la ruta de los paquetes, luego los demás.
  const dests = S.rutas.filter(o => editable(o) && o.fecha === r0.fecha).sort((a, b) => (zonasSel.has(b.zona_codigo || '') - zonasSel.has(a.zona_codigo || '')) || a.codigo.localeCompare(b.codigo, 'es', { numeric: true }));
  // 10-dic-2026 (Miguel): también a un camión que ese día no tiene viaje (sin paquetes cargados): se crea un viaje manual de la ruta
  const libres = S.vehiculos.filter(v => v.activo !== false && maximoDe(v) > 0 && !S.rutas.some(r => r.vehiculo_id === v.id && r.fecha === r0.fecha && !CERRADAS.includes(r.estado)) && !S.rutas.some(r => r.vehiculo_id === v.id && ocupaVehiculo(r, r0.fecha))).sort((a, b) => maximoDe(b) - maximoDe(a));
  if (!dests.some(d => ok.some(p => p.ruta_id !== d.id)) && !libres.length) { toast(`No hay otro camión el ${fmtFecha(r0.fecha)} ni camiones libres.`); return; }
  const suma = L => L.reduce((t, p) => t + monto(p), 0);
  const fila = d => { const w = veh(d.vehiculo_id) || {}; const entran = ok.filter(p => p.ruta_id !== d.id); const tot = monto(d) + suma(entran), max = maximoDe(w); const pasa = max && cts(tot) > cts(max);
    return `<label class="opt-cam" style="display:flex;gap:10px;align-items:center;padding:8px 10px;border:1px solid var(--line);border-radius:10px;margin-bottom:6px;cursor:pointer"><input type="radio" name="cv-dest" value="${d.id}" ${entran.length ? '' : 'disabled'}>
      <div style="flex:1"><b>${esc(d.codigo)}</b> · ${esc(w.nombre || w.placa || '')}${d.conductor ? ' · ' + esc(d.conductor) : ''} ${rpill(d.estado)}
      <div class="mini">${zonasSel.has(d.zona_codigo || '') ? '' : `<b>Otra ruta: ${esc(((zona(d.zona_codigo) || {}).nombre || d.zona_codigo || '').split(' ·')[0])}</b> · `}${entran.length ? `Recibe ${entran.length} · queda en B/. ${fmt(tot)} de B/. ${fmt(max)}` : 'Ya lleva todos los marcados'}${pasa ? ' · <b style="color:#B91C1C">supera el máximo</b>' : ''}</div></div></label>`; };
  const filaLibre = v => { const tot = suma(ok), max = maximoDe(v); const pasa = max && cts(tot) > cts(max);
    return `<label style="display:flex;gap:10px;align-items:center;padding:8px 10px;border:1px dashed var(--line);border-radius:10px;margin-bottom:6px;cursor:pointer"><input type="radio" name="cv-dest" value="v:${v.id}">
      <div style="flex:1"><b>${esc(v.nombre || v.placa)}</b> · ${esc(v.placa || '')}${v.conductor ? ' · ' + esc(v.conductor) : ''} <span class="pill p-mut">Viaje nuevo</span>
      <div class="mini">Recibe ${ok.length} · queda en B/. ${fmt(tot)} de B/. ${fmt(max)}${pasa ? ' · <b style="color:#B91C1C">supera el máximo</b>' : ''}</div></div></label>`; };
  const lista = ok.map(p => `<li>${esc(p.numero_factura || p.numero_so)} · ${esc((cli(p.cliente_id) || {}).nombre || '')} · ${esc(rOf(p).codigo)} · B/. ${fmt(monto(p))}</li>`).join('');
  modal(`<h2>Cambiar ${ok.length} ${ok.length === 1 ? 'paquete' : 'paquetes'} de camión</h2>
    <p class="mini" style="margin-top:0">${[...zonasSel].map(z => esc(((zona(z) || {}).nombre || z).split(' ·')[0])).join(', ')} · ${esc(fechaLarga(r0.fecha))} · B/. ${fmt(suma(ok))} en total. Quedan fijados en el camión elegido.</p>
    <ul class="mini" style="max-height:150px;overflow:auto;margin:4px 0 8px">${lista}</ul>${sal.length ? `<div class="mini" style="color:#B45309">${sal.length} marcado(s) ya salieron de bodega y no se cambian.</div>` : ''}
    <div style="max-height:300px;overflow:auto">${dests.map(fila).join('')}${libres.length ? `<div class="mini" style="margin:8px 0 4px"><b>Camiones sin carga ese día</b> · se crea un viaje nuevo de esta ruta</div>` + libres.map(filaLibre).join('') : ''}</div>
    <label class="f" style="margin-top:8px" id="cv-nota-l">Motivo <span class="mini" id="cv-nota-req">(queda en la auditoría)</span><input id="cv-nota" maxlength="200" placeholder="Ej.: balancear la carga entre camiones"></label>
    <div class="form-err" id="cv-err" hidden></div>
    <div class="row" style="justify-content:flex-end;margin-top:12px"><button class="btn sec" data-accion="cerrar">Cancelar</button><button class="btn" id="cv-ok" disabled>Cambiar ${ok.length}</button></div>`);
  const destSel = () => { const x = document.querySelector('input[name="cv-dest"]:checked'); if (!x) return null; if (x.value.startsWith('v:')) { const v = S.vehiculos.find(y => y.id === x.value.slice(2)); return v ? { nuevo: true, v, id: '__nuevo', codigo: 'viaje nuevo', vehiculo_id: v.id, valor: 0 } : null; } return S.rutas.find(r => r.id === x.value); };
  const excede = d => { const w = veh(d.vehiculo_id) || {}; const max = maximoDe(w); return max && cts(monto(d) + suma(ok.filter(p => p.ruta_id !== d.id))) > cts(max); };
  document.querySelectorAll('input[name="cv-dest"]').forEach(x => x.onchange = () => { const d = destSel(); $('cv-ok').disabled = !d; $('cv-nota-req').innerHTML = d && excede(d) ? '<b style="color:#B91C1C">obligatorio: supera el máximo del camión, confirma que la carga física cabe</b>' : '(queda en la auditoría)'; });
  $('cv-ok').onclick = async () => {
    let d = destSel(); if (!d) return; const nota = $('cv-nota').value.trim(); const forzado = excede(d);
    if (forzado && nota.length < 3) return formError('cv-err', 'El camión supera su máximo en dinero: escribe el motivo (p. ej. la carga física cabe).', 'cv-nota');
    let mov = ok.filter(p => p.ruta_id !== d.id); if (!mov.length) return; $('cv-ok').disabled = true;
    const motivo = `cambio de camión en bloque (${mov.length})${forzado ? ` · por encima del máximo con consentimiento de ${ACTOR}` : ''}${nota ? ': ' + nota : ''}`;
    try {
      const fij = { fijado: true, fijado_por: ACTOR, fijado_en: new Date().toISOString() }; const origs = {};
      if (d.nuevo) {   // camión sin carga: viaje manual de la misma ruta y día con el primer paquete; luego entran los demás
        const p0 = mov[0], o0 = rOf(p0); (origs[o0.id] = origs[o0.id] || { r: o0, facs: [] }).facs.push(p0.numero_factura || p0.numero_so);
        const F0 = S.planFecha; S.planFecha = r0.fecha; try { await crearViajeManual(p0, d.v, r0.zona_codigo, motivo); } finally { S.planFecha = F0; }
        const nuevo = S.rutas.find(r => S.pedidos.some(x => x.id === p0.id && x.ruta_id === r.id)); if (!nuevo) throw new Error('no se creó el viaje nuevo');
        await DB.audit('pedidos', 'reasignacion', `${p0.numero_so} ${o0.codigo} → ${nuevo.codigo} (viaje nuevo) · motivo: ${motivo}`, ACTOR, false, p0.id);
        S.difSel.delete(p0.id); d = nuevo; mov = mov.slice(1).map(p => S.pedidos.find(x => x.id === p.id) || p);
      }
      await Promise.all(mov.map(async p => { const o = rOf(p); const fac = p.numero_factura || p.numero_so;
        await DB.update('pedidos', { id: p.id }, { ruta_id: d.id, estado: 'planificado', causa: `Anexado a ${d.codigo} (${motivo})`, ...fij, updated_at: new Date().toISOString() });
        await DB.audit('pedidos', 'reasignacion', `${p.numero_so} ${o.codigo} → ${d.codigo} · motivo: ${motivo}`, ACTOR, false, p.id);
        (origs[o.id] = origs[o.id] || { r: o, facs: [] }).facs.push(fac); S.difSel.delete(p.id); Object.assign(p, { ruta_id: d.id, estado: 'planificado' }, fij); }));
      for (const { r } of Object.values(origs)) { const rr = S.rutas.find(x => x.id === r.id); if (rr) await rehacerRuta(rr, motivo); }
      const dd = S.rutas.find(x => x.id === d.id); if (dd) await rehacerRuta(dd, motivo);
      const facs = mov.map(p => p.numero_factura || p.numero_so);
      for (const { r, facs: fo } of Object.values(origs)) if (r.estado !== 'simulada' && r.conductor) await DB.notificar('telegram', r.conductor, 'conductor', `${r.codigo}: salen ${fo.length} factura(s)`, `${fo.join(', ')} pasan de tu viaje ${r.codigo} a ${d.codigo}: retira su mercancía del área ${r.color_nombre || ''} y pásala al área ${d.color_nombre || ''}.`, 'cambio de ruta (B8)', r.id);
      if (d.estado !== 'simulada') { if (d.conductor) await DB.notificar('telegram', d.conductor, 'conductor', `${d.codigo}: entran ${facs.length} factura(s)`, `${facs.join(', ')} entran a tu viaje ${d.codigo}: reimprimir sus paquetes con color ${d.color_nombre || ''}.`, 'cambio de ruta (B8)', d.id);
        if (typeof mdAvisarAdicional === 'function') await mdAvisarAdicional(d.id, facs.join(', ')); }
    } catch (e) { $('cv-ok').disabled = false; return formError('cv-err', 'No se pudo cambiar de camión: ' + (e.message || e)); }
    closeModal(); toast(`${mov.length} paquete(s) → ${d.codigo}`); await loadAll(); render();
  };
}
/* 18-dic-2026: un paquete de Zoho puede llegar a planificación SIN factura (numero_factura null). Antes eso rompía la generación de
   paquetes de TODO el camión («Cannot read properties of null (reading 'replace')»). Sin factura se numera con el paquete de Zoho (P + nº de PQT). */
const numPaq = p => { const d = String((p && p.numero_factura) || '').replace(/\D/g, ''); if (d) return d; const m = /PQT-?(\d+)/i.exec(String((p && p.numero_so) || '')); return m ? 'P' + m[1] : (String((p && p.numero_so) || '').replace(/\D/g, '').slice(-8) || String((p && p.id) || '').slice(0, 8)); };
/* Manifiesto y paquetes (uno por factura, con el color de la ruta). Al cambiar la ruta se regeneran y los paquetes vuelven a "pendiente" para reimpresión. */
async function generarDocsRuta(r, reimprimir = false) {
  const ped = S.pedidos.filter(p => p.ruta_id === r.id); const m = {}; ped.forEach(p => S.lineas.filter(l => l.pedido_id === p.id).forEach(l => { m[l.sku] = m[l.sku] || { sku: l.sku, requerido: 0 }; m[l.sku].requerido += +l.cantidad_cajas; }));
  let man = S.manifiestos.find(x => x.ruta_id === r.id);
  if (!man) { man = { id: DB.uuid(), ruta_id: r.id, numero: `MF-${r.codigo.slice(2)}-${(r.fecha || hoy()).replace(/-/g, '').slice(4)}`, estado: 'pendiente', preparador: null, cargador: null, verificador: (S.personas.find(p => p.rol === 'verificador') || {}).nombre }; await DB.insert('manifiestos', [man]); }
  else { await DB.remove('manifiesto_lineas', { manifiesto_id: man.id }); await DB.update('manifiestos', { id: man.id }, { estado: 'pendiente' }); }
  await DB.insert('manifiesto_lineas', Object.values(m).map(x => ({ manifiesto_id: man.id, sku: x.sku, ubicacion: (S.articulos.find(a => a.sku === x.sku) || {}).ubicacion, requerido: x.requerido, cargado: 0 })));
  const exist = await DB.all('paquetes', { ruta_id: r.id }); const ids = new Set(ped.map(p => p.id));
  await Promise.all(exist.filter(q => !ids.has(q.pedido_id)).map(q => DB.remove('paquetes', { id: q.id })));
  // P4 (8-dic-2026): los paquetes que estaban en otra ruta se leen en UNA consulta (antes una por pedido) y se actualizan en paralelo
  const faltan = ped.filter(p => !exist.some(x => x.pedido_id === p.id)).map(p => p.id);
  const otros = faltan.length ? await DB.all('paquetes', { pedido_id: faltan }) : []; const upd = [];
  const stops = S.paradas.filter(s => s.ruta_id === r.id); const seqDe = pid => (stops.find(s => s.pedido_id === pid) || {}).secuencia || 0;
  const nuevos = [];
  for (const p of ped) {
    const q = exist.find(x => x.pedido_id === p.id) || otros.find(x => x.pedido_id === p.id);
    const base = { ruta_id: r.id, color: r.color, color_nombre: r.color_nombre };
    if (q) { if (q.ruta_id !== r.id || reimprimir && q.color !== r.color) upd.push(DB.update('paquetes', { id: q.id }, Object.assign(base, { estado: 'pendiente', impreso_at: null, en_area_at: null, lineas: null, verificado_at: null, firma_conductor: null, firma_verificador: null, firmado_at: null, books_shipment_id: null, books_registrado_at: null, nota: `Reasignado a ${r.codigo}: reimprimir` }))); }
    else nuevos.push(Object.assign(base, { pedido_id: p.id, numero: `PQ-${r.codigo.slice(2)}-${numPaq(p)}`, estado: 'pendiente', diferencias: 0, faltante_cajas: 0 }));
  }
  await Promise.all(upd); if (nuevos.length) await DB.insert('paquetes', nuevos);
  void seqDe;
}
async function aprobar(confirmado = false) {   // confirmado === true solo desde la advertencia de mínimos
  if (!exige('planificar')) return;
  const sim = S.rutas.filter(r => r.estado === 'simulada' && r.fecha === planFecha()); if (!sim.length) return;
  const pend = sim.filter(r => cts(monto(r)) < cts(+r.minimo || minimoDe(veh(r.vehiculo_id))) && !r.minimo_aceptado_por);
  if (pend.length && confirmado !== true) {
    modal(`<div class="hd"><h2>${pend.length === 1 ? 'Un viaje no llega' : pend.length + ' viajes no llegan'} al mínimo</h2></div>
      <ul class="mini">${pend.map(r => { const v = veh(r.vehiculo_id) || {}; const mn = +r.minimo || minimoDe(v); return `<li><b>${esc(r.codigo)}</b> · ${esc(v.placa || '')}: B/. ${fmt(monto(r))} de B/. ${fmt(mn)} (faltan B/. ${fmt(mn - monto(r))})</li>`; }).join('')}</ul>
      <p class="mini">Puedes cerrar y agregarlos a otro camión desde su tarjeta, o publicar ahora y que salgan igualmente (queda registrado que lo aceptaste y se avisa a los ejecutivos y al gerente comercial).</p>
      <div class="row" style="justify-content:flex-end;margin-top:12px;gap:8px"><button class="btn sec" data-accion="cerrar">Revisar antes</button><button class="btn" id="ap-igual">Publicar y que salgan igualmente</button></div>`);
    $('ap-igual').onclick = async () => { closeModal(); await aceptarBajoMinimo(pend.map(r => r.id)); await aprobar(true); };
    return;
  }
  for (const r of sim) { await DB.update('rutas', { id: r.id }, { estado: 'publicada' }); r.estado = 'publicada'; await generarDocsRuta(r); }
  await DB.remove('alertas', { tipo: 'minimo_ruta' });
  for (const r of sim.filter(x => x.bajo_minimo)) await avisarBajoMinimo(r);
  await DB.audit('rutas', 'publicacion', `${sim.length} rutas aprobadas y publicadas · manifiestos y ${S.pedidos.filter(p => sim.some(r => r.id === p.ruta_id)).length} paquetes (uno por factura) generados`, ACTOR, false);
  toast('Rutas publicadas · paquetes listos para imprimir'); await loadAll(); render(); nav('picking');
}
/* 3-dic-2026 (DGP): si un viaje no llega a su mínimo ni repartiendo las órdenes de su ruta, se advierte y el planificador
   decide: agregarlo completo a otro camión con espacio, o dejar que salga igualmente (queda registrado quién lo aceptó). */
function avisoBajoMinimo(r, v, rn, min, otras) {
  const destinos = otras.map(o => { const w = veh(o.vehiculo_id) || {}; const ok = cts(monto(o)) + cts(rn) <= cts(maximoDe(w)); return `<option value="${o.id}">${esc(o.codigo)} · ${esc(w.placa || '')} · ${ok ? `libre B/. ${fmt(maximoDe(w) - monto(o))}` : `se pasa B/. ${fmt(monto(o) + rn - maximoDe(w))} (pide autorización)`}</option>`; }).join('');   // 7-dic: con autorización
  const hayDestino = otras.some(o => cts(monto(o)) + cts(rn) <= cts(maximoDe(veh(o.vehiculo_id) || {})));
  if (r.minimo_aceptado_por) return `<div class="note" style="margin-top:8px">Sale bajo el mínimo: lo aceptó <b>${esc(r.minimo_aceptado_por)}</b>. <button class="btn xs sec" data-desacepta="${r.id}">Deshacer</button></div>`;
  return `<div class="note warn" style="margin-top:8px"><b>No llega al mínimo de B/. ${fmt(min)}</b> (lleva B/. ${fmt(rn)}, faltan B/. ${fmt(min - rn)}) y no hay más órdenes de su ruta que pasarle. Agrégalo a otro camión o deja que salga igualmente.
    <div class="row" style="margin-top:6px;gap:8px;flex-wrap:wrap">${otras.length ? `<select class="xs" data-anexr="${r.id}"><option value="">Agregar a otro camión de su ruta…</option>${destinos}</select>` : ''}<button class="btn xs sec" data-saleigual="${r.id}">Que salga igualmente</button></div>
    ${otras.length && !hayDestino ? '<div class="mini">Ningún otro camión de su ruta tiene espacio para toda esta carga: se puede agregar con autorización.</div>' : !otras.length ? '<div class="mini">Su ruta no tiene otro camión ese día.</div>' : ''}</div>`;
}
async function aceptarBajoMinimo(ids, deshacer = false) {
  if (!exige('planificar')) return;
  for (const id of ids) {
    const r = S.rutas.find(x => x.id === id); if (!r) continue; const v = veh(r.vehiculo_id) || {};
    const patch = deshacer ? { minimo_aceptado_por: null, minimo_aceptado_at: null } : { minimo_aceptado_por: ACTOR, minimo_aceptado_at: new Date().toISOString() };
    await DB.update('rutas', { id }, patch); Object.assign(r, patch);
    await DB.audit('rutas', deshacer ? 'bajo_minimo_revertido' : 'bajo_minimo_aceptado', deshacer ? `${r.codigo} · ${v.placa}: se retira la aceptación de salir bajo el mínimo` : `${r.codigo} · ${v.placa}: sale igualmente con B/. ${fmt(monto(r))} de un mínimo de B/. ${fmt(r.minimo || minimoDe(v))}`, ACTOR, false, id);
  }
  if (ids.length === 1) toast(deshacer ? 'Aceptación retirada' : 'Saldrá igualmente bajo el mínimo');
  await loadAll(); render();
}
/* K6: ruta bajo el mínimo → aviso segmentado a los dueños de las cuentas de la ruta + gerente comercial (G4). */
async function avisarBajoMinimo(r) {
  const v = veh(r.vehiculo_id); const peds = S.pedidos.filter(p => p.ruta_id === r.id); const porEj = {};
  peds.forEach(p => { const c = cli(p.cliente_id); (porEj[c.ejecutivo] = porEj[c.ejecutivo] || []).push(`${c.nombre} (${p.numero_factura || p.numero_so}, B/. ${fmt(p.valor)})`); });
  const falta = +r.minimo - monto(r);
  for (const [ej, cs] of Object.entries(porEj)) await DB.notificar('telegram', ej, 'ejecutivo', `${r.codigo} bajo el mínimo`, `La ruta ${r.codigo} (${v.placa}, ${tipoVeh(v.tipo)}) lleva B/. ${fmt(monto(r))} y el mínimo es B/. ${fmt(r.minimo)}: faltan B/. ${fmt(falta)}. Tus clientes en esta ruta: ${cs.join('; ')}. ¿Puedes sumar pedidos de la zona ${zona(r.zona_codigo).nombre}?`, 'ruta bajo mínimo (K6)', r.id);
  const gc = (S.personas.find(p => p.rol === 'gerente_comercial') || {}).nombre || 'Gerente comercial';
  await DB.notificar('telegram', gc, 'gerente_comercial', `${r.codigo} bajo el mínimo`, `${r.codigo} · ${v.placa}: B/. ${fmt(monto(r))} de B/. ${fmt(r.minimo)} (faltan ${fmt(falta)}). Ejecutivos notificados: ${Object.keys(porEj).join(', ')}.`, 'ruta bajo mínimo (K6)', r.id);
  await DB.alerta('minimo_ruta', 'media', `${r.codigo} publicada bajo el mínimo (B/. ${fmt(monto(r))} / ${fmt(r.minimo)})`, `Avisados: ${Object.keys(porEj).join(', ')} y ${gc}.`, 'ruta', gc);
}

// ===================== CARGUE =====================
/* Una ruta sale solo cuando TODOS sus paquetes están verificados, firmados por conductor y verificador y registrados en Books (pasos 5-7). */
const PQ_LISTO = ['registrado', 'en_bodega', 'entregado_gd'];
/* 18-dic-2026: además, todo pedido del viaje debe tener su paquete en ESTE viaje; si falta alguno el viaje NO está listo (antes se podía liberar con mercancía sin verificar). */
function pedidosSinPaquete(rid) { const con = new Set(S.paquetes.filter(x => x.ruta_id === rid).map(x => x.pedido_id)); return S.pedidos.filter(p => p.ruta_id === rid && !con.has(p.id)); }
function listaParaSalir(rid) { const q = S.paquetes.filter(x => x.ruta_id === rid); return q.length > 0 && q.every(x => PQ_LISTO.includes(x.estado)) && !pedidosSinPaquete(rid).length; }
async function liberar(id, opt = {}) {
  if (!(puede('manifiesto.cargar') || puede('verificar'))) return exige('verificar');
  id = id || $('m-ruta').value; const r = S.rutas.find(x => x.id === id); if (!r) return;
  if (!String(r.conductor || '').trim()) { if (opt.lote) return null; if (typeof pedirConductor === 'function') return pedirConductor(r, true); return toast(`${r.codigo}: asigna el conductor antes de liberar`); }
  if (!listaParaSalir(r.id)) { const sp = pedidosSinPaquete(r.id); if (sp.length) return toast(`${r.codigo} no puede salir: ${sp.length} pedido(s) del viaje no tienen paquete de verificación. Genéralos en Verificación de salida.`); const q = S.paquetes.filter(x => x.ruta_id === r.id); toast(`${r.codigo} no puede salir: ${q.filter(x => !PQ_LISTO.includes(x.estado)).length} de ${q.length} paquetes sin verificar, firmar o registrar en Books`); return; }
  await DB.update('rutas', { id: r.id }, { estado: 'liberada' });
  if (DB.getMode() !== 'supabase' && typeof planDiaCerrar === 'function') await planDiaCerrar(r.fecha, 'automático', 'se liberó ' + r.codigo, true);   // 10-dic (F5): en la base lo hace un trigger
  await DB.notificar('telegram', r.conductor, 'conductor', `${r.codigo} liberada`, `${r.codigo} verificada y registrada. Puedes salir. ${S.paradas.filter(p => p.ruta_id === r.id && p.tipo === 'entrega').length} entregas, regreso previsto ${r.hora_fin_prevista || '—'}.`, 'ruta liberada', r.id);
  await DB.audit('rutas', 'liberada', `${r.codigo} liberada al conductor ${r.conductor}: paquetes verificados, firmados y registrados en Books`, ACTOR, false, r.id);
  if (opt.lote) return r;                                                   // liberación en lote: la animación la hace quien llama
  await loadAll(); render();
  if (typeof animarLiberacion === 'function') animarLiberacion([r]); else toast(`${r.codigo} liberada a ${r.conductor}`);
  return r;
}

// ===================== COSTOS =====================
async function cerrar() {
  if (!exige('costos')) return;
  // LOGIC-002: solo rutas CERRADAS. Las publicadas, en cargue, liberadas o en ruta no se tocan.
  if (DB.getMode() === 'supabase') return conciliarReal();
  const rutas = S.rutas.filter(r => r.estado === 'cerrada'); if (!rutas.length) { toast('No hay rutas cerradas que conciliar'); return; }
  await DB.remove('alertas', { tipo: ['consumo', 'panapass'] });
  for (const [i, r] of rutas.entries()) {
    const v = veh(r.vehiculo_id); const kmReal = r.odometro_llegada && r.odometro_salida ? r.odometro_llegada - r.odometro_salida : +r.km_plan * [1.06, 1.04, 1.09, 1.05][i % 4];
    const lEsp = kmReal / +v.km_por_litro; const anom = v.placa === 'PA-1187' ? 1.24 : 1 + [0.03, 0, 0.05, 0.02][i % 4]; const lReal = lEsp * anom; const desv = (anom - 1) * 100;
    const paradas = S.paradas.filter(p => p.ruta_id === r.id); const ent = paradas.filter(p => p.tipo === 'entrega').length;
    const pe = [{ punto: 'Corredor Norte · Tinajitas', est: 2.75 }, { punto: 'Corredor Sur · Costa del Este', est: 2.05 }, { punto: 'Puente Centenario', est: 1.60 }].filter((_, k) => (k + i) % 2 === 0 || r.zona_codigo === 'CENTRO').map(p => ({ ruta_id: r.id, punto: p.punto, monto_estimado: p.est, monto_real: p.est, fuente: 'importacion_panapass', fuera_de_ruta: false, conciliado: true }));
    if (r.zona_codigo === 'OESTE') pe.push({ ruta_id: r.id, punto: 'Corredor Norte · Villa Zaita', monto_estimado: 0, monto_real: 2.75, fuente: 'importacion_panapass', fuera_de_ruta: true, conciliado: false });
    await DB.remove('peajes', { ruta_id: r.id }); await DB.insert('peajes', pe);
    const cComb = lReal * 0.98, cPe = pe.reduce((s, p) => s + p.monto_real, 0), cMo = r.ayudante ? 150 : 85, cMa = kmReal * 0.09, tot = cComb + cPe + cMo + cMa;
    const costo = { ruta_id: r.id, km_plan: r.km_plan, km_real: +kmReal.toFixed(1), litros_esperados: +lEsp.toFixed(2), litros_reales: +lReal.toFixed(2), desviacion_pct: +desv.toFixed(1), costo_combustible: +cComb.toFixed(2), costo_peajes: +cPe.toFixed(2), costo_mano_obra: cMo, costo_mantenimiento: +cMa.toFixed(2), costo_total: +tot.toFixed(2), valor_vendido: r.valor, entregas: ent, costo_por_entrega: +(tot / Math.max(ent, 1)).toFixed(2), costo_por_km: +(tot / Math.max(kmReal, 1)).toFixed(3), pct_sobre_venta: +(tot / Math.max(+r.valor, 1) * 100).toFixed(2), calculado_at: new Date().toISOString() };
    await DB.upsert('costos_ruta', [costo], 'ruta_id'); await DB.update('rutas', { id: r.id }, { estado: 'conciliada', km_real: costo.km_real });
    if (desv > (+R('desviacion_consumo').pct || 15)) { await DB.alerta('consumo', 'alta', `${v.placa}: consumo ${f1(desv)} % sobre lo esperado`, `Umbral ${R('desviacion_consumo').pct || 15} %. Orden de mantenimiento correctivo creada. RF-051/056.`, 'vehiculo', 'Mantenimiento'); await DB.audit('vehiculos', 'desviacion_consumo', `${v.placa}: ${f1(desv)} % · mantenimiento programado`, 'motor de reglas', true, v.id); }
    for (const p of pe.filter(x => x.fuera_de_ruta)) await DB.alerta('panapass', 'media', `${r.codigo} · Panapass fuera de ruta`, `${p.punto}: B/. ${fmt(p.monto_real)} sin peaje estimado. Revisar con conductor. RF-054.`, 'ruta', ACTOR);
  }
  await DB.audit('rutas', 'conciliacion', `Conciliación diaria de ${rutas.length} rutas: km, combustible y Panapass · estados de envío escritos en Zoho Inventory (simulado)`, 'motor de reglas', true);
  toast('Rutas conciliadas'); await loadAll(); render();
}


// ===================== IA: NORMALIZACIÓN DE DIRECCIONES =====================
async function iaDirecciones() {
  if (!exige('catalogo.editar') || !exige('ia.usar')) return;
  if (IA.busy) return; const pend = S.clientes.filter(c => c.lat == null || ['pendiente', 'dudosa', 'aproximada'].includes(c.geo_estado));
  if (!pend.length) { toast('Todas las direcciones están validadas'); return; }
  IA.busy = true; S.catTab = 'clientes'; $('cat-tabs').querySelectorAll('button').forEach(x => x.classList.toggle('on', x.dataset.t === 'clientes')); renderCatalogo();
  toast(`IA (${AI.modo()}): analizando ${pend.length} direcciones…`);
  for (const c of pend) {
    try {
      const z = zona(c.zona_codigo); const r = await AI.normalizarDireccion(c, z.nombre);
      const g = await GEO.geocode(r.consulta_geocodificacion || c.nombre); await GEO.sleep(1100);
      const dist = g && c.lat != null ? GEO.km({ lat: +c.lat, lng: +c.lng }, g) : null;
      IA.dir[c.id] = Object.assign({ geo: g, dist, estado: 'propuesta', ts: new Date().toISOString() }, r);
    } catch (e) { IA.dir[c.id] = { error: e.message, estado: 'error' }; }
    renderCatalogo();
  }
  await DB.audit('clientes', 'ia_normalizacion', `IA (${AI.modo()}) propuso normalización para ${pend.length} direcciones · pendiente de aprobación humana`, 'IA · normalización', true);
  IA.busy = false; toast('Propuestas listas: revisa y aprueba'); renderCatalogo();
}
async function iaDirAceptar(id) {
  if (!exige('catalogo.editar')) return;
  const c = S.clientes.find(x => x.id === id); const p = IA.dir[id]; if (!c || !p) return;
  const patch = { direccion: p.direccion_normalizada || c.direccion, geo_estado: 'validada', updated_at: new Date().toISOString() };
  if (p.geo) { patch.lat = p.geo.lat; patch.lng = p.geo.lng; }
  await DB.update('clientes', { id }, patch); p.estado = 'aceptada';
  await DB.audit('clientes', 'direccion_validada', `${c.nombre}: dirección normalizada por IA (confianza ${Math.round((p.confianza || 0) * 100)} %) y aprobada · "${patch.direccion}"${p.geo ? ` · coordenada ${p.geo.lat.toFixed(5)},${p.geo.lng.toFixed(5)}` : ''}`, ACTOR, false, id);
  toast('Dirección validada'); await loadAll(); render();
}
async function iaDirRechazar(id) { const c = S.clientes.find(x => x.id === id); IA.dir[id].estado = 'rechazada'; await DB.audit('clientes', 'ia_rechazada', `${c.nombre}: propuesta de dirección de la IA rechazada por ${ACTOR}`, ACTOR, false, id); renderCatalogo(); }
function renderIaDir() {
  const ids = Object.keys(IA.dir); const el = $('ia-dir-panel'); if (!ids.length || S.catTab !== 'clientes') { el.innerHTML = ''; return; }
  el.innerHTML = `<div class="card flat" style="border-color:#BFDBFE;background:#F8FAFF"><div class="hd"><div><h3>Propuestas de la IA · ${ids.filter(i => IA.dir[i].estado === 'propuesta').length} pendientes de aprobar</h3><div class="mini">Modo ${AI.modo()} · la IA propone la dirección estructurada y una coordenada verificada en OpenStreetMap; tú apruebas o rechazas. Todo queda en auditoría.</div></div><button class="btn sec xs" id="b-ia-dir-clear">Limpiar</button></div>
  <div class="tw"><table><thead><tr><th>Cliente</th><th>Dirección en CRM</th><th>Propuesta normalizada</th><th>Coordenada</th><th class="num">Confianza</th><th>Notas</th><th></th></tr></thead><tbody>${ids.map(id => { const c = S.clientes.find(x => x.id === id) || {}; const p = IA.dir[id]; if (p.estado === 'error') return `<tr><td>${esc(c.nombre)}</td><td colspan="5" class="note">Error: ${esc(p.error)}</td><td></td></tr>`; const conf = Math.round((p.confianza || 0) * 100); return `<tr><td><b>${esc(c.nombre)}</b><br><span class="badge-geo">${esc(c.geo_estado)}</span></td><td class="mini">${esc(c.direccion || '')}</td><td>${esc(p.direccion_normalizada || '')}<br><span class="mini">${[p.corregimiento, p.distrito, p.provincia].filter(Boolean).map(esc).join(' · ')}${p.referencia ? ' · ref: ' + esc(p.referencia) : ''}</span></td><td class="mini">${p.geo ? `${p.geo.lat.toFixed(5)}, ${p.geo.lng.toFixed(5)}${p.dist != null ? `<br>a ${p.dist < 1 ? Math.round(p.dist * 1000) + ' m' : f1(p.dist) + ' km'} de la actual` : ''}` : '<span class="pill p-warn nodot">sin resultado</span>'}</td><td class="num"><span class="pill ${conf >= 80 ? 'p-ok' : conf >= 60 ? 'p-warn' : 'p-crit'} nodot">${conf} %</span></td><td class="mini">${esc(p.notas || '')}</td><td>${p.estado === 'propuesta' ? `<div class="row" style="gap:4px"><button class="btn xs" data-ia-ok="${id}">Aprobar</button><button class="btn sec xs" data-ia-no="${id}">Rechazar</button></div>` : `<span class="pill ${p.estado === 'aceptada' ? 'p-ok' : 'p-mut'}">${p.estado}</span>`}</td></tr>`; }).join('')}</tbody></table></div></div>`;
  document.querySelectorAll('[data-ia-ok]').forEach(b => b.onclick = () => iaDirAceptar(b.dataset.iaOk)); document.querySelectorAll('[data-ia-no]').forEach(b => b.onclick = () => iaDirRechazar(b.dataset.iaNo));
  const cl = $('b-ia-dir-clear'); if (cl) cl.onclick = () => { Object.keys(IA.dir).forEach(k => delete IA.dir[k]); renderCatalogo(); };
}

// ===================== RENDER =====================
function nav(v) { if (!puede('ver.' + v)) { toast('Tu rol no tiene acceso a esta vista'); return; } S.view = v; document.querySelectorAll('.nav button').forEach(b => b.classList.toggle('on', b.dataset.v === v)); document.querySelectorAll('.view').forEach(s => s.classList.toggle('on', s.id === 'v-' + v)); render();   // P1: la vista que se abre se pinta con los datos actuales
  $('vtitle').textContent = { torre: 'Torre de control diaria', pedidos: 'Pedidos y elegibilidad', plan: 'Planificación y optimización', manif: 'Manifiesto maestro (picking)', seguimiento: 'Seguimiento en vivo', viajes: 'Viajes por conductor', mesa: 'Mesa de despacho', rutascfg: 'Configuración de rutas', dirrevisar: 'Direcciones por revisar', conductores: 'Cambio de conductor', cobros: 'Cobros en ruta', recepcion: 'Recepción de camiones', picking: 'Picking masivo por ruta y paquetes', verif: 'Verificación de salida', gd: 'Gestión documental', incent: 'Programa de incentivos', reportes: 'Reportes · envíos realizados', avisos: 'Avisos y notificaciones', costos: 'Costos, combustible y flota', reglas: 'Reglas de negocio y auditoría', catalogo: 'Catálogo de datos maestros', config: PROD ? 'App móvil y sistema' : 'Conexión y app móvil', usuarios: 'Usuarios y permisos', integraciones: 'Integraciones · WhatsApp y Zoho' }[v];
  if (v === 'mesa' && typeof renderMesa === 'function') renderMesa(true);
  if (v === 'rutascfg' && typeof renderRutasCfg === 'function') renderRutasCfg(true);
  if (v === 'dirrevisar' && typeof renderDirRevisar === 'function') renderDirRevisar(true);
  if (v === 'viajes' && typeof renderViajes === 'function') renderViajes(true); if (v === 'conductores' && typeof renderConductores === 'function') { CC.hist = null; renderConductores(); refreshLive().catch(console.warn); } if (v === 'cobros' && typeof renderCobros === 'function') renderCobros(true); if (v === 'recepcion' && typeof renderRecepcion === 'function') renderRecepcion(true); if (v === 'usuarios' && window.USR) USR.render(); if (v === 'integraciones' && window.INTEG) INTEG.render(); window.scrollTo({ top: 0 }); if (v === 'torre' && map) setTimeout(() => map.invalidateSize(), 50); }
const EST = { entregado_zoho: ['Cerrado en Zoho', 'p-mut'], pendiente_validar: ['Pendiente de validar', 'p-mut'], elegible: ['Elegible', 'p-ok'], en_excepcion: ['En excepción', 'p-crit'], planificado: ['Planificado', 'p-info'], diferido: ['Diferido', 'p-warn'], pendiente_autorizacion: ['Pend. autorización', 'p-warn'], entregado: ['Entregado', 'p-ok'], parcial: ['Parcial', 'p-warn'], no_entregado: ['No entregado', 'p-crit'], cancelado: ['Cancelado', 'p-mut'] };
const pill = e => { const x = EST[e] || [e, 'p-mut']; return `<span class="pill ${x[1]}">${x[0]}</span>`; };
const rpill = e => { const m = { simulada: ['Simulada', 'p-mut'], publicada: ['Publicada', 'p-info'], en_cargue: ['En cargue', 'p-info'], liberada: ['Liberada', 'p-vio'], en_ruta: ['En ruta', 'p-warn'], cerrada: ['Cerrada', 'p-ok'], conciliada: ['Conciliada', 'p-ok'] }[e] || [e, 'p-mut']; return `<span class="pill ${m[1]}">${m[0]}</span>`; };
const spill = t => ({ entrega: '<span class="pill p-info">Entrega</span>', almuerzo: '<span class="pill p-mut">Almuerzo</span>', compra: '<span class="pill p-warn">Compra</span>', recogida: '<span class="pill p-vio">Recogida</span>' }[t] || t);
const stpill = e => { const m = { pendiente: ['Pendiente', 'p-mut'], en_sitio: ['En sitio', 'p-info'], atendida: ['Atendida', 'p-ok'], parcial: ['Parcial', 'p-warn'], no_entregada: ['No entregada', 'p-crit'], reprogramada: ['Reprogramada', 'p-warn'] }; const x = m[e] || [e, 'p-mut']; return `<span class="pill ${x[1]}">${x[0]}</span>`; };
function etapa() { const P = S.pedidos; if (S.rutas.some(r => r.estado === 'conciliada')) return 6; if (S.rutas.some(r => ['liberada', 'en_ruta', 'cerrada'].includes(r.estado))) return 5; if (S.rutas.some(r => ['publicada', 'en_cargue'].includes(r.estado))) return 4; if (S.rutas.length) return 3; if (P.some(p => p.estado !== 'pendiente_validar')) return 2; return 1; }
const ver = v => S.view === v;
function render() {
  const P = S.pedidos, ex = P.filter(p => p.estado === 'en_excepcion'), el = P.filter(p => ['elegible', 'planificado'].includes(p.estado));
  $('n-exc').textContent = ex.length; $('n-exc').className = 'n' + (ex.length ? ' hot' : '');
  const et = etapa(); $('stage').innerHTML = ['Importados', 'Validados', 'Propuesta', 'Publicadas', 'En ejecución', 'Conciliado'].map((s, i) => `<span class="${i + 1 < et ? 'done' : i + 1 === et ? 'cur' : ''}">${s}</span>`).join('');
  if (S.bodega) { $('ctx-bodega').textContent = S.bodega.nombre; $('ctx-corte').textContent = S.bodega.hora_corte || '15:00'; }
  const fecha = fechaLarga(hoy()); $('ctx-fecha').textContent = fecha; $('foot-fecha').textContent = fecha;
  if (ver('torre')) {
  // KPIs torre · 8-dic (Miguel): la torre es por día (por defecto hoy)
  const FT = fechaFiltro('torre-fecha') || hoy(); if ($('torre-fecha-txt')) $('torre-fecha-txt').textContent = fechaLarga(FT) + (FT === hoy() ? ' · hoy' : '');
  const RT = S.rutas.filter(r => r.fecha === FT);
  const enRuta = S.rutas.filter(r => ['liberada', 'en_ruta'].includes(r.estado)).length, ent = S.paradas.filter(p => p.tipo === 'entrega'), atend = ent.filter(p => ['atendida', 'parcial', 'no_entregada'].includes(p.estado)).length;
  const ico = { box: '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2"><path d="M3 7l9-4 9 4v10l-9 4-9-4z"/><path d="M3 7l9 4 9-4M12 11v10"/></svg>', ok: '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2.5"><path d="M5 12l5 5L20 7"/></svg>', warn: '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2"><path d="M12 9v4m0 4h.01M10.3 3.9L2.5 17.5A2 2 0 004.2 21h15.6a2 2 0 001.7-3.5L13.7 3.9a2 2 0 00-3.4 0z"/></svg>', truck: '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2"><rect x="1" y="6" width="14" height="10" rx="2"/><path d="M15 9h4l3 3v4h-7z"/><circle cx="6" cy="18" r="2"/><circle cx="18" cy="18" r="2"/></svg>' };
  // 7-dic (Miguel): la torre cuenta los mismos paquetes del día que Pedidos (ruta que sale ese día o camión de ese día)
  const PD = P.filter(p => pedDelDia(p, FT));
  $('kpis').innerHTML = [['Paquetes del día', PD.length, `B/. ${fmt(PD.reduce((s, p) => s + +p.valor, 0))} · ${new Set(PD.map(p => p.cliente_id)).size} clientes`, ico.box, ''], ['Elegibles / en camión', PD.filter(p => p.estado === 'elegible' || p.ruta_id).length, `${PD.filter(p => p.ruta_id).length} en camión`, ico.ok, ''], ['En excepción', PD.filter(p => p.estado === 'en_excepcion').length, PD.some(p => p.estado === 'en_excepcion') ? 'Requieren acción de ejecutivo o CxC' : 'Sin excepciones', ico.warn, PD.some(p => p.estado === 'en_excepcion') ? 'crit' : ''], ['Rutas', S.rutas.length, S.rutas.length ? `${enRuta} en ejecución · ${atend}/${ent.length} entregas atendidas · ${f1(S.rutas.reduce((s, r) => s + (+r.km_plan || 0), 0))} km` : 'Sin planificar', ico.truck, 'info']].map(k => `<div class="card tile ${k[4]}"><div class="ico">${k[3]}</div><div class="l">${k[0]}</div><div class="v">${k[1]}</div><div class="s">${k[2]}</div></div>`).join('');
  // 8-dic: camiones del día: paquetes, monto $, conductor y capacidad mínima/máxima en dinero
  { const porV = {}; RT.forEach(r => (porV[r.vehiculo_id] = porV[r.vehiculo_id] || []).push(r));
    const filas = Object.entries(porV).map(([vid, rs]) => { const v = veh(vid) || {}; const ps = S.pedidos.filter(p => rs.some(r => r.id === p.ruta_id)); const m = ps.reduce((t, p) => t + (+p.valor || 0), 0); const mn = minimoDe(v), mx = maximoDe(v); const pct = mx ? Math.round(m / mx * 100) : 0;
      const cond = [...new Set(rs.map(r => r.conductor).filter(Boolean))].join(', ') || 'sin conductor';
      return { v, rs, n: ps.length, m, mn, mx, pct, cond }; }).sort((a, b) => b.m - a.m);
    $('tb-cams').innerHTML = filas.length ? filas.map(x => `<tr><td><b>${esc(x.v.placa || '')}</b> <span class="mini">${esc(tipoVeh(x.v.tipo))}</span></td><td>${esc(x.cond)}</td><td>${x.rs.map(r => `<span class="code">${esc(r.codigo)}</span> ${rpill(r.estado)}`).join('<br>')}</td><td class="num">${x.n}</td><td class="num"><b>${usd(x.m)}</b></td><td class="num">${usd(x.mn)}</td><td class="num">${usd(x.mx)}</td><td><div style="background:#E2E8F0;border-radius:4px;height:8px;width:90px;display:inline-block;vertical-align:middle"><div style="height:8px;border-radius:4px;width:${Math.min(100, x.pct)}%;background:${x.m > x.mx ? '#DC2626' : x.m < x.mn ? '#D97706' : '#16A34A'}"></div></div> <span class="mini">${x.pct}%${x.m > x.mx ? ' · sobre el máximo' : x.m < x.mn ? ' · bajo el mínimo' : ''}</span></td></tr>`).join('')
      + `<tr style="font-weight:700"><td colspan="3">Total · ${filas.length} ${filas.length === 1 ? 'camión' : 'camiones'}</td><td class="num">${filas.reduce((t, x) => t + x.n, 0)}</td><td class="num">${usd(filas.reduce((t, x) => t + x.m, 0))}</td><td colspan="3"></td></tr>` : '<tr><td colspan="8" class="empty">Ningún camión tiene viajes este día</td></tr>';
    $('cam-note').textContent = `${fmtFecha(FT)} · montos con ITBMS`; }
  $('tb-rutas').innerHTML = RT.length ? RT.map(r => { const v = veh(r.vehiculo_id) || {}; const ps = S.paradas.filter(p => p.ruta_id === r.id && p.tipo === 'entrega'); return `<tr><td class="code"><span class="swatch" style="background:${r.color || v.color}"></span><b>${r.codigo}</b> <span class="mini">${esc(r.color_nombre || '')}</span><br><span class="mini">${zona(r.zona_codigo).nombre}</span></td><td>${v.placa} <span class="mini">${v.nombre}</span><br><span class="mini">${r.conductor}${r.ayudante ? ' + ' + r.ayudante : ''}</span></td><td>${rpill(r.estado)}${r.version > 1 ? ` <span class="pill p-info nodot">v${r.version}</span>` : ''}</td><td class="num">${ps.filter(p => ['atendida', 'parcial', 'no_entregada'].includes(p.estado)).length}/${ps.length}</td><td class="num">${fmt(r.valor)}${r.valor < (+r.minimo || 0) ? '<br><span class="pill p-warn nodot">bajo mínimo</span>' : ''}</td><td class="num">${f1(r.km_plan)}</td><td class="num">${r.hora_fin_prevista || '—'}</td></tr>`; }).join('') : `<tr><td colspan="7" class="note">Valida los pedidos y genera la propuesta en Planificación.</td></tr>`;
  $('rutas-note').textContent = RT.length ? `${RT.length} rutas el ${fmtFecha(FT)}` : `Sin rutas el ${fmtFecha(FT)}`;
  const al = S.alertas.filter(a => !a.cerrada); $('alertas').innerHTML = al.length ? al.slice(0, 10).map(a => `<div class="alert ${a.severidad === 'alta' ? 'crit' : a.severidad === 'media' ? 'warn' : 'info'}"><span class="dot"></span><div><b>${esc(a.titulo)}</b><small>${esc(a.detalle)}${a.destinatario ? ' · → ' + esc(a.destinatario) : ''}</small></div></div>`).join('') : `<div class="empty">Sin alertas. Al validar pedidos aparecerán aquí las excepciones con causa y responsable.</div>`;
  $('al-note').textContent = al.length ? `${al.length} activas · escalamiento a las ${R('escalamiento_excepcion').horas || 2} h` : '';
  drawMap();
  }
  // pedidos
  // 4-dic-2026: el día (y las rutas elegidas) filtran la tabla Y los totales
  if (ver('pedidos')) {
  const PF = planFecha(), delDia = S.pedTodosDias ? P : P.filter(p => pedDelDia(p, PF)), PB = typeof pedRutaSel === 'function' ? pedRutaSel(delDia) : delDia;
  // 5-dic-2026: cada total con su número de pedidos y su monto; planificados y elegibles sin camión por separado
  // 7-dic-2026 (Miguel): la medida son PAQUETES de Zoho y los recuadros son un reparto completo: En camión + Elegibles + Por validar
  // + Excepciones + Diferidos = Paquetes del día. Complementarios no es un grupo aparte (son elegibles agrupados por cliente).
  const sumB = L => `B/. ${fmt(L.reduce((s, p) => s + +p.valor, 0))}`, sinC = PB.filter(p => !p.ruta_id), kPl = PB.filter(p => p.ruta_id), kEl = sinC.filter(p => p.estado === 'elegible'),
    kEx = sinC.filter(p => p.estado === 'en_excepcion'), kDi = sinC.filter(p => p.estado === 'diferido'), kVa = sinC.filter(p => !['elegible', 'en_excepcion', 'diferido'].includes(p.estado)), kAg = kEl.filter(p => p.grupo);
  const nPq = n => `${n} ${n === 1 ? 'paquete' : 'paquetes'}`;
  // facturas (número de factura distinto; sin factura cuenta la orden) y clientes distintos de cada total
  const nFC = L => { const f = new Set(L.map(p => p.numero_factura || 'SO:' + String(p.numero_so).split(' · ')[0])).size, c = new Set(L.map(p => p.cliente_id)).size; return `${f} ${f === 1 ? 'factura' : 'facturas'} · ${c} ${c === 1 ? 'cliente' : 'clientes'}`; };
  $('ped-kpis').innerHTML = [[S.pedTodosDias ? 'Paquetes (todos los días)' : 'Paquetes del día', PB, 'total', 'todos'], ['En camión', kPl, `en ${new Set(kPl.map(p => p.ruta_id)).size} ${new Set(kPl.map(p => p.ruta_id)).size === 1 ? 'camión' : 'camiones'}`, 'planificado'],
    ['Elegibles sin camión', kEl, kAg.length ? `incluye ${nPq(kAg.length)} complementarios` : 'listos para planificar', 'elegible'], ['Por validar', kVa, kVa.length ? 'pulsa «Validar elegibilidad»' : 'todo validado', 'pendiente_validar'],
    ['Excepciones', kEx, kEx.length ? 'con causa y responsable' : 'sin excepciones', 'en_excepcion'], ['Diferidos', kDi, kDi.length ? 'para otro día' : 'ninguno', 'diferido']]
    .map(k => `<div class="tile" data-pk="${k[3]}"><div class="l">${k[0]}</div><div class="v">${k[1].length}</div><div class="s"><b>${sumB(k[1])}</b> · ${k[2]}</div><div class="s" data-fc>${nFC(k[1])}</div></div>`).join('');
  let rows = PB.slice().sort((a, b) => (+a.prioridad || 3) - (+b.prioridad || 3)); if (S.pedTab === 'planificado') rows = kPl; if (S.pedTab === 'elegible') rows = kEl; if (S.pedTab === 'pendiente_validar') rows = kVa; if (S.pedTab === 'en_excepcion') rows = kEx; if (S.pedTab === 'agrupados') rows = kAg; if (S.pedTab === 'diferido') rows = kDi;
  const enRepro = S.pedTab === 'diferido' && typeof renderReprogramar === 'function';   // 9-dic (Miguel): Diferidos = reprogramar (todos los días, selección múltiple)
  if (typeof renderReprogramar === 'function') renderReprogramar(enRepro);
  if (!enRepro && typeof renderPedFiltro === 'function') renderPedFiltro(delDia, PB.length);
  $('tb-ped').innerHTML = rows.map(p => { const c = cli(p.cliente_id) || {}; const z = zona(zonaPed(p)); const d = dst(p); const r = S.rutas.find(x => x.id === p.ruta_id) || (S.rutasRef || []).find(x => x.id === p.ruta_id); return `<tr><td class="code">${typeof asgPuede === 'function' && puede('planificar') && asgPuede(p) ? `<input type="checkbox" data-pedsel="${p.id}" ${S.pedSel && S.pedSel.has(p.id) ? 'checked' : ''} title="Marcar para asignar camión en bloque" style="margin-right:6px">` : ''}${p.numero_so}${+p.prioridad === 1 ? ' <span class="pill p-crit nodot">urgente</span>' : ''}<br><span class="mini">${esc(p.numero_factura || 'sin factura')}${p.numero_envio ? ' · ' + esc(p.numero_envio) + (p.metodo_entrega ? ' (' + esc(p.metodo_entrega) + ')' : '') : p.zoho_package_id ? ' · sin envío' : ''}</span></td><td><b>${esc(c.nombre)}</b>${p.grupo ? ' <span class="pill p-info nodot">grupo</span>' : ''}${p.capota_baja ? ' <span class="pill p-warn nodot" title="Zoho: edificio con sótano, solo vehículos de capota baja">capota baja</span>' : ''}${p.instalacion ? ' <span class="pill p-info nodot" title="Zoho: cliente con dispensadores">instalación</span>' : ''}<br><span class="mini">${esc((d.direccion || '').slice(0, 60))}${z.tipo === 'retiro' ? ' <span class="pill p-info nodot">retiro en bodega</span>' : p.direccion_id && d.lat == null ? ' <span class="pill p-warn nodot">sin coordenadas</span>' : d.geo_estado === 'validada' ? ' <span class="pill p-ok nodot">GPS</span>' : ''}${z.tipo !== 'retiro' && puede('planificar') ? ` <a href="#" data-ubic="${p.id}" title="Corregir la ubicación de esta dirección de entrega (pegar de Google Maps o WhatsApp)">📍</a>` : ''}${p.fecha_programada ? ` <span class="pill p-info nodot">entrega ${esc(fmtFecha(p.fecha_programada))}</span>` : ''}</span></td><td><span class="pill nodot" style="background:${z.color};color:${claroHex(z.color) ? '#0F172A' : '#fff'}" title="${esc(p.ruta_zoho || z.nombre)}${z.dias ? ' · sale ' + diasTxt(z.dias) : ''}">${esc(z.nombre.split(' ·')[0])}</span></td><td>${esc(c.ejecutivo)}</td><td class="code">${c.ventana_inicio ? c.ventana_inicio + '–' + c.ventana_fin : '—'}</td><td class="num">${fmt(p.valor)}</td><td class="num">${f1(p.peso_kg)}</td><td class="num">${(+p.volumen_m3).toFixed(2)}</td><td class="num">${p.cajas}</td><td>${pill(p.estado)}${r ? ` <span class="code" style="color:${r.color}">${r.codigo}</span>${r.fecha ? `<div class="mini" style="white-space:nowrap" title="Fecha de salida de la ruta">📅 ${esc(diaRuta(r.fecha))}</div>` : ''}` : ''}${p.vehiculo_preferido && !['entregado', 'parcial', 'entregado_zoho', 'cancelado'].includes(p.estado) ? `<div class="mini" style="white-space:nowrap" title="Volvió sin entregar${p.retorno_de ? ' de ' + esc(p.retorno_de) : ''}: va primero en el próximo viaje de ese camión">🔁 Retorno · ${esc((veh(p.vehiculo_preferido) || {}).placa || 'camión')}${p.fecha_programada ? ' · ' + esc(fmtFecha(p.fecha_programada)) : ''}</div>` : ''}</td><td class="note">${esc(p.causa || '')}${c.credito_bloqueado && p.estado === 'en_excepcion' ? ` <div class="row" style="margin-top:4px"><button class="btn xs" data-pp="${p.id}">Registrar promesa de pago</button></div>` : ''}${['elegible', 'diferido'].includes(p.estado) && !p.ruta_id && destinosDe(p).length ? ` <div class="row" style="margin-top:4px"><select class="xs" data-anexar="${p.id}" title="Solo camiones de su ruta del ${esc(planFecha())}"><option value="">Anexar a un camión de ${esc((z.nombre || 'su ruta').split(' ·')[0])}…</option>${destinosDe(p).map(x => optCamion(x, p)).join('')}</select></div>` : ''}${p.estado === 'en_excepcion' ? ` <div class="row" style="margin-top:4px"><button class="btn xs" data-resolver="${p.id}">Resolver: agregar a ruta / camión</button></div>` : ['elegible', 'diferido'].includes(p.estado) && !p.ruta_id && puede('planificar') ? ` <div class="row" style="margin-top:4px"><button class="btn xs sec" data-resolver="${p.id}" title="Cualquier camión del día o un viaje nuevo con cualquier camión">Asignar camión…</button></div>` : ''}</td></tr>`; }).join('') || `<tr><td colspan="11" class="note">Nada en esta vista.</td></tr>`;
  if (typeof asgEventos === 'function') asgEventos();
  }
  // plan
  if (ver('plan')) {
  const RD0 = rutasPlanDia(); renderPlanDia();
  // 7-dic (Miguel): filtro por cliente en Planificación (nombre, OV, paquete o factura): solo los viajes que lo llevan y, en la
  // secuencia, solo sus paradas.
  const qN = t => String(t || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim(); const qC = qN(S.planCli);
  const paradaCoincide = st => { if (!qC) return true; const c = st.cliente_id && cli(st.cliente_id); const p = st.pedido_id && S.pedidos.find(x => x.id === st.pedido_id);
    return [c && c.nombre, p && p.numero_so, p && p.numero_factura, st.notas].some(x => qN(x).includes(qC)); };
  const RD = qC ? RD0.filter(r => S.paradas.some(st => st.ruta_id === r.id && paradaCoincide(st))) : RD0;
  { const i = $('plan-cli'); if (i && i.value !== (S.planCli || '') && document.activeElement !== i) i.value = S.planCli || '';
    if (i && !i.dataset.ok) { i.dataset.ok = 1; let tq; i.oninput = () => { clearTimeout(tq); tq = setTimeout(() => { S.planCli = i.value; render(); }, 300); }; }
    const n = $('plan-cli-n'); if (n) n.textContent = qC ? `${RD.length} de ${RD0.length} viajes con «${S.planCli}»` : ''; }
  $('b-aprobar').disabled = !RD0.some(r => r.estado === 'simulada'); $('b-plan').disabled = planFecha() < hoy();
  const libresN = S.vehiculos.filter(v => v.activo !== false && !S.rutas.some(r => r.vehiculo_id === v.id && ocupaVehiculo(r, planFecha()))).length;
  $('plan-flota').textContent = `Flota activa ${S.vehiculos.filter(v => v.activo !== false).length} · libres ${libresN}`; if (window.renderFlotaPlan) renderFlotaPlan();
  $('plan-veh').innerHTML = RD.length ? gruposRuta(RD).map(g => cabeceraRuta(g) + g.rutas.map(r => { const v = veh(r.vehiculo_id) || {}; const ped = S.pedidos.filter(p => p.ruta_id === r.id); const min = +r.minimo || minimoDe(v), max = maximoDe(v);
    const rn = monto(r), pcMax = max ? Math.min(100, rn / max * 100) : 100, exc = cts(rn) > cts(max);
    const vm = Math.min(100, rn / min * 100); const otras = mismosCamiones(r);   // 4-dic-2026: bajo el mínimo, solo a otro camión de su ruta
    // 8-dic (Miguel): tarjeta más clara: ruta y camión i/N, vehículo, conductor, capacidad, paquetes, $, facturas, km, horas, estado y mínimo
    const sv = S.paradas.filter(x => x.ruta_id === r.id && x.tipo === 'servicio'); const sub = x => typeof svSub === 'function' ? svSub(x) : (x.subtipo || '');
    const nCob = sv.filter(x => sub(x) === 'cobro').length, nOC = sv.filter(x => sub(x) === 'recogida' || x.compra_id).length, nAd = sv.length - nCob - nOC;
    const nFac = new Set(ped.map(p => p.numero_factura || 'SO:' + String(p.numero_so).split(' · ')[0])).size;
    const iV = g.rutas.indexOf(r) + 1, nV = g.rutas.length, nomZ = ((zona(r.zona_codigo) || {}).nombre || r.zona_codigo || '').split(' ·')[0];
    const cumple = cts(rn) >= cts(min), pMin = max ? Math.min(100, min / max * 100) : 0;
    const dato = (l, val, cl = '') => `<div><div class="mini" style="color:var(--muted)">${l}</div><div class="${cl}" style="font-weight:700;font-size:15px">${val}</div></div>`;
    return `<div class="card veh" style="--vc:${r.color || v.color}">
    <div class="hd" style="align-items:flex-start"><div><h3 style="margin:0"><span class="swatch" style="background:${r.color || v.color}"></span>${esc(r.codigo)} · ${esc(nomZ)} · Camión ${iV}/${nV}</h3>
      <div style="margin-top:4px">${esc(v.nombre || tipoVeh(v.tipo))} · <b>Placa ${esc(v.placa || '—')}</b></div>
      <div class="mini" style="margin-top:2px">Conductor: <b>${esc(r.conductor || 'sin conductor')}</b>${r.ayudante ? ' · Ayudante: ' + esc(r.ayudante) : ''}</div></div>
      <div style="text-align:right">${rpill(r.estado)}${r.estado === 'simulada' ? ` <button class="btn ${viajeFijado(r) ? '' : 'sec '}xs" data-fijar-r="${r.id}" title="${viajeFijado(r) ? 'Fijado: rehacer la propuesta no toca este viaje ni su camión. Pulsa para soltarlo.' : 'Fijar: rehacer la propuesta conserva este viaje entero con su camión.'}">${viajeFijado(r) ? '🔒 Fijado' : '🔓 Fijar'}</button>` : ''}<div style="margin-top:6px">${cumple ? '<span class="pill p-ok">Cumple mínimo</span>' : r.minimo_aceptado_por ? `<span class="pill p-info" title="Aceptado por ${esc(r.minimo_aceptado_por)}">Bajo mínimo · aceptado</span>` : `<span class="pill p-warn">Bajo mínimo · faltan ${usd(min - rn)}</span>`}</div>${r.version > 1 ? `<div class="mini" style="margin-top:4px">v${r.version} · ${r.cambios || 0} cambios</div>` : ''}</div></div>
    <div style="display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:10px 12px;margin:6px 0 10px">
      ${dato('Paquetes', ped.length)}${dato('Facturas', nFac)}${dato('Monto (con ITBMS)', usd(rn), exc ? 'neg' : '')}${dato('Km a recorrer', f1(r.km_plan))}
      ${dato('Capacidad mínima', usd(min))}${dato('Capacidad máxima', usd(max))}${dato('Salida', esc(r.hora_salida || '—'))}${dato('Regreso', esc(r.hora_fin_prevista || '—'))}
      ${dato('Cobros', nCob)}${dato('Órdenes de compra', nOC)}${dato('Paradas adicionales', nAd)}${dato('Libre hasta el máximo', exc ? `excede ${usd(rn - max)}` : usd(max - rn), exc ? 'neg' : '')}</div>
    <div style="position:relative"><div class="bar ${pcMax >= 100 ? 'c' : !cumple ? 'w' : ''}"><i style="width:${pcMax}%"></i></div><span title="Mínimo ${usd(min)}" style="position:absolute;top:-3px;left:${pMin}%;width:2px;height:14px;background:#0F172A"></span>${(() => { const mg = Math.min(30, Math.max(0, +(R('margen_reserva') || {}).pct || 0)); return mg ? `<span title="Margen de reserva (${mg} %): la propuesta lo deja libre para los pedidos que llegan durante el día; «Encajar nuevos» sí lo usa" style="position:absolute;top:0;bottom:0;left:${100 - mg}%;right:0;background:repeating-linear-gradient(135deg,rgba(100,116,139,.45) 0 3px,transparent 3px 7px);border-radius:0 6px 6px 0;pointer-events:none"></span>` : ''; })()}</div>
    <div class="mini" style="display:flex;justify-content:space-between;margin-top:3px"><span>$0</span><span>mínimo ${usd(min)}</span><span>máximo ${usd(max)}</span></div>
    ${r.limite ? `<div class="mini" style="margin-top:6px">Llena por ${esc(r.limite)}</div>` : ''}
    ${(() => { const fz = fueraDeZona(S.paradas.filter(x => x.ruta_id === r.id).sort((a, b) => a.secuencia - b.secuencia), S.bodega || {}); return fz.length ? `<div class="alert warn" style="margin-top:8px"><span class="dot"></span><div><b>${fz.length === 1 ? 'Destino' : fz.length + ' destinos'} fuera de zona: +${fz.reduce((t, x) => t + x.km, 0)} km</b><div class="mini">${fz.map(x => `${esc([...new Set(x.paradas.map(q => (cli(q.cliente_id) || {}).nombre || q.lugar || 'parada'))].join(', '))} (+${x.km} km)`).join(' · ')}. Revisa su ubicación o su ruta en Zoho, o difiérelo.</div></div></div>` : ''; })()}
    ${cts(rn) < cts(min) && editable(r) ? avisoBajoMinimo(r, v, rn, min, otras) : ''}</div>`; }).join('')).join('') : qC ? `<div class="card empty" style="grid-column:1/-1">Ningún viaje del día lleva un cliente que coincida con «${esc(S.planCli)}».</div>` : `<div class="card empty" style="grid-column:1/-1">Primero valida los pedidos; luego genera la propuesta. El motor llena cada vehículo hasta su monto máximo (B/.) y avisa cuando una ruta no alcanza la venta mínima.</div>`;
  $('plan-detail').innerHTML = RD.length ? gruposRuta(RD).map(g => cabeceraRuta(g) + g.rutas.map(r => { const v = veh(r.vehiculo_id) || {}; const st = S.paradas.filter(p => p.ruta_id === r.id && paradaCoincide(p)).sort((a, b) => a.secuencia - b.secuencia); const otras = mismosCamiones(r);
    // 7-dic (Miguel): por cliente, número de paquetes y monto en dólares del viaje (se muestra en su primera parada)
    const porCli = {}; st.forEach(s => { const p = s.pedido_id && S.pedidos.find(x => x.id === s.pedido_id); if (!p || !s.cliente_id) return; const o = porCli[s.cliente_id] = porCli[s.cliente_id] || { n: 0, v: 0, primera: s.id }; o.n++; o.v += +p.valor || 0; });
    const fzIds = new Set(fueraDeZona(st, S.bodega || {}).flatMap(x => x.paradas.map(q => q.id)));
    const usd = v => '$' + fmt(v); return `<h3 style="margin:12px 0 8px;color:${r.color || v.color}"><span class="swatch" style="background:${r.color || v.color}"></span>${r.codigo} · ${viajeDe(g, r)} · ${v.placa} ${tipoVeh(v.tipo)} <span style="color:var(--ink,#0F172A);font-weight:600"> · ${esc(r.conductor || 'sin conductor')}${r.ayudante ? ' + ' + esc(r.ayudante) : ''} · ${usd(monto(r))}</span> <span class="mini" style="font-weight:400">(con ITBMS)</span></h3><div class="tw"><table><thead><tr>${editable(r) ? `<th style="width:26px"><input type="checkbox" data-difall="${r.id}" title="Marcar todos los paquetes de este viaje para diferir"></th>` : '<th></th>'}<th class="num">#</th><th>Parada</th><th>Tipo</th><th>Ventana</th><th class="num">ETA</th><th class="num">Km tramo</th><th class="num">Servicio</th><th>Estado</th><th>${editable(r) ? 'Cambio (B8)' : ''}</th></tr></thead><tbody>${st.map(s => { const c = s.cliente_id ? cli(s.cliente_id) : null; const p = s.pedido_id ? S.pedidos.find(x => x.id === s.pedido_id) : null; return `<tr><td>${p && editable(r) ? `<input type="checkbox" data-difsel="${p.id}" data-difr="${r.id}" ${S.difSel.has(p.id) ? 'checked' : ''}>` : ''}</td><td class="num">${s.secuencia}</td><td>${c ? `<b>${esc(c.nombre)}</b>${porCli[s.cliente_id] && porCli[s.cliente_id].primera === s.id ? ` <span class="pill p-info nodot" title="Total del cliente en este viaje">${porCli[s.cliente_id].n} ${porCli[s.cliente_id].n === 1 ? 'paquete' : 'paquetes'} · ${usd(porCli[s.cliente_id].v)}</span>` : ''} <span class="mini">${p ? [paqDe(p), facDe(p)].filter(Boolean).map(esc).join(' · ') + ' · ' + p.cajas + ' cajas · ' + usd(p.valor) : ''}</span>${p && +p.prioridad === 1 ? ' <span class="pill p-crit nodot">urgente</span>' : ''}${fzIds.has(s.id) ? ' <span class="pill p-warn nodot" title="Quitarlo ahorra un desvío grande: revisa su coordenada o su ruta">fuera de zona</span>' : ''}` : esc(s.notas)}</td><td>${s.tipo === 'servicio' && typeof svEtiqueta === 'function' ? `<span class="pill p-info nodot">${esc(svEtiqueta(s))}</span>` : spill(s.tipo)}</td><td class="code">${s.ventana_inicio ? s.ventana_inicio + '–' + s.ventana_fin : '—'}</td><td class="num">${s.eta}${(s.notas || '').includes('FUERA') ? ' <span class="pill p-crit nodot">fuera</span>' : (s.notas || '').includes('Espera') ? ' <span class="pill p-info nodot">espera</span>' : ''}</td><td class="num">${f1(s.km_tramo)}</td><td class="num">${s.duracion_min}′</td><td>${stpill(s.estado)}</td><td><div style="display:flex;gap:4px;align-items:center">${p && r.estado === 'simulada' && !viajeFijado(r) ? `<button class="btn ${pedFijado(p) ? '' : 'sec '}xs" data-fijar-p="${p.id}" title="${pedFijado(p) ? `Fijado${p.fijado_por ? ' por ' + esc(p.fijado_por) : ''}: rehacer la propuesta lo deja en este camión. Pulsa para soltarlo.` : 'Fijar en este camión: rehacer la propuesta no lo mueve.'}">${pedFijado(p) ? '🔒' : '🔓'}</button> ` : ''}${p && editable(r) ? `<select class="xs" data-mover="${p.id}" title="Pasar a otro camión del mismo día (de su ruta o de otra) o diferir"><option value="">${otras.length || camionesOtrasRutas(r).length ? 'Cambiar…' : 'Diferir…'}</option>${otras.length ? `<optgroup label="Otro camión de ${esc(((zona(r.zona_codigo) || {}).nombre || 'esta ruta').split(' ·')[0])}">${otras.map(o => `<option value="${o.id}">${o.codigo} · ${(veh(o.vehiculo_id) || {}).placa || ''} · B/. ${fmt(monto(o))} de ${fmt(maximoDe(veh(o.vehiculo_id) || {}))}</option>`).join('')}</optgroup>` : ''}${camionesOtrasRutas(r).length ? `<optgroup label="Camión de otra ruta">${camionesOtrasRutas(r).map(o => `<option value="${o.id}|otra">${o.codigo} · ${esc(((zona(o.zona_codigo) || {}).nombre || '').split(' ·')[0])} · ${(veh(o.vehiculo_id) || {}).placa || ''} · B/. ${fmt(monto(o))} de ${fmt(maximoDe(veh(o.vehiculo_id) || {}))}</option>`).join('')}</optgroup>` : ''}<option value="__diferir">Diferir a otra fecha…</option><option value="__quitar">Quitar del camión (queda elegible)…</option></select>` : ''}</div></td></tr>`; }).join('')}</tbody></table></div>`; }).join('')).join('') : `<div class="empty">Genera la propuesta para ver la secuencia de paradas.</div>`;
  }
  document.querySelectorAll('[data-resolver]').forEach(b => b.onclick = () => resolverExcepcion(b.dataset.resolver)); document.querySelectorAll('[data-dif]').forEach(b => b.onclick = () => diferir(b.dataset.dif)); document.querySelectorAll('[data-pp]').forEach(b => b.onclick = () => promesaPago(b.dataset.pp));
  document.querySelectorAll('[data-ubic]').forEach(a => a.onclick = e => { e.preventDefault(); corregirUbicacion(a.dataset.ubic); });
  document.querySelectorAll('[data-anexar]').forEach(x => x.onchange = () => x.value && anexarConsentido(x.dataset.anexar, x.value, 'anexo de pedido a ruta planificada'));
  document.querySelectorAll('[data-mover]').forEach(x => x.onchange = () => { if (!x.value) return; if (x.value === '__diferir') diferir(x.dataset.mover); else if (x.value === '__quitar') { x.value = ''; quitarDelCamion([x.dataset.mover]); } else { const [id, otra] = x.value.split('|'); anexarConsentido(x.dataset.mover, id, otra ? 'cambio a camión de otra ruta' : 'urgencia / reorganización', !!otra); } });   // 7-dic: si se pasa del máximo, pide autorización
  document.querySelectorAll('[data-anexr]').forEach(x => x.onchange = () => x.value && anexarRuta(x.dataset.anexr, x.value));
  // 10-dic-2026 (F1/F2/F3, encaje.js): candados, botón «Encajar nuevos» y aviso de paquetes sin camión
  document.querySelectorAll('[data-fijar-r]').forEach(b => b.onclick = () => typeof fijarViaje === 'function' && fijarViaje(b.dataset.fijarR));
  document.querySelectorAll('[data-fijar-p]').forEach(b => b.onclick = () => typeof fijarPaquete === 'function' && fijarPaquete(b.dataset.fijarP));
  if (typeof encRender === 'function') encRender();
  if (typeof pdRender === 'function') pdRender();   // 10-dic (F5): estado del plan, cerrar / reabrir
  // 8-dic (Miguel): diferir varios paquetes a la vez (checkbox + una misma fecha)
  const pintaDifBar = () => { const b = $('plan-difbar'); if (!b) return; const n = [...S.difSel].filter(id => S.pedidos.some(p => p.id === id && p.ruta_id)).length; b.hidden = !n; b.style.display = n ? '' : 'none'; b.innerHTML = n ? `<b>${n} ${n === 1 ? 'paquete marcado' : 'paquetes marcados'}</b> <button class="btn sm" id="plan-cam-go">Cambiar a otro camión…</button> <button class="btn sm" id="plan-dif-go">Diferir seleccionados…</button> <button class="btn sm warn" id="plan-quitar-go">Quitar del camión (elegibles)…</button> <button class="btn sec sm" id="plan-dif-clr">Desmarcar</button>` : ''; if (n) { $('plan-quitar-go').onclick = () => quitarDelCamion([...S.difSel]); $('plan-cam-go').onclick = () => cambiarVarios([...S.difSel]); $('plan-dif-go').onclick = () => diferirVarios([...S.difSel]); $('plan-dif-clr').onclick = () => { S.difSel.clear(); render(); }; } };
  document.querySelectorAll('[data-difsel]').forEach(x => x.onchange = () => { x.checked ? S.difSel.add(x.dataset.difsel) : S.difSel.delete(x.dataset.difsel); pintaDifBar(); });
  document.querySelectorAll('[data-difall]').forEach(x => x.onchange = () => { document.querySelectorAll(`[data-difr="${x.dataset.difall}"]`).forEach(c => { c.checked = x.checked; x.checked ? S.difSel.add(c.dataset.difsel) : S.difSel.delete(c.dataset.difsel); }); pintaDifBar(); });
  pintaDifBar();
  document.querySelectorAll('[data-saleigual]').forEach(b => b.onclick = () => aceptarBajoMinimo([b.dataset.saleigual]));
  document.querySelectorAll('[data-desacepta]').forEach(b => b.onclick = () => aceptarBajoMinimo([b.dataset.desacepta], true));
  // P1 (8-dic-2026): cada vista se pinta solo si está a la vista; nav() repinta la que se abre. Antes render() pintaba las
  // 19 vistas en cada cambio (el catálogo solo eran 54 mil nodos: 1,6 s por llamada con CPU media).
  if (ver('manif')) { renderManif(); if (typeof renderManifDia === 'function') renderManifDia(); }
  if (S.view === 'conductores' && typeof renderConductores === 'function') renderConductores();
  if (ver('seguimiento')) renderSeguimiento(); if (ver('costos')) renderCostos(); if (ver('reglas')) renderReglas(); if (ver('catalogo')) renderCatalogo(); if (ver('config')) renderConfig(); renderUsuario();
  if (ver('mesa') && typeof renderMesa === 'function') renderMesa();
  if (ver('rutascfg') && typeof renderRutasCfg === 'function') renderRutasCfg();
  if (ver('dirrevisar') && typeof renderDirRevisar === 'function') renderDirRevisar();
  if (ver('picking')) renderPicking(); if (ver('gd')) renderGD(); if (ver('incent')) renderIncentivos(); if (ver('reportes') && typeof renderReportes === 'function') renderReportes();
  if (ver('verif')) renderVerif(); else { const pv = S.rutas.filter(r => ['publicada', 'en_cargue'].includes(r.estado)).length; $('n-verif').textContent = pv; $('n-verif').className = 'n' + (pv ? ' hot' : ''); }
  if (ver('avisos')) renderAvisos(); else $('n-avisos').textContent = S.notificaciones.length;
  if (S.view !== 'recepcion' && typeof rcContar === 'function' && puede('ver.recepcion')) rcContar();   // 14-dic-2026: contador del menú
  S.pintada = S.view;
}
// 11-dic-2026 (Miguel): artículos de los manifiestos en orden alfabético por nombre
const mlNom = l => ((S.articulos.find(x => x.sku === l.sku) || {}).nombre || l.sku || '');
const mlAlfa = (a, b) => mlNom(a).localeCompare(mlNom(b), 'es', { sensitivity: 'base' });
const consManif = (L, ped) => L.map(l => ({ l, a: S.articulos.find(x => x.sku === l.sku) || {}, facs: [...new Set(ped.filter(p => S.lineas.some(x => x.pedido_id === p.id && x.sku === l.sku)).map(p => p.numero_factura))] }));
function imprimirManifiesto() {
  const r = S.rutas.find(x => x.id === $('m-ruta').value); const man = r && S.manifiestos.find(m => m.ruta_id === r.id); if (!man) { toast('Elige una ruta publicada'); return; }
  const v = veh(r.vehiculo_id) || {}; const ped = S.pedidos.filter(p => p.ruta_id === r.id); const L = S.mlineas.filter(l => l.manifiesto_id === man.id).sort(mlAlfa);
  const col = r.color || zona(r.zona_codigo).color || '#64748B'; const tot = L.reduce((s, l) => s + +l.requerido, 0);
  const stops = S.paradas.filter(p => p.ruta_id === r.id && p.tipo === 'entrega').sort((a, b) => a.secuencia - b.secuencia);
  const det = stops.map(s => ({ s, p: S.pedidos.find(x => x.id === s.pedido_id), c: cli(s.cliente_id) || {} })).filter(o => o.p);
  imprimir(`<div class="pp"><div class="band" style="background:${col};${typeof claro === 'function' && claro(col) ? 'color:#000' : ''}"><div><div class="big">${esc(man.numero)}</div>Manifiesto · ${r.codigo} · ${esc(zona(r.zona_codigo).nombre)}</div><div style="text-align:right"><div class="big">${tot} cajas</div>${esc(v.placa || '')} · ${esc(r.conductor || '')} · ${ped.length} facturas</div></div>
   <h3>Consolidado por artículo (picking)</h3><table><thead><tr><th>Ubic.</th><th>SKU</th><th>Artículo</th><th class="n">Cajas</th><th>Sacado</th></tr></thead><tbody>${consManif(L, ped).map(o => `<tr><td>${esc(o.l.ubicacion || '')}</td><td>${o.l.sku}</td><td>${esc(o.a.nombre || '')}</td><td class="n"><b>${o.l.requerido}</b></td><td><span class="chk"></span></td></tr>`).join('')}</tbody><tfoot><tr><td colspan="3">Total</td><td class="n">${tot}</td><td></td></tr></tfoot></table>
   <h3>Entregas (cargar en orden inverso)</h3><table><thead><tr><th class="n">Cargue</th><th class="n">Entrega</th><th>Cliente</th><th>Factura</th><th class="n">Cajas</th></tr></thead><tbody>${det.map((o, i) => `<tr><td class="n">${det.length - i}</td><td class="n">${i + 1}</td><td>${esc(o.c.nombre || '')}</td><td>${esc(o.p.numero_factura || o.p.numero_so)}</td><td class="n">${o.p.cajas}</td></tr>`).join('')}</tbody></table>
   <div class="firmas"><div>Preparó (bodega)</div><div>Conductor</div><div>Hora</div></div></div>`);
}
function renderManif() {
  const pub = S.rutas.filter(r => S.manifiestos.some(m => m.ruta_id === r.id)); const sel = $('m-ruta'); const prev = sel.value; sel.innerHTML = pub.map(r => `<option value="${r.id}">${r.codigo} · ${(veh(r.vehiculo_id) || {}).placa} · ${zona(r.zona_codigo).nombre}</option>`).join('') || '<option value="">Sin rutas publicadas</option>'; if (pub.some(r => r.id === prev)) sel.value = prev;
  const r = pub.find(x => x.id === sel.value);
  if (!r) { $('m-kpis').innerHTML = '<div class="empty" style="grid-column:1/-1">Aprueba y publica las rutas en Planificación para generar los manifiestos.</div>'; $('tb-cons').innerHTML = ''; $('tb-det').innerHTML = ''; $('b-liberar').disabled = true; return; }
  const man = S.manifiestos.find(m => m.ruta_id === r.id); const L = S.mlineas.filter(l => l.manifiesto_id === man.id).sort(mlAlfa); const ped = S.pedidos.filter(p => p.ruta_id === r.id);
  $('m-kpis').innerHTML = [['Manifiesto', man.numero, r.codigo], ['Facturas', ped.length, 'sin fusionar'], ['Artículos / cajas', `${L.length} / ${L.reduce((s, l) => s + l.requerido, 0)}`, 'consolidado para picking'], ['Paquetes firmados', `${S.paquetes.filter(q => q.ruta_id === r.id && q.estado === 'firmado').length} / ${S.paquetes.filter(q => q.ruta_id === r.id).length}`, 'en Verificación de salida']].map(k => `<div class="tile"><div class="l">${k[0]}</div><div class="v" style="font-size:20px">${k[1]}</div><div class="s">${k[2]}</div></div>`).join('');
  $('m-estado').textContent = 'Ruta ' + r.estado; $('m-estado').className = 'pill ' + (['liberada', 'en_ruta', 'cerrada', 'conciliada'].includes(r.estado) ? 'p-ok' : 'p-info');
  $('tb-cons').innerHTML = consManif(L, ped).map(o => `<tr><td class="code">${esc(o.l.ubicacion || '')}</td><td class="code">${o.l.sku}</td><td>${esc(o.a.nombre)}<br><span class="mini">${o.facs.join(', ')}</span></td><td class="num"><b>${o.l.requerido}</b></td></tr>`).join('');
  const stops = S.paradas.filter(p => p.ruta_id === r.id && p.tipo === 'entrega').sort((a, b) => a.secuencia - b.secuencia); const byC = {};
  stops.forEach(s => { const p = S.pedidos.find(x => x.id === s.pedido_id); if (!p) return; const c = cli(s.cliente_id); const k = c.id; byC[k] = byC[k] || { c, seq: s.secuencia, facs: [], bultos: 0, valor: 0 }; byC[k].facs.push(p.numero_factura); byC[k].bultos += +p.cajas; byC[k].valor += +p.valor; byC[k].seq = Math.min(byC[k].seq, s.secuencia); });
  const det = Object.values(byC).sort((a, b) => a.seq - b.seq);
  $('tb-det').innerHTML = det.map((d, i) => `<tr><td class="num"><b>${det.length - i}</b></td><td class="num">${i + 1}</td><td>${esc(d.c.nombre)}</td><td class="code">${d.facs.join(', ')}</td><td class="num">${d.bultos}</td><td class="num">${fmt(d.valor)}</td><td class="note">${d.facs.length > 1 ? 'Consolidación logística de ' + d.facs.length + ' facturas · ' : ''}${d.c.ventana_inicio ? 'ventana ' + d.c.ventana_inicio + '–' + d.c.ventana_fin + ' · ' : ''}${S.lineas.some(l => d.facs.length && S.pedidos.filter(p => d.facs.includes(p.numero_factura)).some(p => p.id === l.pedido_id) && (S.articulos.find(a => a.sku === l.sku) || {}).fragil) ? 'frágil: dispensadores arriba' : ''}</td></tr>`).join('');
  $('b-liberar').disabled = !(listaParaSalir(r.id) && ['publicada', 'en_cargue'].includes(r.estado));
}
const SEG = { chofer: '', ruta: '', estadoRuta: '', estado: '', inc: '', sel: '' };   // sel: viaje abierto en el panel derecho (14-dic-2026)
const IEST = { registrada: ['Registrada', 'p-warn'], notificada: ['Notificada', 'p-info'], en_correccion: ['En corrección', 'p-info'], pendiente_verificacion: ['Pend. verificación', 'p-vio'], cerrada: ['Cerrada', 'p-ok'], vencida: ['Vencida', 'p-crit'], reabierta: ['Reabierta', 'p-warn'] };
function renderSeguimiento() {
  const FS = fechaFiltro('f-fecha');   // 8-dic: filtro por fecha (por defecto hoy)
  const activas = S.rutas.filter(r => r.estado !== 'simulada' && enFecha(r, FS));
  // filtros (conservar selección)
  const fc = $('f-chofer'), fr = $('f-ruta'); const pc = fc.value, pr = fr.value;
  fc.innerHTML = '<option value="">Todos</option>' + [...new Set(activas.map(r => r.conductor))].sort().map(c => `<option value="${esc(c)}">${esc(c)}</option>`).join(''); fc.value = pc;
  fr.innerHTML = '<option value="">Todas</option>' + activas.map(r => `<option value="${r.id}">${r.codigo} · ${(veh(r.vehiculo_id) || {}).placa || ''}</option>`).join(''); fr.value = pr;
  let rutas = activas.filter(r => (!SEG.chofer || r.conductor === SEG.chofer) && (!SEG.ruta || r.id === SEG.ruta) && (!SEG.estadoRuta || r.estado === SEG.estadoRuta));
  const ids = new Set(rutas.map(r => r.id));
  const ent = S.paradas.filter(p => p.tipo === 'entrega' && ids.has(p.ruta_id));
  const incAll = S.incidencias.filter(i => ids.has(i.ruta_id)).sort((a, b) => (a.created_at < b.created_at ? 1 : -1));
  const inc = incAll.filter(i => !SEG.inc || (SEG.inc === 'abiertas' ? i.estado !== 'cerrada' : SEG.inc === 'cerrada' ? i.estado === 'cerrada' : i.tipo === SEG.inc));
  const eventos = S.eventos.filter(e => ids.has(e.ruta_id));
  $('seg-kpis').innerHTML = [['Rutas', rutas.length, `${rutas.filter(r => r.estado === 'en_ruta').length} en ruta · ${rutas.filter(r => ['liberada'].includes(r.estado)).length} liberadas · ${rutas.filter(r => ['cerrada', 'conciliada'].includes(r.estado)).length} cerradas`], ['Entregas atendidas', `${ent.filter(p => ['atendida', 'parcial', 'no_entregada'].includes(p.estado)).length}/${ent.length}`, `${ent.filter(p => p.estado === 'parcial').length} parciales · ${ent.filter(p => p.estado === 'no_entregada').length} no entregadas`], ['Incidencias abiertas', incAll.filter(i => i.estado !== 'cerrada').length, `${incAll.filter(i => i.tipo === 'demora').length} demoras · ${incAll.filter(i => i.tipo !== 'demora').length} averías/otros`], ['Eventos recibidos', eventos.length, eventos.filter(e => e.offline).length + ' sincronizados desde cola offline']].map(k => `<div class="tile"><div class="l">${k[0]}</div><div class="v">${k[1]}</div><div class="s">${k[2]}</div></div>`).join('');
  // incidencias
  $('tb-inc').innerHTML = inc.length ? inc.map(i => { const r = S.rutas.find(x => x.id === i.ruta_id) || {}; const pa = S.paradas.find(x => x.id === i.parada_id); const c = pa && pa.cliente_id ? cli(pa.cliente_id) : null; const st = IEST[i.estado] || [i.estado, 'p-mut']; return `<tr><td class="code">${new Date(i.created_at).toLocaleTimeString('es-PA', { hour: '2-digit', minute: '2-digit' })}</td><td class="code"><b style="color:${(veh(r.vehiculo_id) || {}).color}">${r.codigo || ''}</b></td><td>${esc(i.actor || r.conductor || '')}</td><td><span class="pill ${i.tipo === 'demora' ? 'p-warn' : (catxBuscar('tipos_incidente', i.tipo) || {}).severidad === 'alta' || i.tipo === 'accidente' ? 'p-crit' : 'p-info'} nodot">${esc((catxBuscar('tipos_incidente', i.tipo) || {}).nombre || i.tipo)}</span>${i.foto ? ` <a href="#" data-inc-foto="${i.id}" title="Ver foto">📷</a>` : ''}</td><td>${esc(i.descripcion || '')}</td><td class="num">${i.demora_min ? i.demora_min + '′' : '—'}</td><td class="mini">${c ? esc(c.nombre) : pa ? esc(pa.tipo) : '—'}</td><td><span class="pill ${st[1]}">${st[0]}</span></td><td>${i.estado !== 'cerrada' ? `<button class="btn sec xs" data-inc-close="${i.id}">Cerrar</button>` : ''}</td></tr>`; }).join('') : `<tr><td colspan="9" class="note">Sin incidencias${SEG.inc || SEG.chofer || SEG.ruta ? ' con estos filtros' : ''}.</td></tr>`;
  $('inc-note').textContent = `${inc.length} de ${incAll.length}`;
  document.querySelectorAll('[data-inc-foto]').forEach(a => a.onclick = e => { e.preventDefault(); const i = S.incidencias.find(x => x.id === a.dataset.incFoto); if (i && i.foto) modal(`<h2>Foto del incidente</h2><img src="${esc(urlFoto(i.foto))}" style="max-width:100%;border-radius:8px"><div class="row" style="justify-content:flex-end;margin-top:10px"><button class="btn sec" data-accion="cerrar">Cerrar</button></div>`); });
  document.querySelectorAll('[data-inc-close]').forEach(b => b.onclick = async () => { if (!exige('seguimiento.incidencias')) return; const i = S.incidencias.find(x => x.id === b.dataset.incClose); await DB.update('incidencias', { id: i.id }, { estado: 'cerrada', cerrada_at: new Date().toISOString() }); await DB.audit('incidencias', 'cierre', `${i.tipo}: ${i.descripcion || ''} · cerrada por torre de control`, ACTOR, false, i.id); toast('Incidencia cerrada'); await refreshLive(); });
  // paradas por ruta
  if (SEG.sel && !rutas.some(r => r.id === SEG.sel)) SEG.sel = '';
  const comp = !!SEG.sel;   // 14-dic-2026: con un viaje abierto a la derecha, la lista de la izquierda se vuelve compacta
  $('seg-rutas').innerHTML = rutas.length ? rutas.map(r => { const v = veh(r.vehiculo_id) || {}; const st = S.paradas.filter(p => p.ruta_id === r.id && (!SEG.estado || p.estado === SEG.estado)).sort((a, b) => a.secuencia - b.secuencia); const done = S.paradas.filter(p => p.ruta_id === r.id && !['pendiente', 'en_sitio'].includes(p.estado)).length, tot = S.paradas.filter(p => p.ruta_id === r.id).length; return `<div class="card flat veh" data-seg-sel="${r.id}" style="--vc:${v.color};padding:12px 14px;cursor:pointer${SEG.sel === r.id ? ';outline:3px solid var(--brand,#16a34a);outline-offset:1px' : ''}" title="Ver el detalle de este viaje"><div class="hd" style="margin-bottom:6px"><div><b>${r.codigo}</b> · ${v.placa} · ${esc(r.conductor)}${r.ayudante ? ' + ' + esc(r.ayudante) : ''}<div class="mini">${done}/${tot} paradas · salida ${r.salida_at ? new Date(r.salida_at).toLocaleTimeString('es-PA', { hour: '2-digit', minute: '2-digit' }) : r.hora_salida || '—'} · regreso previsto ${r.hora_fin_prevista || '—'}${r.km_real ? ' · ' + f1(r.km_real) + ' km reales' : ''}</div></div><div>${rpill(r.estado)}${r.version > 1 ? ` <span class="pill p-info nodot">v${r.version}</span>` : ''}</div></div><div class="bar" style="margin-bottom:8px"><i style="width:${tot ? done / tot * 100 : 0}%"></i></div>${comp ? '' : `<div class="tw"><table><tbody>${st.map(s => { const c = s.cliente_id ? cli(s.cliente_id) : null; return `<tr><td class="num" style="width:30px">${s.secuencia}</td><td>${c ? esc(c.nombre) : esc(s.notas)}${s.checkin_at ? `<div class="mini">check-in ${new Date(s.checkin_at).toLocaleTimeString('es-PA', { hour: '2-digit', minute: '2-digit' })}${s.distancia_checkin_m != null ? ' · ' + Math.round(s.distancia_checkin_m) + ' m' : ''}${s.receptor ? ' · recibe ' + esc(s.receptor) : ''}</div>` : ''}</td><td class="code">${s.eta}</td><td>${stpill(s.estado)}${s.resultado ? ` <div class="mini">${esc(s.resultado)}</div>` : ''}${s.firma_de === 'administracion' ? ' <span class="pill p-warn nodot">cerrada por administración</span>' : ''}</td><td style="width:1%">${['liberada', 'en_ruta'].includes(r.estado) && ['pendiente', 'en_sitio'].includes(s.estado) && s.tipo === 'entrega' && puede('seguimiento.incidencias') ? `<button class="btn sec xs" data-seg-cerrar="${s.id}" title="Cerrar este cliente cuando se comprobó que el chofer está en sitio">Cerrar</button>` : ''}</td></tr>`; }).join('') || '<tr><td class="note">Sin paradas con este estado.</td></tr>'}</tbody></table></div>`}</div>`; }).join('') : '<div class="empty">Ninguna ruta publicada con estos filtros. Aprueba rutas en Planificación y libéralas desde Manifiesto.</div>';
  $('seg-rutas-note').textContent = `${rutas.length} rutas`;
  document.querySelectorAll('[data-seg-cerrar]').forEach(b => b.onclick = ev => { ev.stopPropagation(); cerrarParadaAdmin(b.dataset.segCerrar); });
  document.querySelectorAll('[data-seg-sel]').forEach(c => c.onclick = () => { SEG.sel = SEG.sel === c.dataset.segSel ? '' : c.dataset.segSel; renderSeguimiento(); });
  // panel derecho: detalle del viaje elegido o, si no hay ninguno, los eventos de todas las rutas
  $('seg-der-t').textContent = SEG.sel ? 'Detalle del viaje' : 'Eventos recibidos'; $('seg-det').hidden = !SEG.sel; $('seg-log').hidden = !!SEG.sel; $('seg-ayuda').hidden = !!SEG.sel;
  if (SEG.sel && typeof segDetalle === 'function') segDetalle($('seg-det'), SEG.sel);
  $('seg-log').innerHTML = eventos.slice(0, 120).map(e => { const r = S.rutas.find(x => x.id === e.ruta_id) || {}; const d = e.detalle || {}; return `<div><span>${new Date(e.created_at).toLocaleTimeString('es-PA', { hour: '2-digit', minute: '2-digit' })} ${r.codigo || ''}</span> <b>${esc(e.tipo)}</b> ${esc(d.texto || '')}${e.lat ? ` <span>· GPS ${(+e.lat).toFixed(4)},${(+e.lng).toFixed(4)}</span>` : ''}${e.offline ? ' <span>· offline→sync</span>' : ''} <span>· ${esc(e.actor || '')}</span></div>`; }).join('') || '<div><span>Sin eventos todavía.</span></div>';
  $('seg-note').textContent = (DB.getMode() === 'supabase' ? 'Sondeo cada 10 s' : 'Modo local: mismo navegador') + ` · ${eventos.length} eventos`;
}
function renderCostos() {
  const C = S.costos.map(c => Object.assign({ r: S.rutas.find(r => r.id === c.ruta_id) }, c)).filter(c => c.r);
  if (!C.length) { $('c-kpis').innerHTML = `<div class="empty" style="grid-column:1/-1">${S.rutas.length ? 'Concilia las rutas para calcular costos reales.' : 'Primero planifica y ejecuta las rutas.'}</div>`; $('tb-cost').innerHTML = ''; $('tb-peaje').innerHTML = ''; $('mant').innerHTML = ''; $('chart').innerHTML = ''; return; }
  const tot = C.reduce((s, c) => s + +c.costo_total, 0), ven = C.reduce((s, c) => s + +c.valor_vendido, 0), ent = C.reduce((s, c) => s + +c.entregas, 0), kmr = C.reduce((s, c) => s + +c.km_real, 0), umbral = +R('desviacion_consumo').pct || 15;
  $('c-kpis').innerHTML = [['Costo logístico del día', 'B/. ' + fmt(tot), `${f1(tot / ven * 100)} % sobre B/. ${fmt(ven)} vendidos`], ['Costo por entrega', 'B/. ' + fmt(tot / Math.max(ent, 1)), `${ent} entregas`], ['Costo por km', 'B/. ' + fmt(tot / Math.max(kmr, 1)), `${f1(kmr)} km reales vs ${f1(C.reduce((s, c) => s + +c.km_plan, 0))} planificados`], ['Vehículos con alerta', C.filter(c => +c.desviacion_pct > umbral).length, 'consumo fuera de umbral']].map(k => `<div class="tile"><div class="l">${k[0]}</div><div class="v" style="font-size:22px">${k[1]}</div><div class="s">${k[2]}</div></div>`).join('');
  $('tb-cost').innerHTML = C.map(c => { const v = veh(c.r.vehiculo_id) || {}; return `<tr><td class="code"><b style="color:${v.color}">${c.r.codigo}</b></td><td>${v.placa}</td><td class="num">${f1(c.km_plan)}</td><td class="num">${f1(c.km_real)}</td><td class="num">${f1(c.litros_esperados)}</td><td class="num">${f1(c.litros_reales)}</td><td class="num"><span class="pill ${+c.desviacion_pct > umbral ? 'p-crit' : 'p-ok'} nodot">+${f1(c.desviacion_pct)} %</span></td><td class="num">${fmt(c.costo_peajes)}</td><td class="num">${fmt(c.costo_total)}</td><td class="num">${f1(c.pct_sobre_venta)} %</td><td class="num">${fmt(c.costo_por_entrega)}</td></tr>`; }).join('');
  $('tb-peaje').innerHTML = S.peajes.map(p => { const r = S.rutas.find(x => x.id === p.ruta_id) || {}; const v = veh(r.vehiculo_id) || {}; return `<tr><td class="code">${r.codigo || ''}</td><td class="code">${v.panapass_tag || ''}</td><td>${esc(p.punto)}</td><td class="num">${fmt(p.monto_estimado)}</td><td class="num">${fmt(p.monto_real)}</td><td>${p.fuera_de_ruta ? '<span class="pill p-warn">Fuera de ruta</span>' : '<span class="pill p-ok">Conciliado</span>'}</td></tr>`; }).join('');
  $('mant').innerHTML = C.filter(c => +c.desviacion_pct > umbral).map(c => { const v = veh(c.r.vehiculo_id) || {}; return `<div class="alert crit"><span class="dot"></span><div><b>${v.placa} ${v.nombre}: ${f1(+v.km_por_litro / (1 + c.desviacion_pct / 100))} km/L vs ${v.km_por_litro} esperado</b><small>Orden de mantenimiento MT-${hoy().replace(/-/g, '').slice(2)}-${v.placa.slice(-3)} creada · revisar inyectores y presión de llantas · próximo servicio adelantado</small></div></div>`; }).join('') || '<div class="note">Sin desviaciones fuera de umbral.</div>';
  const W = 520, H = 260, pl = 48, pb = 44, pt = 18, pr = 12, iw = (W - pl - pr) / C.length, max = Math.ceil(Math.max(...C.map(c => Math.max(+c.litros_esperados, +c.litros_reales))) / 5) * 5 || 5;
  let s = `<style>.ct{font:11px var(--sans);fill:#64748B}.cv{font:11px var(--mono);fill:#0F172A;font-weight:700}</style>`;
  for (let i = 0; i <= 4; i++) { const y = pt + (H - pt - pb) * (1 - i / 4); s += `<line x1="${pl}" x2="${W - pr}" y1="${y}" y2="${y}" stroke="#E2E8E4"/><text class="ct" x="${pl - 6}" y="${y + 4}" text-anchor="end">${Math.round(max * i / 4)}</text>`; }
  C.forEach((c, i) => { const v = veh(c.r.vehiculo_id) || {}; const x0 = pl + iw * i + iw * .15, bw = iw * .3, h1 = (H - pt - pb) * c.litros_esperados / max, h2 = (H - pt - pb) * c.litros_reales / max, base = H - pb; s += `<rect x="${x0}" y="${base - h1}" width="${bw}" height="${h1}" fill="#CBD5E1" rx="3"/><rect x="${x0 + bw + 4}" y="${base - h2}" width="${bw}" height="${h2}" fill="${+c.desviacion_pct > umbral ? '#DC2626' : v.color || '#16A34A'}" rx="3"/><text class="cv" x="${x0 + bw + 4 + bw / 2}" y="${base - h2 - 5}" text-anchor="middle">${f1(c.litros_reales)}</text><text class="ct" x="${pl + iw * i + iw / 2}" y="${H - pb + 16}" text-anchor="middle">${v.placa}</text><text class="ct" x="${pl + iw * i + iw / 2}" y="${H - pb + 31}" text-anchor="middle">${c.r.codigo} · +${f1(c.desviacion_pct)} %</text>`; });
  s += `<text class="ct" x="${pl}" y="${pt - 5}">Litros · gris = esperado, color = real</text>`; $('chart').innerHTML = s;
}
function renderReglas() {
  const sc = v => v === null || ['number', 'string', 'boolean'].includes(typeof v);
  $('tb-reglas').innerHTML = S.reglasRows.map(r => { const v = r.valor || {}; const ks = Object.keys(v); const simple = ks.every(k => sc(v[k])); return `<tr><td><b>${esc(r.descripcion || r.clave)}</b><br><span class="mini code">${r.clave} · ${esc(r.actualizado_por || '')}</span></td><td>${simple ? ks.map(k => `<label class="mini" style="display:block">${ks.length > 1 ? esc(k) + ' ' : ''}<input ${typeof v[k] === 'number' ? 'type="number"' : ''} data-r="${r.clave}" data-k="${k}" value="${esc(v[k])}" style="width:110px" ${puede('reglas') ? '' : 'disabled'}></label>`).join('') : '<span class="mini">Se edita en Incentivos → Metas</span>'}</td><td class="note">${esc(r.accion || '')}</td></tr>`; }).join('');
  $('reglas-perm').textContent = puede('reglas') ? `Puedes editar (${ROL_N[rolActual()]}).` : `Solo Administración, Facturación y Bodega modifican reglas (A5). Tu rol: ${ROL_N[rolActual()] || rolActual()}.`;
  document.querySelectorAll('[data-r]').forEach(i => i.onchange = async () => { if (!exige('reglas')) return; const row = S.reglasRows.find(r => r.clave === i.dataset.r); const old = row.valor[i.dataset.k]; const nv = typeof old === 'number' ? +i.value : i.value; const nuevo = Object.assign({}, row.valor, { [i.dataset.k]: nv }); await DB.update('reglas', { id: row.id }, { valor: nuevo, actualizado_por: ACTOR, updated_at: new Date().toISOString() }); await DB.audit('reglas', 'cambio', `${row.clave}.${i.dataset.k}: ${old} → ${nv} · vigente desde hoy`, ACTOR, false, row.id); toast('Regla actualizada y auditada'); await loadAll(); render(); });
  $('aud').innerHTML = S.auditoria.slice(0, 200).map(a => `<div><span>${new Date(a.created_at).toLocaleTimeString('es-PA', { hour: '2-digit', minute: '2-digit', second: '2-digit' })}</span> <b>${esc(a.entidad)}</b> ${esc(a.accion)} · ${esc(a.detalle)} <span>· ${a.automatico ? 'automático' : esc(a.actor)}</span></div>`).join(''); $('aud-n').textContent = `${S.auditoria.length} eventos`;
}
const CAT = { clientes: ['codigo', 'nombre', 'recibe_defecto', 'zona_codigo', 'direccion', 'lat', 'lng', 'geo_estado', 'ventana_inicio', 'ventana_fin', 'tiempo_servicio_min', 'ejecutivo', 'credito_bloqueado', 'zoho_account_id'], articulos: ['sku', 'nombre', 'categoria', 'precio', 'peso_kg', 'volumen_m3', 'unidades_por_caja', 'fragil', 'ubicacion', 'codigo_barras'], vehiculos: ['placa', 'nombre', 'tipo', 'anio', 'mes_placa', 'municipio', 'combustible', 'activo', 'cap_valor', 'cap_peso_kg', 'cap_volumen_m3', 'cap_cajas', 'cap_posiciones', 'km_por_litro', 'panapass_tag', 'conductor', 'ayudante', 'color'], personas: ['nombre', 'rol', 'telefono', 'pin'], pedidos: ['numero_so', 'numero_factura', 'cliente_codigo', 'fecha', 'valor', 'peso_kg', 'volumen_m3', 'cajas', 'prioridad', 'estado'] };
const KEY = { clientes: 'codigo', articulos: 'sku', vehiculos: 'placa', personas: 'nombre', pedidos: 'numero_so' };
function renderCatalogo() {
  if (S.catTab === 'rutas') { $('ia-dir-panel').innerHTML = ''; return renderRutasCat(); }
  if (S.catTab === 'encomiendas' && typeof renderEncomiendasCat === 'function') { $('ia-dir-panel').innerHTML = ''; return renderEncomiendasCat(); }
  if (S.catTab === 'causas') { $('ia-dir-panel').innerHTML = ''; return renderCausasCat(); }
  if (S.catTab === 'causas_cobro') { $('ia-dir-panel').innerHTML = ''; return renderCausasCobroCat(); }
  if (typeof CATX !== 'undefined' && CATX[S.catTab]) { $('ia-dir-panel').innerHTML = ''; return renderCatX(S.catTab); }
  const t = S.catTab; const cols = CAT[t]; let todas = t === 'pedidos' ? S.pedidos.map(p => Object.assign({}, p, { cliente_codigo: (cli(p.cliente_id) || {}).codigo })) : S[t];
  // P2 (8-dic-2026): búsqueda y pintado por páginas (200 filas + «Ver más»). Antes se pintaban todas las filas (≈54 mil nodos).
  const bq = $('cat-busca'); if (bq && !bq.dataset.ok) { bq.dataset.ok = 1; let tq; bq.oninput = () => { clearTimeout(tq); tq = setTimeout(() => { S.catLim = 200; renderCatalogo(); }, 250); }; }
  const qn = x => String(x ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase(); const q = qn(bq && bq.value).trim();
  if (q) todas = todas.filter(r => cols.some(c => qn(r[c]).includes(q)));
  if (S.catTabPint !== t) { S.catTabPint = t; S.catLim = 200; }
  const lim = S.catLim || 200; const rows = todas.slice(0, lim);
  const vEd = t === 'vehiculos' && puede('catalogo.editar');   // 11-dic-2026 (Miguel): editar vehículos desde el catálogo
  $('cat-table').querySelector('thead').innerHTML = '<tr>' + cols.map(c => `<th>${c}</th>`).join('') + (vEd ? '<th><button class="btn xs" data-vnew="1">+ Nuevo</button></th>' : '') + '</tr>';
  $('cat-mas').innerHTML = todas.length > lim ? `<button class="btn sec sm" id="cat-mas-b">Ver ${Math.min(500, todas.length - lim)} más (${todas.length - lim} restantes)</button>` : '';
  if ($('cat-mas-b')) $('cat-mas-b').onclick = () => { S.catLim = lim + 500; renderCatalogo(); };
  $('cat-table').querySelector('tbody').innerHTML = rows.map(r => '<tr>' + cols.map(c => `<td class="${typeof r[c] === 'number' ? 'num' : ''}">${t === 'clientes' && c === 'recibe_defecto' && puede('catalogo.editar') ? `<input data-rd="${r.id}" value="${esc(r[c] || '')}" maxlength="80" placeholder="Quién recibe" style="width:150px;font-size:12px">` : c === 'geo_estado' ? `<span class="badge-geo">${esc(r[c])}</span>` : c === 'color' ? `<i style="display:inline-block;width:14px;height:14px;border-radius:4px;background:${r[c]}"></i>` : esc(r[c] === true ? 'sí' : r[c] === false ? 'no' : r[c] ?? '')}</td>`).join('') + (vEd ? `<td><button class="btn sec xs" data-vedit="${r.id}">Editar</button></td>` : '') + '</tr>').join('');
  const pend = S.clientes.filter(c => c.lat == null || ['pendiente', 'dudosa'].includes(c.geo_estado)).length;
  $('cat-note').textContent = (todas.length > rows.length ? `${rows.length} de ${todas.length} registros` : `${todas.length} registros`) + (q ? ' que coinciden' : '') + (t === 'clientes' ? ` · ${pend} direcciones pendientes de geocodificar/validar · ${S.clientes.filter(c => c.geo_estado === 'aproximada').length} con coordenada aproximada` : '');
  if (vEd) { document.querySelectorAll('[data-vedit]').forEach(b => b.onclick = () => editarVehiculo(b.dataset.vedit)); const bn = document.querySelector('[data-vnew]'); if (bn) bn.onclick = () => editarVehiculo(null); }
  const tb = $('cat-table').querySelector('tbody'); if (!tb.dataset.rd) { tb.dataset.rd = 1; tb.addEventListener('change', e => { const i = e.target.closest && e.target.closest('[data-rd]'); if (i) guardarRecibe(i); }); }   // P2: un solo manejador delegado
  async function guardarRecibe(i) { const c = S.clientes.find(x => x.id === i.dataset.rd); const v = i.value.trim() || null; if (!c || (c.recibe_defecto || null) === v) return;
    try { const r = await DB.update('clientes', { id: c.id }, { recibe_defecto: v }); if (DB.getMode() === 'supabase' && (!r || !r.length)) throw new Error('la base no aceptó el cambio'); await DB.audit('clientes', 'recibe_defecto', `${c.codigo} ${c.nombre}: ${c.recibe_defecto || '—'} → ${v || '—'}`, ACTOR, false, c.id); c.recibe_defecto = v; toast(`Recibe por defecto en ${c.nombre}: ${v || '(vacío)'}`); }
    catch (e) { i.value = c.recibe_defecto || ''; toast('No se pudo guardar: ' + (e.message || e)); } }
  $('templates').innerHTML = Object.keys(CAT).map(k => `<button class="btn sec sm" data-tpl="${k}">${k}.csv</button>`).join('');
  document.querySelectorAll('[data-tpl]').forEach(b => b.onclick = () => download(`${b.dataset.tpl}.csv`, Papa.unparse({ fields: CAT[b.dataset.tpl], data: [] })));
  renderIaDir();
}
function download(name, text) { const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([text], { type: 'text/csv' })); a.download = name; a.click(); }
async function importCSV(file) {
  if (!exige('catalogo.editar')) return;
  if (S.catTab === 'rutas') { toast('Las rutas se crean y editan con los botones de la tabla, no por CSV.'); return; }
  if (S.catTab === 'causas' || S.catTab === 'causas_cobro' || (typeof CATX !== 'undefined' && CATX[S.catTab])) { toast('Las causas se crean y editan con los botones de la tabla, no por CSV.'); return; }
  const t = S.catTab; Papa.parse(file, { header: true, skipEmptyLines: true, dynamicTyping: true, complete: async res => {
    const rows = res.data; let n = 0;
    if (t === 'pedidos') { const byCod = {}; S.clientes.forEach(c => byCod[c.codigo] = c.id); const ped = rows.filter(r => byCod[r.cliente_codigo]).map(r => ({ numero_so: String(r.numero_so), numero_factura: r.numero_factura, cliente_id: byCod[r.cliente_codigo], fecha: r.fecha || hoy(), prioridad: r.prioridad || 3, valor: +r.valor, peso_kg: +r.peso_kg || 0, volumen_m3: +r.volumen_m3 || 0, cajas: +r.cajas || 0, estado: 'pendiente_validar' })); await DB.upsert('pedidos', ped, 'numero_so'); n = ped.length; }
    else { const clean = rows.map(r => { const o = {}; CAT[t].forEach(c => { if (t === 'vehiculos' && c === 'conductor') return; /* el conductor se cambia en «Cambio de conductor» (historial) */ if (r[c] !== undefined && r[c] !== '') o[c] = r[c]; }); if (t === 'clientes' && (o.lat == null)) o.geo_estado = 'pendiente'; return o; }).filter(o => o[KEY[t]]); await DB.upsert(t, clean, KEY[t]); n = clean.length; }
    await DB.audit(t, 'importacion_csv', `${n} registros importados desde ${file.name}`, ACTOR, false); toast(`${n} registros importados`); await loadAll(); render(); } });
}
async function geocodePendientes() {
  if (!exige('catalogo.editar')) return;
  const pend = S.clientes.filter(c => c.lat == null || c.geo_estado === 'pendiente'); if (!pend.length) { toast('No hay direcciones pendientes'); return; }
  toast(`Geocodificando ${pend.length} direcciones (1/s)…`); let ok = 0;
  for (const c of pend) { const g = await GEO.geocode(c.direccion || c.nombre); if (g) { await DB.update('clientes', { id: c.id }, { lat: g.lat, lng: g.lng, geo_estado: 'automatica' }); ok++; } await GEO.sleep(1100); }
  await DB.audit('clientes', 'geocodificacion', `${ok}/${pend.length} direcciones geocodificadas con OpenStreetMap`, 'Admin DGP', false); toast(`${ok} direcciones geocodificadas`); await loadAll(); render();
}
function renderConfig() {
  const cfg = DB.getCfg(); $('cfg-url').value = cfg.url || ''; $('cfg-key').value = cfg.key || '';
  const m = DB.getMode(); $('mode-txt').textContent = m === 'supabase' ? 'Supabase conectado' : 'Modo local (este navegador)'; $('mode-dot').className = 'dot' + (m === 'supabase' ? '' : ' off');
  $('cfg-msg').textContent = m === 'supabase' ? `Conectado a ${cfg.url}` : (DB.lastError ? 'No se pudo conectar: ' + DB.lastError + ' · usando modo local' : 'Sin conexión configurada · modo local');
  const ai = AI.cfg(); $('ai-endpoint').value = ai.endpoint || ''; $('ai-key').value = ai.key || ''; $('ai-model').value = ai.model || ''; $('ai-msg').textContent = 'Modo actual: ' + AI.modo();
  const url = new URL('conductor.html', location.href).href; $('url-conductor').textContent = url;
  if (!$('qr').dataset.done && window.QRCode) { new QRCode($('qr'), { text: url, width: 140, height: 140 }); $('qr').dataset.done = 1; }
}
function renderUsuario() {
  if (Auth.activo) {
    const f = Auth.perfil; const box = $('user-box');
    if (box && !box.dataset.done) {
      box.innerHTML = `<div class="ub-av">${esc((f.nombre || f.email || '?').split(' ').map(x => x[0]).slice(0, 2).join(''))}</div><div class="ub-tx"><b>${esc(f.nombre || f.email)}</b><small>${esc(f.rol_nombre || ROL_N[f.rol] || f.rol)}</small></div><button class="ub-b" id="b-clave" title="Cambiar contraseña" aria-label="Cambiar contraseña"><svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2"><rect x="4" y="11" width="16" height="10" rx="2"/><path d="M8 11V7a4 4 0 018 0v4"/></svg></button><button class="ub-b" id="b-salir" title="Cerrar sesión" aria-label="Cerrar sesión"><svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2"><path d="M9 21H5a2 2 0 01-2-2V5a2 2 0 012-2h4M16 17l5-5-5-5M21 12H9"/></svg></button>`;
      box.dataset.done = 1; box.hidden = false; $('b-salir').onclick = () => Auth.logout(); $('b-clave').onclick = () => Auth.cambiarClave();
      const lab = document.querySelector('label.user'); if (lab) lab.remove();
    }
    return;
  }
  const sel = $('user-sel'); if (!sel) return; const ofi = S.personas.filter(p => !['conductor', 'ayudante'].includes(p.rol));
  if (!ofi.some(p => p.nombre === ACTOR) && ofi[0]) ACTOR = ofi[0].nombre;
  sel.innerHTML = ofi.map(p => `<option value="${esc(p.nombre)}">${esc(p.nombre)} · ${ROL_N[p.rol] || p.rol}</option>`).join(''); sel.value = ACTOR;
}
/* Menú según permisos: oculta las vistas sin "ver.<vista>" y las acciones de demostración en producción. */
function aplicarPermisosUI() {
  document.querySelectorAll('.nav button[data-v]').forEach(b => { b.hidden = !puede('ver.' + b.dataset.v); });
  document.querySelectorAll('[data-perm]').forEach(e => { e.hidden = !e.dataset.perm.split('|').some(puede); });
  document.querySelectorAll('[data-demo]').forEach(e => { e.hidden = PROD; });
  if (!puede('ver.' + S.view)) { const first = document.querySelector('.nav button[data-v]:not([hidden])'); if (first) nav(first.dataset.v); }
  const ver = $('foot-ver'); if (ver) ver.textContent = (window.DGP_CONFIG && DGP_CONFIG.version) || '3.0';
}
// ===================== MAPA =====================
function initMap() {
  map = L.map('map', { zoomControl: true, scrollWheelZoom: false }).setView([8.99, -79.55], 11);
  L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', { attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>', maxZoom: 19 }).addTo(map);
  layers.clientes = L.layerGroup().addTo(map); layers.bodega = L.layerGroup().addTo(map); layers.rutasG = L.layerGroup().addTo(map); layers.vehG = L.layerGroup().addTo(map);
}
function drawMap() {
  if (!map) return; layers.clientes.clearLayers(); layers.bodega.clearLayers(); layers.rutasG.clearLayers(); layers.vehG.clearLayers();
  const B = S.bodega; if (B) L.marker([+B.lat, +B.lng], { icon: L.divIcon({ className: '', html: '<div class="mk-bodega"><svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><path d="M3 9l9-6 9 6v11H3z"/><path d="M9 20v-7h6v7"/></svg></div>', iconSize: [34, 34], iconAnchor: [17, 17] }), zIndexOffset: 1000 }).bindPopup(`<b>${B.nombre}</b>${B.direccion}`).addTo(layers.bodega);
  const rutaDeCli = {}; S.pedidos.forEach(p => { if (p.ruta_id) rutaDeCli[p.cliente_id] = S.rutas.find(r => r.id === p.ruta_id); });
  S.clientes.forEach(c => { if (c.lat == null) return; const ps = S.pedidos.filter(p => p.cliente_id === c.id); const st = ps[0] ? ps[0].estado : ''; const r = rutaDeCli[c.id]; const v = r ? veh(r.vehiculo_id) : null; if (r && hidden.has(r.id)) return;
    const col = st === 'en_excepcion' ? '#DC2626' : v ? v.color : ['diferido', 'pendiente_autorizacion'].includes(st) ? '#D97706' : st === 'elegible' ? '#16A34A' : '#94A3B8';
    const seq = r ? (S.paradas.find(p => p.ruta_id === r.id && p.cliente_id === c.id) || {}).secuencia : null; const parada = r ? S.paradas.find(p => p.ruta_id === r.id && p.cliente_id === c.id) : null;
    const done = parada && ['atendida', 'parcial', 'no_entregada'].includes(parada.estado);
    L.marker([+c.lat, +c.lng], { icon: L.divIcon({ className: '', html: `<div class="mk" style="background:${col};${done ? 'opacity:.55' : ''}"><span>${seq || ''}</span></div>`, iconSize: [26, 26], iconAnchor: [13, 26], popupAnchor: [0, -24] }) }).bindPopup(`<b>${esc(c.nombre)}</b>${esc(c.direccion || '')}<br>${ps.map(p => `${p.numero_so} · B/. ${fmt(p.valor)} · ${(EST[p.estado] || [p.estado])[0]}`).join('<br>')}${r ? `<br><b style="color:${col}">${r.codigo} · parada ${seq}${parada ? ' · ETA ' + parada.eta : ''}</b>` : ''}${c.geo_estado !== 'validada' ? `<br><span style="color:#64748B">coordenada ${c.geo_estado} · validar</span>` : ''}`).addTo(layers.clientes); });
  S.rutas.forEach(r => { if (hidden.has(r.id)) return; const v = veh(r.vehiculo_id) || {}; const st = S.paradas.filter(p => p.ruta_id === r.id).sort((a, b) => a.secuencia - b.secuencia); const pts = r.geometria && r.geometria.length ? r.geometria : [[+B.lat, +B.lng], ...st.map(s => [+s.lat, +s.lng]), [+B.lat, +B.lng]];
    L.polyline(pts, { color: '#fff', weight: 7, opacity: .9 }).addTo(layers.rutasG); L.polyline(pts, { color: v.color || '#16A34A', weight: 4, opacity: .95, dashArray: r.estado === 'simulada' ? '8 8' : null }).bindPopup(`<b>${r.codigo} · ${v.placa}</b>${r.conductor} · ${f1(r.km_plan)} km · ${st.filter(s => s.tipo === 'entrega').length} entregas`).addTo(layers.rutasG);
    if (['liberada', 'en_ruta'].includes(r.estado)) { const pos = S.posiciones.filter(p => p.ruta_id === r.id).slice(-1)[0]; const cur = st.find(s => s.estado === 'en_sitio') || st.filter(s => ['atendida', 'parcial', 'no_entregada'].includes(s.estado)).slice(-1)[0]; const ll = pos ? [+pos.lat, +pos.lng] : cur ? [+cur.lat, +cur.lng] : [+B.lat, +B.lng]; L.marker(ll, { icon: L.divIcon({ className: '', html: `<div class="mk-veh" style="background:${v.color}"></div>`, iconSize: [18, 18], iconAnchor: [9, 9] }), zIndexOffset: 900 }).bindPopup(`<b>${v.placa} · ${r.conductor}</b>${pos ? 'Posición GPS ' + new Date(pos.ts).toLocaleTimeString('es-PA') : 'Última parada conocida'}`).addTo(layers.vehG); } });
  $('map-chips').innerHTML = `<span class="chip"><i style="background:#0F172A"></i>Bodega</span><span class="chip"><i style="background:#DC2626"></i>Excepción</span>` + S.rutas.map(r => { const v = veh(r.vehiculo_id) || {}; return `<span class="chip ${hidden.has(r.id) ? 'off' : ''}" data-rt="${r.id}"><i style="background:${v.color}"></i>${r.codigo} ${v.placa}</span>`; }).join('');
  document.querySelectorAll('[data-rt]').forEach(c => c.onclick = () => { hidden.has(c.dataset.rt) ? hidden.delete(c.dataset.rt) : hidden.add(c.dataset.rt); drawMap(); });
  if (!drawMap._fit && S.clientes.length) { const pts = S.clientes.filter(c => c.lat != null).map(c => [+c.lat, +c.lng]); if (B) pts.push([+B.lat, +B.lng]); map.fitBounds(pts, { padding: [24, 24] }); drawMap._fit = true; }
}
// ===================== EVENTOS UI =====================
document.querySelectorAll('.nav button').forEach(b => b.onclick = () => nav(b.dataset.v));
$('ped-tabs').querySelectorAll('button').forEach(b => b.onclick = () => { S.pedTab = b.dataset.t; $('ped-tabs').querySelectorAll('button').forEach(x => x.classList.toggle('on', x === b)); render(); });
$('cat-tabs').querySelectorAll('button').forEach(b => b.onclick = () => { S.catTab = b.dataset.t; $('cat-tabs').querySelectorAll('button').forEach(x => x.classList.toggle('on', x === b)); renderCatalogo(); });
if ($('user-sel')) $('user-sel').onchange = e => { ACTOR = e.target.value; try { localStorage.setItem('dgp_user', ACTOR); } catch (x) { } toast(`Usuario: ${ACTOR} (${ROL_N[rolActual()]})`); render(); };
{ const cambiar = f => { if (!f) return; S.planFecha = f; render(); };
  $('plan-fecha').onchange = e => cambiar(e.target.value); $('plan-dprev').onclick = () => cambiar(sumarDias(planFecha(), -1));
  $('plan-dnext').onclick = () => cambiar(sumarDias(planFecha(), 1)); $('plan-dhoy').onclick = () => cambiar(hoy()); }
$('b-validar').onclick = validar; $('b-plan').onclick = () => planificar(); $('b-aprobar').onclick = () => aprobar(); $('b-liberar').onclick = () => liberar(); $('m-ruta').onchange = renderManif; $('b-cerrar').onclick = cerrar;
$('b-print').onclick = imprimirManifiesto; $('b-ir-verif').onclick = () => { const b = document.querySelector('.nav button[data-v="verif"]'); if (b) b.click(); };
[['f-chofer', 'chofer'], ['f-ruta', 'ruta'], ['f-estado-ruta', 'estadoRuta'], ['f-estado', 'estado'], ['f-inc', 'inc']].forEach(([id, k]) => $(id).onchange = () => { SEG[k] = $(id).value; renderSeguimiento(); });
$('f-clear').onclick = () => { Object.keys(SEG).forEach(k => SEG[k] = ''); ['f-chofer', 'f-ruta', 'f-estado-ruta', 'f-estado', 'f-inc'].forEach(id => $(id).value = ''); renderSeguimiento(); };
$('b-geocode').onclick = geocodePendientes; $('csv-file').onchange = e => { if (e.target.files[0]) importCSV(e.target.files[0]); e.target.value = ''; };
$('b-export').onclick = () => (typeof CATX !== 'undefined' && CATX[S.catTab]) ? catxExportar(S.catTab) : S.catTab === 'causas_cobro' ? download(`causas_no_cobro_${hoy()}.csv`, Papa.unparse({ fields: ['codigo', 'nombre', 'requiere_nota', 'orden', 'activa'], data: cbCausasCat().map(c => [c.codigo, c.nombre, !!c.requiere_nota, c.orden ?? '', c.activa !== false]) })) : S.catTab === 'causas' ? download(`causas_resolucion_${hoy()}.csv`, Papa.unparse({ fields: ['codigo', 'nombre', 'requiere_nota', 'orden', 'activa'], data: causasOrdenadas().map(c => [c.codigo, c.nombre, !!c.requiere_nota, c.orden, c.activa !== false]) })) : S.catTab === 'rutas' ? download(`rutas_${hoy()}.csv`, Papa.unparse({ fields: ['codigo', 'nombre', 'dias', 'tipo', 'color', 'zoho_valor', 'orden', 'activa'], data: rutasOrdenadas().map(z => [z.codigo, z.nombre, diasTxt(z.dias), z.tipo, z.color, z.zoho_valor, z.orden, z.activa !== false]) })) : download(`${S.catTab}_${hoy()}.csv`, Papa.unparse({ fields: CAT[S.catTab], data: (S.catTab === 'pedidos' ? S.pedidos.map(p => Object.assign({}, p, { cliente_codigo: (cli(p.cliente_id) || {}).codigo })) : S[S.catTab]).map(r => CAT[S.catTab].map(c => r[c])) }));
$('b-cfg').onclick = () => { DB.saveCfg({ url: $('cfg-url').value.trim(), key: $('cfg-key').value.trim() }); location.reload(); };
$('b-cfg-local').onclick = () => { DB.saveCfg({ url: '', key: '' }); location.reload(); }; // {} no anulaba la URL de config.js
$('b-ai-save').onclick = () => { AI.save({ endpoint: $('ai-endpoint').value.trim(), key: $('ai-key').value.trim(), model: $('ai-model').value.trim() }); $('ai-msg').textContent = 'Guardado · modo ' + AI.modo(); toast('Configuración de IA guardada'); };
$('b-ia-dir').onclick = iaDirecciones;
$('b-reset').onclick = async () => { if (!exige('sistema.reset')) return; if (!confirm('¿Reiniciar la operación del día? Se borran rutas, manifiestos, eventos y costos.')) return; await DB.resetOperacion(); scanLog.length = 0; drawMap._fit = false; toast('Operación reiniciada'); await loadAll(); render(); nav('torre'); };
// ===================== INICIO =====================
window.addEventListener('DOMContentLoaded', async function () { // espera a salida.js e incentivos.js
  try { await Auth.init({ valida: f => f.permisos.some(x => x.startsWith('ver.')), textoSinAcceso: 'Tu rol solo usa la app del conductor. Ábrela desde el teléfono: …/conductor.html' }); } catch (e) { return; } // sin sesión: queda la pantalla de inicio de sesión
  if (Auth.activo) ACTOR = Auth.perfil.nombre || Auth.perfil.email;
  try { await DB.init(); } catch (e) { $('mode-txt').textContent = 'Sin conexión con la base'; document.querySelector('.main').innerHTML = `<div class="card" style="margin:40px auto;max-width:560px"><h2>No hay conexión con la base de datos</h2><p class="note">${esc(e.message || e)}</p><p class="note">En producción la torre no trabaja sin base de datos para no perder información. Reintenta en unos minutos.</p><button class="btn pri" data-accion="recargar">Reintentar</button></div>`; return; }
  initMap(); await loadAll(); aplicarPermisosUI(); render();
  $('ctx-sync').textContent = DB.getMode() === 'supabase' ? 'Sincronizado con Supabase' : 'Modo local';
  setInterval(() => { if (['torre', 'mesa', 'seguimiento', 'verif', 'avisos', 'conductores'].includes(S.view) && !document.hidden) refreshLive().catch(console.warn); }, DB.getMode() === 'supabase' ? 10000 : 4000);
});

/* 11-dic-2026 (Miguel): administración cierra un cliente de la app del conductor cuando comprueba que el chofer está en sitio
   (GPS, llamada…). Solo entrega total o no entregada; sin firma: nombre de quien recibe + nota. La base lo exige y lo marca
   (registrar_entrega con cierre_admin, firma_de = 'administracion'). */
function cerrarParadaAdmin(id) {
  if (!exige('seguimiento.incidencias')) return;
  const s = S.paradas.find(x => x.id === id); if (!s) return; const r = S.rutas.find(x => x.id === s.ruta_id) || {}; const c = cli(s.cliente_id) || {}; const p = S.pedidos.find(x => x.id === s.pedido_id) || {};
  const causas = typeof causasEntregaPara === 'function' ? causasEntregaPara(S.causasEntrega || [], 'no_entrega') : [];
  modal(`<div class="hd"><div><h2>Cerrar cliente · ${esc(c.nombre || '')}</h2><div class="mini">${esc(r.codigo || '')} · ${esc(r.conductor || '')} · parada ${s.secuencia} · ${esc(p.numero_factura || p.numero_so || '')} · B/. ${fmt(p.valor || 0)}</div></div></div>
  <div class="alert warn" style="margin-bottom:10px"><span class="dot"></span><div><b>Cierre desde administración, sin firma</b><div class="mini">Úsalo solo cuando comprobaste que el chofer está en sitio. Queda marcado y auditado con tu nombre; la entrega parcial se registra desde la app del conductor.</div></div></div>
  <label class="mini" style="display:block"><input type="radio" name="sca-res" value="total" checked> Entrega total</label>
  <label class="mini" style="display:block;margin-top:4px"><input type="radio" name="sca-res" value="no"> No entregada</label>
  <label class="f" id="sca-rec-box" style="margin-top:8px">Nombre de quien recibe *<input id="sca-rec" maxlength="80"></label>
  <label class="f" id="sca-causa-box" style="margin-top:8px" hidden>Causa de la no entrega *<select id="sca-causa"><option value="">Elige la causa…</option>${causas.map(x => `<option value="${esc(x.codigo)}">${esc(x.nombre)}</option>`).join('')}</select></label>
  <label class="f" id="sca-fecha-box" style="margin-top:8px" hidden>¿El cliente pidió otra fecha de entrega? (opcional)<input id="sca-fecha" type="date" min="${hoy()}"><span class="mini">En blanco: sigue en el camión y va primero en su próximo viaje. Con fecha: va primero ese día.</span></label>
  <label class="f" style="margin-top:8px">Cómo se comprobó que el chofer está en sitio *<input id="sca-nota" maxlength="200" placeholder="Ej.: GPS en el cliente a las 10:40 y llamada con el chofer"></label>
  <div class="form-err" id="sca-err" hidden></div>
  <div class="row" style="margin-top:14px;justify-content:flex-end"><button class="btn sec" id="sca-cancel">Cancelar</button><button class="btn" id="sca-ok">Cerrar cliente</button></div>`);
  const res = () => (document.querySelector('input[name="sca-res"]:checked') || {}).value;
  document.querySelectorAll('input[name="sca-res"]').forEach(x => x.onchange = () => { const no = res() === 'no'; $('sca-rec-box').hidden = no; $('sca-causa-box').hidden = !no; $('sca-fecha-box').hidden = !no; });
  $('sca-cancel').onclick = closeModal;
  $('sca-ok').onclick = async () => {
    const rr = res(), rec = $('sca-rec').value.trim(), nota = $('sca-nota').value.trim(); const cs = causas.find(x => x.codigo === $('sca-causa').value);
    if (rr === 'total' && rec.length < 2) return formError('sca-err', 'Escribe el nombre de quien recibe.', 'sca-rec');
    if (rr === 'no' && !cs) return formError('sca-err', 'Elige la causa de la no entrega.', 'sca-causa');
    if (nota.length < 3) return formError('sca-err', 'Explica cómo se comprobó que el chofer está en sitio.', 'sca-nota');
    const fr = rr === 'no' ? $('sca-fecha').value : '';   // 15-dic-2026: fecha que pidió el cliente (opcional)
    if (fr && fr < hoy()) return formError('sca-err', 'La fecha pedida no puede ser anterior a hoy.', 'sca-fecha');
    const resultado = rr === 'total' ? `Entrega total · cerrada por administración (${ACTOR}): ${nota}` : `No entregada · ${cs.nombre}${fr ? ` · el cliente pide entrega el ${fmtFecha(fr)}` : ''} · cerrada por administración (${ACTOR}): ${nota}`;
    try {
      await DB.rpc('registrar_entrega', { parada: s.id, resultado: rr, datos: { cierre_admin: true, nota_admin: nota, receptor: rr === 'total' ? rec : null, resultado, fecha_reprogramada: fr || null }, lineas: [] });
    } catch (e) { return formError('sca-err', 'No se pudo cerrar: ' + (e.message || e)); }
    try { await DB.update('rutas', { id: r.id }, { version: (+r.version || 1) + 1 }); } catch (e) { console.warn('versión del viaje', e); }   // la app del conductor se recarga
    await DB.audit('paradas', 'cierre_administracion', `${r.codigo || ''} · ${c.nombre || ''} · ${p.numero_factura || p.numero_so || ''}: ${resultado}`, ACTOR, false, s.id);
    if (rr === 'no') await DB.alerta('no_entrega', 'alta', `${r.codigo || ''} · ${c.nombre || ''}: no entregada (cerrada por administración)`, `${p.numero_factura || p.numero_so || ''}: ${cs.nombre}. ${nota}. Acción para ${c.ejecutivo || 'el ejecutivo'}.`, 'pedido', c.ejecutivo || 'Gerente de operaciones');
    closeModal(); toast(`${c.nombre || 'Cliente'} cerrado`); await loadAll(); render();
  };
}
