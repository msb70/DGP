/* DGP · App del conductor (PWA, offline-first) */
const $ = id => document.getElementById(id);
const esc = s => String(s ?? '').replace(/[&<>"'`]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;', '`': '&#96;' }[c]));   // C1: también comillas simples
const hhmm = m => { const t = ((Math.round(m) % 1440) + 1440) % 1440; return `${String(Math.floor(t / 60)).padStart(2, '0')}:${String(t % 60).padStart(2, '0')}`; }; // TIME-001: se redondea el total antes de separar (nunca minuto 60); pasada la medianoche vuelve a 00:00
const tmin = s => { if (!s) return 0; const [a, b] = s.split(':').map(Number); return a * 60 + b; };
// Minutos del día en hora de Panamá (los avisos al cliente nunca usan la hora del teléfono si está en otra zona)
const hoyPA = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Panama' }).format(new Date());
const fmtF = f => { const m = String(f || '').match(/^(\d{4})-(\d{2})-(\d{2})/); return m ? `${m[3]}/${m[2]}/${m[1]}` : (f || ''); };   // 8-dic: dd/mm/aaaa
const minPanama = () => tmin(new Date().toLocaleTimeString('en-GB', { timeZone: 'America/Panama', hour: '2-digit', minute: '2-digit', hour12: false }));
const fmt = n => (+n || 0).toLocaleString('es-PA', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const toast = t => { const e = $('toast'); e.textContent = t; e.classList.add('on'); clearTimeout(e._t); e._t = setTimeout(() => e.classList.remove('on'), 2800); };
let S = { paquetes: [], vehiculos: [], conductor: null, rutas: [], todas: [], paradasTodas: [], incidencias: [], ruta: null, paradas: [], clientes: [], pedidos: [], lineas: [], articulos: [], reglas: {}, bodega: null, simOffline: false, screen: 'home', form: {} };
// -------- cola offline --------
const PROD = !!(window.DGP_CONFIG && window.DGP_CONFIG.produccion);
/* Errores que no se arreglan reintentando (permiso, datos inválidos): el evento pasa a "no sincronizados" y no bloquea la cola. */
const permanente = e => { const c = String((e && e.code) || ''); return c === '42501' || c.startsWith('23') || c.startsWith('22') || /^PGRST(1|2)/.test(c); };
const Q = {
  get key() { return 'dgp_queue' + (window.Auth && Auth.activo ? '_' + Auth.perfil.id : ''); },
  /* 11-dic-2026: lista de rechazados («sin sincronizar») a prueba de memoria llena. Antes bury() escribía sin try/catch: cada
     rechazo guardaba la operación completa (fotos y firma en base64, ~370 KB por entrega) y los reintentos de la misma entrega
     se acumulaban hasta llenar el almacenamiento (≈5 MB). Entonces bury() lanzaba QuotaExceededError y la entrega no quedaba
     ni en la base ni en el teléfono («No se guardó: Failed to execute 'setItem'… exceeded the quota»).
     Ahora: un solo registro por operación (el reintento sustituye al anterior), si no cabe se liberan las copias de trabajo y,
     como último recurso, la lista queda en memoria con aviso al conductor. bury() nunca lanza. */
  deadMem: null,
  dead() { if (this.deadMem) return this.deadMem.slice(); try { return JSON.parse(localStorage.getItem(this.key + '_err') || '[]'); } catch (e) { return []; } },
  clave(op) {
    if (!op) return null; const a = op.args || {};
    if (op.fn === 'rpc') return 'rpc:' + op.name + ':' + (a.parada || a.cid || a.id || a.rid || JSON.stringify(a).slice(0, 300));
    if (op.fn === 'update') return 'upd:' + op.table + ':' + JSON.stringify(op.match || {}) + ':' + Object.keys(op.patch || {}).sort().join(',');
    if (op.fn === 'insert') { const ids = (Array.isArray(op.rows) ? op.rows : [op.rows]).map(r => r && r.id).filter(Boolean); return ids.length ? 'ins:' + op.table + ':' + ids.join(',') : null; }
    return null;
  },
  saveDead(d) {
    const txt = JSON.stringify(d);
    try { localStorage.setItem(this.key + '_err', txt); this.deadMem = null; return true; } catch (e) {
      try { Object.keys(localStorage).filter(k => k.startsWith('dgp_snap_')).forEach(k => localStorage.removeItem(k)); localStorage.setItem(this.key + '_err', txt); this.deadMem = null; return true; }
      catch (e2) { this.deadMem = d.slice(); toast('Memoria del teléfono llena: NO cierres la app. Avisa a la oficina de los cambios sin sincronizar.'); return false; }
    }
  },
  /* Teléfonos que ya tienen la lista llena de copias del mismo rechazo: se deja una por operación (la más reciente) al arrancar. */
  compactar() { try { const d = this.dead(); if (d.length < 2) return; const vistos = new Set(); const out = []; for (let i = d.length - 1; i >= 0; i--) { const k = this.clave(d[i]); if (k && vistos.has(k)) continue; if (k) vistos.add(k); out.unshift(d[i]); } if (out.length < d.length) this.saveDead(out); } catch (e) { } },
  bury(op, e) {
    try {
      const k = this.clave(op); const { qid, ...limpio } = op;
      const d = this.dead().filter(x => !k || this.clave(x) !== k);
      d.push(Object.assign({ error: (window.Auth ? Auth.errorTexto(e) : (e && e.message) || String(e)), detalle_error: String((e && e.message) || '').slice(0, 300), ts_rechazo: new Date().toISOString() }, limpio));
      this.saveDead(d.slice(-200));
    } catch (x) { console.error('[DGP] bury', x); }
  },
  /* A4 (8-dic-2026): cola con candado y a prueba de memoria llena.
     · Todas las escrituras de la cola pasan por lock(): un flush y un push simultáneos ya no se pisan (antes el flush guardaba su
       copia de la lista y borraba los eventos que el conductor había añadido mientras tanto).
     · Cada evento lleva qid: el flush quita de la cola exactamente el que se guardó.
     · Si el almacenamiento está lleno (QuotaExceededError) se liberan las copias de trabajo (dgp_snap_*) y se reintenta; si aun
       así no cabe, la cola sigue en memoria y se avisa al conductor de que no cierre la app hasta tener señal. */
  mem: null, _cad: Promise.resolve(),
  lock(fn) { const p = this._cad.then(fn, fn); this._cad = p.catch(() => { }); return p; },
  list() { if (this.mem) return this.mem.slice(); try { return JSON.parse(localStorage.getItem(this.key) || '[]'); } catch (e) { return []; } },
  save(l) {
    const txt = JSON.stringify(l);
    try { localStorage.setItem(this.key, txt); this.mem = null; return true; } catch (e) {
      try { Object.keys(localStorage).filter(k => k.startsWith('dgp_snap_')).forEach(k => localStorage.removeItem(k)); localStorage.setItem(this.key, txt); this.mem = null; return true; }
      catch (e2) { this.mem = l.slice(); toast('Memoria del teléfono llena: NO cierres la app hasta tener señal (los eventos están pendientes de enviar).'); return false; }
    }
  },
  quitar(qid) { const l = this.list().filter(o => o.qid !== qid); this.save(l); },
  online() { return navigator.onLine && !S.simOffline; },
  async run(op) { if (op.fn === 'rpc') return DB.rpc(op.name, op.args); if (op.fn === 'insert') { const r = await DB.insert(op.table, op.rows, { idempotente: true }); if (op.table === 'notificaciones') DB.despachar(r); return r; } if (op.fn === 'update') return DB.update(op.table, op.match, op.patch); },
  /* FUN-06: cada fila recibe su id ANTES del primer intento; si se pierde la respuesta tras guardar, el reintento reutiliza el id y no duplica. */
  conId(op) { if (op.fn === 'insert' && !['auditoria', 'posiciones', 'sync_log'].includes(op.table)) op.rows = (Array.isArray(op.rows) ? op.rows : [op.rows]).map(r => r.id ? r : Object.assign({ id: DB.uuid() }, r)); return op; },
  async push(op) { this.conId(op); if (this.online()) { try { await this.run(op); return 'ok'; } catch (e) { if (permanente(e)) { this.bury(op, e); toast('No se pudo guardar: ' + (window.Auth ? Auth.errorTexto(e) : e.message)); header(); return 'rechazado'; } console.warn('fallo, a cola', e); } } await this.lock(() => { const l = this.list(); l.push(Object.assign({ ts: new Date().toISOString(), qid: op.qid || DB.uuid() }, op)); this.save(l); }); header(); return 'cola'; },
  /* 10-dic-2026: los cambios rechazados («sin sincronizar») se pueden reintentar tocando el aviso de la barra (p. ej. tras
     corregir un permiso en la base). Los que vuelvan a fallar regresan a la lista. */
  revivir() { return this.lock(() => { const d = this.dead(); if (!d.length) return 0; const l = this.list(); for (const op of d) { const { error, ...o } = op; l.push(Object.assign({}, o, { qid: DB.uuid() })); } if (this.save(l)) this.saveDead([]); return d.length; }); },
  flush() { return this.lock(() => this._flush()); },
  async _flush() { if (!this.online()) return; let l = this.list(); if (!l.length) return; if (l.some(o => !o.qid)) { l = l.map(o => o.qid ? o : Object.assign({ qid: DB.uuid() }, o)); this.save(l); } const n = l.length; for (const op of l) { try { if (op.fn === 'insert') op.rows = (Array.isArray(op.rows) ? op.rows : [op.rows]).map(r => Object.assign({}, r, r.offline !== undefined ? { offline: true } : {})); await this.run(op); this.quitar(op.qid); } catch (e) { if (permanente(e)) { this.bury(op, e); this.quitar(op.qid); continue; } console.warn('flush error', e); break; } } if (!this.list().length) { toast(`${n} eventos sincronizados al recuperar señal`); await load(); render(); } header(); }
};
/* DATA-001: un paso de una acción del conductor. "ok" = guardado, "cola" = sin señal (se sincroniza después),
   "rechazado" = la base lo rechazó: se detiene la acción (no se ejecutan los pasos siguientes ni se anuncia éxito). */
class Rechazo extends Error { constructor() { super('rechazado'); this.rechazo = true; } }
async function paso(op) { const r = await Q.push(op); if (r === 'rechazado') throw new Rechazo(); return r; }
/* Envuelve una acción: ante un rechazo se recarga el estado real del servidor y se vuelve a pintar (el formulario sigue disponible). */
const conRechazo = fn => async function (...a) { try { return await fn.apply(this, a); } catch (e) { if (!e || !e.rechazo) throw e; try { if (Q.online()) await load(); } catch (x) { } render(); } };
async function evento(tipo, texto, extra = {}, pos) { const p = pos || await geo(true); return paso({ fn: 'insert', table: 'eventos', rows: [{ ruta_id: S.ruta.id, parada_id: extra.parada_id || null, tipo, detalle: Object.assign({ texto }, extra.detalle || {}), lat: p ? p.lat : null, lng: p ? p.lng : null, ts_dispositivo: new Date().toISOString(), offline: !Q.online(), actor: S.conductor.nombre, created_at: new Date().toISOString() }] }); }
// -------- GPS --------
function geo(quiet) { return new Promise(res => { if (!navigator.geolocation) return res(simPos()); navigator.geolocation.getCurrentPosition(p => res({ lat: p.coords.latitude, lng: p.coords.longitude, real: true }), () => res(simPos()), { timeout: 6000, maximumAge: 15000, enableHighAccuracy: true }); }); }
function simPos() { if (PROD) return { lat: null, lng: null, real: false }; const s = curStop(); const b = S.bodega || { lat: 8.956, lng: -79.672 }; const base = s ? s : b; return { lat: +base.lat + (Math.random() - .5) * 0.0006, lng: +base.lng + (Math.random() - .5) * 0.0006, real: false }; }
// -------- carga --------
/* FUN-07: última copia de trabajo del conductor (por usuario) para poder arrancar sin señal. Solo sus rutas y los clientes de sus paradas. */
const SNAP_MAX_H = 72;
const snapKey = () => 'dgp_snap_' + ((window.Auth && Auth.perfil && Auth.perfil.id) || (S.conductor && S.conductor.id) || 'local');
function guardarSnap() {
  try {
    const usados = new Set(S.paradasTodas.map(p => p.cliente_id));
    const snap = { ts: Date.now(), todas: S.todas, clientes: S.clientes.filter(c => usados.has(c.id)), articulos: S.articulos, reglas: S.reglasRaw || [], bodega: S.bodega, incidencias: S.incidencias, vehiculos: S.vehiculos, personasAll: S.personasAll, paradasTodas: S.paradasTodas, paquetes: S.paquetes, cobros: S.cobros || [], causasCobro: S.causasCobro || [], causasEntrega: S.causasEntrega || [], tiposIncidente: S.tiposIncidente || [], paradas: S.paradas, pedidos: S.pedidos, lineas: S.lineas, ruta: S.ruta && S.ruta.id };
    localStorage.setItem(snapKey(), JSON.stringify(snap));
  } catch (e) { console.warn('No se pudo guardar la copia sin señal', e); }
}
function restaurarSnap() {
  let s = null; try { s = JSON.parse(localStorage.getItem(snapKey()) || 'null'); } catch (e) { }
  if (!s || Date.now() - s.ts > SNAP_MAX_H * 3600e3) return false;
  Object.assign(S, { todas: s.todas, clientes: s.clientes, articulos: s.articulos, bodega: s.bodega, incidencias: s.incidencias, vehiculos: s.vehiculos, personasAll: s.personasAll, paradasTodas: s.paradasTodas, paquetes: s.paquetes, cobros: s.cobros || [], causasCobro: s.causasCobro || [], causasEntrega: s.causasEntrega || [], tiposIncidente: s.tiposIncidente || [], paradas: s.paradas || [], pedidos: s.pedidos || [], lineas: s.lineas || [], sinSenalDesde: s.ts });
  S.rutas = S.todas.filter(r => ['liberada', 'en_ruta', 'cerrada', 'conciliada'].includes(r.estado)); S.reglas = {}; (s.reglas || []).forEach(r => S.reglas[r.clave] = r.valor); S.reglasRaw = s.reglas || [];
  S.ruta = S.rutas.find(r => r.id === s.ruta) || S.rutas.find(r => r.estado === 'en_ruta') || S.rutas.find(r => r.estado === 'liberada') || null;
  return true;
}
const esRed = e => !navigator.onLine || /Failed to fetch|NetworkError|Load failed|network|fetch/i.test(String((e && e.message) || e));
async function load() {
  if (DB.offline) { if (restaurarSnap()) { header(); return; } throw new Error('Sin señal y sin copia reciente de tus rutas en este teléfono. Conéctate una vez para descargarlas.'); }
  try { await loadRed(); S.sinSenalDesde = null; guardarSnap(); }
  catch (e) { if (esRed(e) && restaurarSnap()) { header(); return; } throw e; }
}
async function loadRed() {
  const [rutas, clientes, articulos, reglas, bod, incidencias, vehiculos, personasAll] = await Promise.all([DB.all('rutas', { conductor: S.conductor.nombre }), DB.all('clientes'), DB.all('articulos'), DB.all('reglas'), DB.all('bodegas'), DB.all('incidencias'), DB.all('vehiculos'), DB.all('personas')]); S.vehiculos = vehiculos; S.personasAll = personasAll;
  S.todas = rutas.filter(r => r.estado !== 'simulada').sort((a, b) => a.codigo.localeCompare(b.codigo)); S.rutas = S.todas.filter(r => ['liberada', 'en_ruta', 'cerrada', 'conciliada'].includes(r.estado)); S.clientes = clientes; S.articulos = articulos; S.bodega = bod.find(b => b.codigo === 'VA') || bod[0]; S.reglas = {}; S.reglasRaw = reglas; reglas.forEach(r => S.reglas[r.clave] = r.valor);
  const ids = new Set(S.todas.map(r => r.id)); S.incidencias = incidencias.filter(i => ids.has(i.ruta_id)).sort((a, b) => (a.created_at < b.created_at ? 1 : -1));
  S.paradasTodas = S.todas.length ? await DB.all('paradas', { ruta_id: S.todas.map(r => r.id) }, null, { cols: DB.PARADAS_LIGERO }) : [];   // 14-dic: sin fotos ni firmas (solo cuenta entregas)
  S.paquetes = S.todas.length ? await DB.all('paquetes', { ruta_id: S.todas.map(r => r.id) }) : [];
  try { S.cobros = S.todas.length ? await DB.all('cobros', { ruta_id: S.todas.map(r => r.id) }) : []; S.causasCobro = await DB.all('causas_no_cobro', null, 'orden'); } catch (e) { S.cobros = S.cobros || []; S.causasCobro = S.causasCobro || []; }
  try { S.causasEntrega = await DB.all('causas_entrega', null, 'orden'); S.tiposIncidente = await DB.all('tipos_incidente', null, 'orden'); } catch (e) { S.causasEntrega = S.causasEntrega || []; S.tiposIncidente = S.tiposIncidente || []; }
  if (S.ruta) S.ruta = S.rutas.find(r => r.id === S.ruta.id) || null;
  if (!S.ruta) S.ruta = S.rutas.find(r => r.estado === 'en_ruta') || S.rutas.find(r => r.estado === 'liberada') || null;
  if (S.ruta) { S.paradas = (await DB.all('paradas', { ruta_id: S.ruta.id })).sort((a, b) => a.secuencia - b.secuencia); S.pedidos = await DB.all('pedidos', { ruta_id: S.ruta.id }); S.lineas = S.pedidos.length ? await DB.all('pedido_lineas', { pedido_id: S.pedidos.map(p => p.id) }) : []; }
}
const cli = id => S.clientes.find(c => c.id === id) || {};
const ped = id => S.pedidos.find(p => p.id === id) || {};
/* 18-dic-2026: hay paquetes de Zoho sin factura. refPed → factura o, si no hay, la orden («OV · CD-PQT-…»): nunca «null» en avisos ni pantallas. */
const refPed = p => (p && (p.numero_factura || p.numero_so)) || '';
/* Al CLIENTE: factura o, si no hay, solo el número del pedido (la orden de venta, sin el «· CD-PQT-…» interno). */
const refCli = p => (p && (p.numero_factura || String(p.numero_so || '').split(' · ')[0])) || '';
/* 10-dic-2026: orden libre. El conductor puede ir a cualquier cliente pendiente («Ir a este cliente»), no solo al siguiente de
   la secuencia. La parada actual es la que tiene check-in; si no hay ninguna, la que eligió; si no eligió, la primera pendiente. */
const curStop = () => S.paradas.find(s => s.estado === 'en_sitio') || (S.sel && S.paradas.find(s => s.id === S.sel && s.estado === 'pendiente')) || S.paradas.find(s => s.estado === 'pendiente');
/* 7-dic: VISITA = entregas consecutivas del mismo cliente en la misma dirección (varios pedidos/facturas). Se muestran en una
   sola tarjeta, un único check-in vale para todas y no se avisa al siguiente cliente hasta resolver todas las facturas. */
const visitaKey = s => { if (!s || s.tipo !== 'entrega' || !s.cliente_id) return null; const p = s.pedido_id ? ped(s.pedido_id) : {}; return s.cliente_id + '|' + (p.direccion_id || (s.lat != null ? (+s.lat).toFixed(4) + ',' + (+s.lng).toFixed(4) : '')); };
function visitas() { const out = []; for (const s of S.paradas) { const k = visitaKey(s); const g = out[out.length - 1]; if (k && g && g.k === k) g.paradas.push(s); else out.push({ k, paradas: [s] }); } return out; }
const visitaDe = s => (visitas().find(g => g.paradas.some(x => x.id === s.id)) || { paradas: [s] }).paradas;
const abierta = x => ['pendiente', 'en_sitio'].includes(x.estado);
const vehDe = r => S.vehiculos.find(v => v.id === r.vehiculo_id) || {};
const esCamion = r => vehDe(r).tipo === 'camion';
const notif = (canal, destinatario, rol, asunto, mensaje, motivo, extra = {}) => paso({ fn: 'insert', table: 'notificaciones', rows: [Object.assign({ canal, destinatario, rol, asunto, mensaje, motivo, ruta_id: S.ruta ? S.ruta.id : null, estado: 'simulado', created_at: new Date().toISOString() }, extra)] });
const gerenteComercial = () => ((S.personasAll || []).find(p => p.rol === 'gerente_comercial') || {}).nombre || 'Gerente comercial';
/* Aviso segmentado: un WhatsApp por cliente y un Telegram por ejecutivo con sus clientes (K6, G2, G4) */
/* 27-nov (Mabelis): al cliente solo se le escribe lo útil. Regla avisos_cliente: salida (apagado), en_camino (encendido), demora (encendido). */
const avisoCliente = k => { const a = S.reglas.avisos_cliente; if (!a) return k !== 'en_camino'; return a[k] !== false; };   // sin la regla: como antes (salida y demora sí, en camino no)
async function avisarClientes(motivo, txtCliente, txtEjecutivo, paradas, params, sinWhatsApp = false) {
  const porEj = {};
  for (const s of paradas) { const c = cli(s.cliente_id); const p = ped(s.pedido_id); if (!c.nombre) continue; if (!sinWhatsApp) await notif('whatsapp_cliente', `${c.nombre} · ${c.telefono || ''}`, 'cliente', `DGP · ${refCli(p)}`, txtCliente(s, c, p), motivo, { cliente_id: c.id || null, parametros: params ? params(s, c, p) : null }); (porEj[c.ejecutivo] = porEj[c.ejecutivo] || []).push(`${c.nombre} ${s.eta}`); }
  for (const [ej, l] of Object.entries(porEj)) await notif('telegram', ej, 'ejecutivo', `${S.ruta.codigo} · ${motivo}`, txtEjecutivo(l), motivo);
  if (motivo.startsWith('demora')) await notif('telegram', gerenteComercial(), 'gerente_comercial', `${S.ruta.codigo} · ${motivo}`, txtEjecutivo(Object.values(porEj).flat()), motivo);
}
async function prepArea(r) { r.area_cargue_at = new Date().toISOString(); await paso({ fn: 'update', table: 'rutas', match: { id: r.id }, patch: { area_cargue_at: r.area_cargue_at } }); S.ruta = r; await evento('area_cargue', `Revisé ${S.paquetes.filter(q => q.ruta_id === r.id).length} facturas, color ${r.color_nombre || ''}: mercancía en el área de cargue`); S.ruta = null; toast('Mercancía en área de cargue'); render(); }
async function prepLlamar(r) {
  r.verificador_llamado_at = new Date().toISOString(); await paso({ fn: 'update', table: 'rutas', match: { id: r.id }, patch: { verificador_llamado_at: r.verificador_llamado_at } });
  const ver = (S.personasAll || []).filter(p => p.rol === 'verificador').map(p => p.nombre); S.ruta = r;
  for (const v of ver) await notif('telegram', v, 'verificador', `${r.codigo} lista para verificar`, `${S.conductor.nombre} espera en el área de cargue con ${S.paquetes.filter(q => q.ruta_id === r.id).length} facturas (${r.color_nombre || ''}). Lleva los paquetes impresos.`, 'llamado al verificador (paso 4)');
  await paso({ fn: 'insert', table: 'alertas', rows: [{ tipo: 'verificacion', severidad: 'media', titulo: `${r.codigo}: el conductor llama al verificador`, detalle: `${S.conductor.nombre} en el área de cargue · ${r.color_nombre || ''}`, entidad: 'ruta', destinatario: ver.join(', '), created_at: new Date().toISOString() }] });
  await evento('llamado_verificador', '¡Vamos a verificar la salida de la mercancía!'); S.ruta = null; toast('Verificador avisado'); render();
}
// -------- acciones --------
async function salida() {
  const odo = +$('f-odo').value || 0; if (PROD && !odo) { toast('Escribe la lectura del odómetro'); $('f-odo').focus(); return; } const comb = $('f-comb').value; const chk = [...document.querySelectorAll('[data-chk]:checked')].length;
  const salidaAt = new Date().toISOString();
  await paso({ fn: 'update', table: 'rutas', match: { id: S.ruta.id }, patch: { estado: 'en_ruta', salida_at: salidaAt, odometro_salida: odo, combustible_salida: comb } });
  S.ruta.estado = 'en_ruta'; S.ruta.salida_at = salidaAt; S.ruta.odometro_salida = odo; S.ruta.combustible_salida = comb;
  const pal = $('f-pal') ? +$('f-pal').value || null : null; if (pal != null) { S.ruta.pallets_salida = pal; await paso({ fn: 'update', table: 'rutas', match: { id: S.ruta.id }, patch: { pallets_salida: pal } }); }
  await evento('salida', `Salida de bodega · odómetro ${odo.toLocaleString('es-PA')} km · combustible ${comb} · inspección ${chk}/5 OK${pal != null ? ' · ' + pal + ' pallets' : ''}`, { detalle: { odometro: odo, combustible: comb, checklist: chk, pallets: pal } });
  const hs = new Date(S.ruta.salida_at).toLocaleTimeString('es-PA', { hour: '2-digit', minute: '2-digit' });
  await avisarClientes('salida de ruta (K6)', (s, c, p) => `DGP: su pedido ${refCli(p)} salió de nuestra bodega a las ${hs} en la ruta ${S.ruta.codigo}. Llegada estimada: ${s.eta}${c.ventana_inicio ? ' (su horario ' + c.ventana_inicio + '–' + c.ventana_fin + ')' : ''}.`, l => `${S.ruta.codigo} salió a las ${hs} con ${S.conductor.nombre}. Tus clientes (ETA): ${l.join('; ')}.`, S.paradas.filter(x => x.tipo === 'entrega'), (s, c, p) => [refCli(p), hs, s.eta], !avisoCliente('salida'));
  if (comb !== 'Lleno' && (S.reglas.combustible_lleno || {}).activo !== false) await paso({ fn: 'insert', table: 'alertas', rows: [{ tipo: 'combustible', severidad: 'media', titulo: `${S.ruta.codigo}: salió con combustible ${comb}`, detalle: `Regla de DGP: el camión sale lleno y regresa lleno. ${S.conductor.nombre} marcó ${comb} al salir.`, entidad: 'ruta', destinatario: 'Torre de control', created_at: new Date().toISOString() }] });
  // 6-dic-2026: al salir de bodega, «va en camino» al primer cliente con la hora estimada (antes solo se avisaba al cerrar una
  // parada, y el primer cliente de la ruta nunca recibía aviso). Si el aviso general de salida está encendido, ese ya le llega.
  if (!avisoCliente('salida')) avisarSiguiente({ secuencia: -Infinity, cliente_id: null });
  S.screen = 'ruta'; toast('Salida registrada'); render(); startPing();
}
async function deshacerCheckin(s) {
  if (!s || s.estado !== 'en_sitio') return;
  const grupo = visitaDe(s).filter(x => x.estado === 'en_sitio'); const nom = s.cliente_id ? (cli(s.cliente_id).nombre || '') : (s.lugar || s.tipo);
  if (!confirm(`¿Deshacer la llegada a ${nom}? La parada vuelve a «Pendiente» y puedes ir a otro cliente.`)) return;
  const patch = { estado: 'pendiente', checkin_at: null, checkin_lat: null, checkin_lng: null, distancia_checkin_m: null };
  try {
    for (const x of grupo.length ? grupo : [s]) { await paso({ fn: 'update', table: 'paradas', match: { id: x.id }, patch }); Object.assign(x, patch); }
    await evento('checkin_deshecho', `Llegada deshecha en ${nom}${grupo.length > 1 ? ` (${grupo.length} facturas)` : ''}: la había marcado por error`, { parada_id: s.id });
  } catch (e) { if (!e.rechazo) toast('No se pudo deshacer: ' + (e.message || e)); return; }
  S.form = {}; S.sel = null; toast('Llegada deshecha: la parada vuelve a pendiente'); render();
}
async function checkin(s) {
  const p = await geo(); const c = s.cliente_id ? cli(s.cliente_id) : { lat: s.lat, lng: s.lng }; const dist = p.lat == null ? 99999 : Math.round(GEO.metros(p, { lat: +s.lat, lng: +s.lng }));
  if (p.lat == null) toast('Sin GPS: activa la ubicación del teléfono. El check-in queda marcado para revisión.');
  // Dirección con coordenada aproximada (centro del barrio): el radio normal daría «fuera del radio» en la puerta del cliente.
  // Al entregar, este GPS pasa a ser la coordenada exacta de la dirección (trigger gps_entrega en la base).
  const pd = s.pedido_id ? ped(s.pedido_id) : null; const aprox = !!pd && !!pd.direccion_id && !['validada', 'automatica'].includes(pd.entrega_geo_estado);
  const radio = aprox ? (+(S.reglas.checkin_radio_aproximada || {}).metros || 3000) : (+(S.reglas.checkin_radio || {}).metros || 150);
  const ci = { estado: 'en_sitio', checkin_at: new Date().toISOString(), checkin_lat: p.lat, checkin_lng: p.lng, distancia_checkin_m: p.lat == null ? null : dist };
  const grupo = visitaDe(s).filter(x => x.estado === 'pendiente');   // misma visita: un check-in para todas sus facturas
  for (const x of grupo.length ? grupo : [s]) { await paso({ fn: 'update', table: 'paradas', match: { id: x.id }, patch: ci }); Object.assign(x, ci); }
  await evento('checkin', `Check-in ${s.tipo === 'entrega' ? c.nombre : s.tipo}${grupo.length > 1 ? ` (${grupo.length} facturas)` : ''} · ${p.lat == null ? 'SIN GPS' : `a ${dist} m del punto`}${p.real || p.lat == null ? '' : ' (GPS simulado)'}${dist > radio ? ' · FUERA DEL RADIO ' + radio + ' m' : ''}${aprox && p.lat != null ? ' · dirección aproximada: este GPS fija la ubicación al entregar' : ''}`, { parada_id: s.id, detalle: { distancia_m: p.lat == null ? null : dist, gps: p.real ? 'telefono' : p.lat == null ? 'sin_gps' : 'simulado', direccion_aproximada: aprox } }, p);
  if (dist > radio) { await paso({ fn: 'insert', table: 'alertas', rows: [{ tipo: 'checkin', severidad: 'media', titulo: p.lat == null ? `${S.ruta.codigo}: check-in SIN GPS en ${c.nombre || s.tipo}` : `${S.ruta.codigo}: check-in a ${dist} m de ${c.nombre || s.tipo}`, detalle: `Radio permitido ${radio} m. Verificar ubicación del cliente en CRM.`, entidad: 'parada', destinatario: 'Torre de control', created_at: new Date().toISOString() }] }); toast(`Check-in a ${dist} m: fuera del radio permitido`); } else toast(`Check-in OK · ${dist} m`);
  render();
}
async function cerrarParada(s, resultado) {
  const c = cli(s.cliente_id); const p = ped(s.pedido_id); const now = new Date().toISOString();
  const patch = { estado: resultado === 'total' ? 'atendida' : resultado === 'parcial' ? 'parcial' : 'no_entregada', checkout_at: now };
  let texto = ''; const lineas = [];
  const fotos = S.form.fotos || []; if (fotos.length) { patch.fotos = fotos; patch.foto = fotos[0]; }
  if (resultado !== 'no') { const rec = $('f-rec').value.trim(); if (rec.length < 2) { toast('Escribe el nombre de quien recibe'); $('f-rec').focus(); return; } patch.receptor = rec; }
  if (!S.form.firma) { toast(resultado === 'no' ? 'Falta la firma del conductor: sin firma no se registra la no entrega' : 'Falta la firma de quien recibe: sin firma no se registra la entrega'); const cv = document.querySelector('canvas.sig'); if (cv) cv.scrollIntoView({ behavior: 'smooth', block: 'center' }); return; }
  patch.firma = S.form.firma; patch.firma_de = resultado === 'no' ? 'conductor' : 'receptor';
  let causaSel = null, notaC = '';
  if (resultado !== 'total') { const k = resultado === 'parcial' ? 'p' : 'n'; causaSel = causasEntregaPara(S.causasEntrega, resultado === 'parcial' ? 'parcial' : 'no_entrega').find(x => x.codigo === $('f-causa-' + k).value); notaC = $('f-nota-' + k).value.trim();
    if (!causaSel) { toast(`Elige la causa de la ${resultado === 'parcial' ? 'entrega parcial' : 'no entrega'}`); $('f-causa-' + k).focus(); return; }
    if (causaSel.requiere_nota && notaC.length < 3) { toast(`La causa «${causaSel.nombre}» requiere una nota`); $('f-nota-' + k).focus(); return; } }
  const causaTxt = causaSel ? causaSel.nombre + (notaC ? ` (${notaC})` : '') : '';
  if (resultado === 'total') { patch.resultado = 'Entrega total'; texto = `Entrega total ${refPed(p)} · recibe ${patch.receptor} · firma${patch.foto ? ' + foto' : ''}`; }
  if (resultado === 'parcial') {
    const q = [...document.querySelectorAll('[data-q]')].map(i => ({ sku: i.dataset.q, txt: i.value.trim(), ent: Number(i.value), req: +i.dataset.req }));
    // DATA-001: cantidades enteras entre 0 y lo requerido; si no, no se envía nada y el formulario queda como está
    const mal = q.filter(x => x.txt === '' || !Number.isInteger(x.ent) || x.ent < 0 || x.ent > x.req);
    if (mal.length) { toast(`Revisa las cantidades de ${mal.map(x => x.sku).join(', ')}: entre 0 y lo requerido`); const el = document.querySelector(`[data-q="${mal[0].sku}"]`); if (el) el.focus(); return; }
    const falt = q.filter(x => x.ent < x.req); if (!falt.length) { toast('Todas las cantidades están completas: registra entrega total'); return; }
    const causa = causaTxt; patch.resultado = `Parcial · ${causa} · faltan ${falt.map(x => x.sku + ' ' + (x.req - x.ent)).join(', ')}`; texto = `Entrega PARCIAL ${refPed(p)} · ${falt.map(x => `${x.sku} ${x.ent}/${x.req}`).join(', ')} · causa: ${causa} · devolución generada · firma + foto`;
    for (const x of q) { const l = S.lineas.find(l => l.pedido_id === p.id && l.sku === x.sku); if (l) lineas.push({ id: l.id, entregado: x.ent }); }
  }
  if (resultado === 'no') {
    // 15-dic-2026 (Miguel): fecha de entrega que pidió el cliente (opcional). Sin fecha: el paquete sigue en el camión y va primero
    // en su próximo viaje; con fecha: va primero ese día (lo aplica la recepción del camión).
    const fr = ($('f-fecha-n') || {}).value || '';
    if (fr && fr < hoyPA()) { toast('La fecha pedida no puede ser anterior a hoy'); $('f-fecha-n').focus(); return; }
    const causa = causaTxt; const frTxt = fr ? fr.split('-').reverse().join('/') : '';
    if (fr) patch.fecha_reprogramada = fr;
    patch.resultado = `No entregada · ${causa}${fr ? ` · el cliente pide entrega el ${frTxt}` : ''}`;
    texto = `NO ENTREGADA ${refPed(p)} · causa: ${causa} · ${fr ? `el cliente pide entrega el ${frTxt}` : 'vuelve en el camión: va primero en su próximo viaje'}`; }
  // parada + pedido + líneas en una sola operación atómica; el estado local cambia solo si se guardó o quedó en cola
  await paso({ fn: 'rpc', name: 'registrar_entrega', args: { parada: s.id, resultado, datos: patch, lineas } });
  Object.assign(s, patch); if (p.id) p.estado = resultado === 'total' ? 'entregado' : resultado === 'parcial' ? 'parcial' : 'no_entregado';
  for (const x of lineas) { const l = S.lineas.find(l => l.id === x.id); if (l) l.entregado = x.entregado; }
  await evento(resultado === 'total' ? 'entrega' : resultado === 'parcial' ? 'entrega_parcial' : 'no_entrega', texto, { parada_id: s.id, detalle: { factura: p.numero_factura, receptor: patch.receptor, causa_codigo: causaSel ? causaSel.codigo : null, causa: causaSel ? causaSel.nombre : null, nota: notaC || null, evidencia: { firma: !!patch.firma, firma_de: patch.firma_de, foto: !!patch.foto } } });
  if (resultado !== 'total') await paso({ fn: 'insert', table: 'alertas', rows: [{ tipo: resultado === 'parcial' ? 'parcial' : 'no_entrega', severidad: resultado === 'parcial' ? 'media' : 'alta', titulo: `${S.ruta.codigo} · ${c.nombre}: ${resultado === 'parcial' ? 'entrega parcial' : 'no entregada'}`, detalle: `${refPed(p)}: ${patch.resultado}. Acción para ${c.ejecutivo}. RF-045.`, entidad: 'parada', destinatario: c.ejecutivo, created_at: now }] });
  const quedan = visitaDe(s).some(x => x.id !== s.id && abierta(x));
  S.form = quedan && resultado !== 'no' ? { firma: patch.firma, rec: patch.receptor, fotos: [] } : {};
  toast(patch.resultado + (quedan ? ' · sigue con la próxima factura de este cliente' : '')); render();
  avisarSiguiente(s);
}
/* 27-nov: «va en camino». Al cerrar una parada se avisa por WhatsApp SOLO al cliente de la siguiente entrega, con los minutos
   estimados desde donde está el camión (ruta por calle OSRM; si no responde, distancia × 1,35 a la velocidad media de la regla).
   Un aviso por parada (no se repite al reintentar) y no se avisa al mismo cliente cuyas facturas se acaban de entregar. */
const AVIS_KEY = 'dgp_avisados';
const HORAS_KEY = 'dgp_avisados_hora';   // hora de llegada que se le dio a cada parada en el «va en camino»
const horasPrometidas = () => { try { return JSON.parse(localStorage.getItem(HORAS_KEY) || '{}'); } catch (e) { return {}; } };
const guardarHoras = h => { try { const k = Object.keys(h); localStorage.setItem(HORAS_KEY, JSON.stringify(Object.fromEntries(k.slice(-300).map(x => [x, h[x]])))); } catch (e) { } };
const avisados = () => { try { return new Set(JSON.parse(localStorage.getItem(AVIS_KEY) || '[]')); } catch (e) { return new Set(); } };
async function avisarSiguiente(hecha) {
  try {
    if (!avisoCliente('en_camino') || !S.ruta) return;
    if (hecha.id && visitaDe(hecha).some(x => x.id !== hecha.id && abierta(x))) return;   // faltan facturas de esta visita
    const sig = S.paradas.filter(x => x.tipo === 'entrega' && x.estado === 'pendiente' && x.id !== hecha.id)   /* 10-dic: orden libre → la próxima pendiente por secuencia */.sort((a, b) => a.secuencia - b.secuencia)[0];
    if (!sig || !sig.cliente_id || (hecha.cliente_id && sig.cliente_id === hecha.cliente_id)) return;
    const ya = avisados(); if (ya.has(sig.id)) return;
    const c = cli(sig.cliente_id); if (!c.nombre) return;
    // facturas de esa misma visita: la parada siguiente y las consecutivas del mismo cliente (otra visita más tarde se avisa aparte)
    const resto = S.paradas.filter(x => x.secuencia >= sig.secuencia && x.tipo !== 'almuerzo').sort((a, b) => a.secuencia - b.secuencia); const visita = [];
    for (const x of resto) { if (x.cliente_id !== sig.cliente_id || x.tipo !== 'entrega') break; if (x.estado === 'pendiente') visita.push(x); }
    const facs = [...new Set(visita.map(x => refCli(ped(x.pedido_id))).filter(Boolean))];
    let pos = await geo(true); const dest = { lat: +sig.lat, lng: +sig.lng }; let min = null;
    // 7-dic: al salir de bodega la estimación parte de la bodega. Con un GPS fuera de la zona de reparto (>80 km de la bodega:
    // teléfono mal ubicado o prueba desde fuera de Panamá) parte de la parada que se acaba de cerrar (el camión está ahí).
    const bod = S.bodega && S.bodega.lat != null ? { lat: +S.bodega.lat, lng: +S.bodega.lng } : null;
    const aqui = hecha.lat != null && hecha.secuencia !== -Infinity ? { lat: +hecha.lat, lng: +hecha.lng, real: false } : null;
    if (hecha.secuencia === -Infinity && bod) pos = { ...bod, real: false };
    else if (!pos || pos.lat == null || (bod && GEO.km(pos, bod) > 80)) pos = aqui || (bod ? { ...bod, real: false } : pos);
    if (pos && pos.lat != null && Q.online()) { const rt = await GEO.route([pos, dest]); if (rt) min = rt.min * 1.15; }
    if (min == null && pos && pos.lat != null) { const vel = +(S.reglas.velocidad_media_kmh || {}).valor || 24; min = GEO.kmVia(pos, dest) / vel * 60; }
    if (min == null) min = Math.max(0, tmin(sig.eta) - minPanama());
    min = Math.max(5, Math.round(min / 5) * 5); const hora = hhmm(minPanama() + min);
    const f = facs.join(', ') || 'DGP';
    await notif('whatsapp_cliente', `${c.nombre} · ${c.telefono || ''}`, 'cliente', `DGP · ${f}`, `DGP: su pedido ${f} va en camino. Llegamos en aproximadamente ${min} minutos (hacia las ${hora}). Por favor tenga lista a la persona que recibe.`, 'en camino (siguiente parada)', { cliente_id: c.id || null, parametros: [f, String(min), hora] });
    visita.forEach(x => ya.add(x.id)); try { localStorage.setItem(AVIS_KEY, JSON.stringify([...ya].slice(-300))); } catch (e) { }
    const hp = horasPrometidas(); visita.forEach(x => { hp[x.id] = hora; }); guardarHoras(hp);
    await evento('aviso_en_camino', `Aviso «va en camino» a ${c.nombre}: ${min} min (≈${hora})`, { parada_id: sig.id, detalle: { minutos: min, hora, facturas: facs } }, pos);
  } catch (e) { console.warn('aviso en camino', e); }   // un aviso que falla nunca bloquea al conductor
}
/* Parada sin factura: servicio técnico, recogida en proveedor (OC) o retiro de mercancía en cliente (27-nov).
   El conductor la cierra como hecha o no hecha; en recogida y retiro anota lo que trae (va al acta de recepción). */
const SUBT = { servicio: { t: 'Servicio', ok: 'Servicio realizado', no: 'Servicio NO realizado', btnOk: '✔ Servicio realizado', btnNo: 'No se pudo realizar', quien: 'Atendió en el cliente (nombre)', ev: 'servicio', est: { atendida: 'Realizado', no_entregada: 'No realizado' } },
  recogida: { t: 'Recogida', ok: 'Recogido en proveedor', no: 'NO se recogió', btnOk: '✔ Recogido', btnNo: 'No se pudo recoger', quien: 'Entregó en el proveedor (nombre)', ev: 'recogida', est: { atendida: 'Recogido', no_entregada: 'No recogido' } },
  cobro: { t: '💵 Cobro', ok: 'Cobro gestionado', no: 'Cobro NO gestionado', btnOk: '', btnNo: '', quien: '', ev: 'cobro', est: { atendida: 'Cobrado', no_entregada: 'No cobrado' } },
  retiro: { t: 'Retiro', ok: 'Mercancía retirada', no: 'NO se retiró', btnOk: '✔ Retirado', btnNo: 'No se pudo retirar', quien: 'Entregó en el cliente (nombre)', ev: 'retiro', est: { atendida: 'Retirado', no_entregada: 'No retirado' } } };
const subDe = s => SUBT[(s && s.subtipo) || 'servicio'] || SUBT.servicio;
const lugarDe = s => s.subtipo === 'recogida' ? (s.lugar || 'proveedor') : (cli(s.cliente_id).nombre || 'cliente');
async function cerrarServicio(s, ok) {
  const T = subDe(s); const k = s.subtipo || 'servicio';
  const rec = ($('f-srec').value || '').trim(); const nota = ($('f-snota').value || '').trim();
  if (ok && rec.length < 2) { toast(`Escribe el nombre: ${T.quien.toLowerCase()}`); $('f-srec').focus(); return; }
  if (!ok && nota.length < 3) { toast('Explica por qué no se pudo'); $('f-snota').focus(); return; }
  const now = new Date().toISOString(); const fotos = S.form.fotos || [];
  // recogida / retiro: lo que realmente se trae, artículo por artículo
  const esp = ((s.detalle || {}).esperado || []); let traido = null;
  if (ok && k !== 'servicio') {
    traido = esp.map((a, i) => { const el = document.querySelector(`[data-sq="${i}"]`); const v = el ? String(el.value).trim() : ''; return { articulo: a.articulo, esperado: a.cantidad, recibido: v === '' ? null : Number(v) }; });
    const mal = traido.findIndex(x => x.recibido != null && !(x.recibido >= 0)); if (mal >= 0) { toast(`Revisa la cantidad de ${traido[mal].articulo}`); return; }
    const dif = traido.filter(x => x.esperado != null && x.recibido != null && x.recibido !== x.esperado);
    if (dif.length && nota.length < 3) { toast(`${dif.length} artículo(s) no cuadran con lo esperado: explica en la nota`); $('f-snota').focus(); return; }
    if (k === 'recogida' && !fotos.length && !confirm('No adjuntaste la foto de la factura o nota de entrega del proveedor. Oficina la necesita para registrar la compra. ¿Cerrar sin foto?')) return;
  }
  const resumen = traido ? ' · ' + traido.map(x => `${x.recibido ?? '?'}${x.esperado != null ? '/' + x.esperado : ''} ${x.articulo}`).join('; ').slice(0, 300) : '';
  const patch = { estado: ok ? 'atendida' : 'no_entregada', checkout_at: now, resultado: `${ok ? T.ok : T.no}${s.referencia ? ' · ' + s.referencia : ''}${resumen}${nota ? ' · ' + nota : ''}`, receptor: ok ? rec : null, firma: ok ? (S.form.firma || null) : null };
  if (k !== 'servicio') patch.detalle = Object.assign({}, s.detalle || {}, { traido, nota: nota || null });
  if (fotos.length) { patch.fotos = fotos; patch.foto = fotos[0]; }
  await paso({ fn: 'update', table: 'paradas', match: { id: s.id }, patch }); Object.assign(s, patch);
  await evento(ok ? T.ev : T.ev + '_no_realizado', `${ok ? T.ok.toUpperCase() : T.no.toUpperCase()} en ${lugarDe(s)}${s.referencia ? ' · ' + s.referencia : ''}${ok ? ' · entregó/atendió ' + rec : ''}${resumen}${nota ? ' · ' + nota : ''}`, { parada_id: s.id, detalle: { subtipo: k, referencia: s.referencia || null, servicio: (s.notas || '').slice(0, 120), receptor: ok ? rec : null, firma: !!patch.firma, fotos: fotos.length, traido } });
  if (!ok) await paso({ fn: 'insert', table: 'alertas', rows: [{ tipo: 'servicio', severidad: k === 'recogida' ? 'alta' : 'media', titulo: `${S.ruta.codigo} · ${lugarDe(s)}: ${T.no.toLowerCase()}${s.referencia ? ' (' + s.referencia + ')' : ''}`, detalle: `${nota}. ${(s.notas || '').slice(0, 160)}`, entidad: 'ruta', destinatario: k === 'recogida' ? 'Compras' : 'Operaciones', created_at: now }] });
  S.form = {}; toast(ok ? T.ok : T.no); render();
  if (typeof avisarSiguiente === 'function') avisarSiguiente(s);
}
async function terminarParada(s) { const now = new Date().toISOString(); const fin = { estado: 'atendida', checkout_at: now, resultado: s.tipo === 'almuerzo' ? 'Almuerzo' : 'Compra registrada', foto: S.form.foto || null }; await paso({ fn: 'update', table: 'paradas', match: { id: s.id }, patch: fin }); Object.assign(s, fin); await evento(s.tipo, s.tipo === 'almuerzo' ? 'Fin de almuerzo del equipo' : 'Compra registrada con factura del proveedor (foto) · dispensadores para ruta', { parada_id: s.id }); S.form = {}; render(); if (s.tipo !== 'almuerzo') avisarSiguiente(s); }
async function demora() {
  const min = +prompt('Minutos de demora', '45') || 0; if (!min) return; const motivo = prompt('Motivo', 'Tráfico en Corredor Sur') || 'Demora';
  const pend = S.paradas.filter(s => s.estado === 'pendiente'); for (const s of pend) { s.eta = hhmm(tmin(s.eta) + min); await paso({ fn: 'update', table: 'paradas', match: { id: s.id }, patch: { eta: s.eta } }); }
  S.ruta.version = (+S.ruta.version || 1) + 1; await paso({ fn: 'update', table: 'rutas', match: { id: S.ruta.id }, patch: { version: S.ruta.version, hora_fin_prevista: hhmm(tmin(S.ruta.hora_fin_prevista) + min) } });
  const filaDem = { id: DB.uuid(), ruta_id: S.ruta.id, parada_id: (curStop() || {}).id || null, tipo: 'demora', descripcion: motivo, demora_min: min, estado: 'notificada', actor: S.conductor.nombre, created_at: new Date().toISOString() };
  await paso({ fn: 'insert', table: 'incidencias', rows: [filaDem] }); S.incidencias.unshift(filaDem);   // la lista de la app se actualiza al momento (antes solo al recargar)
  await avisarClientes('demora: nueva hora de llegada (K6)', (s, c, p) => `DGP: su pedido ${refCli(p)} llegará con retraso por ${motivo.toLowerCase()}. Nueva hora estimada: ${s.eta}. Disculpe la molestia.`, l => `${S.ruta.codigo}: demora de ${min} min (${motivo}). Nuevas ETA: ${l.join('; ')}.`, pend.filter(x => x.tipo === 'entrega'), (s, c, p) => [refCli(p), motivo.toLowerCase(), s.eta], true);   // ejecutivos y gerente: todos los clientes afectados (interno)
  // 7-dic (Miguel): al cliente solo se le avisa la demora si es el PRÓXIMO y ya se le había dado hora de llegada («va en camino»).
  // Los siguientes recibirán su «va en camino» con la hora real cuando les toque. Un mensaje por visita (todas sus facturas).
  const sigD = pend.filter(x => x.tipo === 'entrega').sort((x, y) => x.secuencia - y.secuencia)[0];
  if (sigD && avisoCliente('demora') && avisados().has(sigD.id)) {
    const vis = visitaDe(sigD).filter(x => x.estado === 'pendiente'); const c = cli(sigD.cliente_id); const hp = horasPrometidas();
    const nueva = hhmm(Math.max(hp[sigD.id] ? tmin(hp[sigD.id]) + min : tmin(sigD.eta), minPanama() + min));   /* sigD.eta ya trae la demora sumada */ const facs = [...new Set(vis.map(x => refCli(ped(x.pedido_id))).filter(Boolean))].join(', ') || 'DGP';
    await notif('whatsapp_cliente', `${c.nombre} · ${c.telefono || ''}`, 'cliente', `DGP · ${facs}`, `DGP: su pedido ${facs} llegará con retraso por ${motivo.toLowerCase()}. Nueva hora estimada: ${nueva}. Disculpe la molestia.`, 'demora: nueva hora de llegada (K6)', { cliente_id: c.id || null, parametros: [facs, motivo.toLowerCase(), nueva] });
    vis.forEach(x => { hp[x.id] = nueva; }); guardarHoras(hp);
  }
  await evento('demora', `INCIDENTE demora ${min} min (${motivo}) · ETA recalculadas para ${pend.length} paradas · versión ${S.ruta.version}`, { detalle: { minutos: min, motivo, paradas: pend.length } });
  await paso({ fn: 'insert', table: 'alertas', rows: [{ tipo: 'demora', severidad: 'media', titulo: `${S.ruta.codigo}: demora de ${min} min reportada por ${S.conductor.nombre}`, detalle: `${motivo}. ETA recalculadas para ${pend.length} paradas · versión ${S.ruta.version} conservada con historial · clientes y ejecutivos notificados. RF-025/062.`, entidad: 'ruta', destinatario: 'Ejecutivos', created_at: new Date().toISOString() }] });
  toast(`Demora registrada · ETA +${min} min`); render();
}
function incidente() {   // hoja con el catálogo de tipos de incidente, descripción y foto
  const tipos = tiposIncidenteActivos(S.tiposIncidente); S.inc = { foto: null };
  hoja(`<h2 style="margin:0 0 6px">Reportar incidente</h2><label>Tipo de incidente *</label><select id="i-tipo"><option value="">— Elegir —</option>${tipos.map(t => `<option value="${esc(t.codigo)}">${esc(t.nombre)}</option>`).join('')}</select>
    <label>¿Qué pasó?</label><textarea id="i-desc" rows="3" maxlength="400" placeholder="Describe lo ocurrido, dónde estás y si necesitas ayuda"></textarea>
    <label>Foto (opcional)</label>${fotoBotones('inc')}<img class="foto" id="i-foto" alt="">
    <div class="row" style="margin-top:10px"><button class="big sec" id="i-x">Cancelar</button><button class="big crit" id="i-ok">Reportar</button></div>`);
  fotoEventos(); $('i-x').onclick = cerrarHoja; $('i-ok').onclick = () => incidenteGuardar();
}
async function incidenteGuardar() {
  const t = tiposIncidenteActivos(S.tiposIncidente).find(x => x.codigo === $('i-tipo').value); const d = $('i-desc').value.trim();
  if (!t) { toast('Elige el tipo de incidente'); $('i-tipo').focus(); return; }
  if (t.requiere_nota && d.length < 3) { toast(`Describe lo ocurrido (obligatorio en «${t.nombre}»)`); $('i-desc').focus(); return; }
  const foto = S.inc && S.inc.foto || null; $('i-ok').disabled = true; const desc = d || t.nombre;
  const filaInc = { id: DB.uuid(), ruta_id: S.ruta.id, parada_id: (curStop() || {}).id || null, tipo: t.codigo, descripcion: desc, foto, estado: 'registrada', actor: S.conductor.nombre, created_at: new Date().toISOString() };
  await paso({ fn: 'insert', table: 'incidencias', rows: [filaInc] }); S.incidencias.unshift(filaInc);
  await evento('incidente', `INCIDENTE ${t.nombre}: ${desc}${foto ? ' · con foto' : ''}`, { detalle: { tipo: t.codigo, tipo_nombre: t.nombre, descripcion: desc, foto: !!foto } });
  await paso({ fn: 'insert', table: 'alertas', rows: [{ tipo: 'incidente', severidad: t.severidad || 'media', titulo: `${S.ruta.codigo}: ${t.nombre} · ${S.conductor.nombre}`, detalle: `${desc} · Aviso a ${t.avisar_a || 'Operaciones'}. RF-047.`, entidad: 'ruta', destinatario: t.avisar_a || 'Operaciones', created_at: new Date().toISOString() }] });
  S.inc = null; cerrarHoja(); toast('Incidente reportado'); render();
}
async function combustible() { const l = +String(prompt('Litros cargados', PROD ? '' : '38') || '').replace(',', '.') || 0; if (!l) return; const c = +String(prompt('Costo B/.', PROD ? '' : (l * 0.98).toFixed(2)) || '').replace(',', '.') || 0; const est = (prompt('Estación de servicio', PROD ? '' : 'Terpel Costa del Este') || '').trim() || 'Sin indicar'; const odo = +prompt('Odómetro km', String((+S.ruta.odometro_salida || 48212) + 40)) || 0; await paso({ fn: 'insert', table: 'abastecimientos', rows: [{ ruta_id: S.ruta.id, vehiculo_id: S.ruta.vehiculo_id, estacion: est, litros: l, costo: c, odometro_km: odo, foto: S.form.foto || null, fecha: new Date().toISOString() }] }); await evento('combustible', `Abastecimiento ${l} L · B/. ${fmt(c)} · odómetro ${odo} · foto del recibo`, { detalle: { litros: l, costo: c, odometro: odo } }); toast('Abastecimiento registrado'); render(); }
async function llegada() {
  // Odómetro de llegada OBLIGATORIO para cerrar la ruta (entero, mayor que cero y no menor que el de salida). Se valida antes de guardar nada.
  const fo = $('f-odo2'); const odoTxt = (fo.value || '').trim(); const odoN = Number(odoTxt); const sal = +S.ruta.odometro_salida || 0;
  fo.classList.remove('campo-error');
  if (!odoTxt || !Number.isInteger(odoN) || odoN <= 0) { fo.classList.add('campo-error'); toast('El odómetro de llegada es obligatorio para cerrar la ruta'); fo.focus(); return; }
  if (sal && odoN < sal) { fo.classList.add('campo-error'); toast(`El odómetro de llegada (${odoN.toLocaleString('es-PA')}) no puede ser menor que el de salida (${sal.toLocaleString('es-PA')})`); fo.focus(); return; }
  if (sal && odoN - sal > 800 && !confirm(`Recorrido de ${(odoN - sal).toLocaleString('es-PA')} km en esta ruta. ¿La lectura ${odoN.toLocaleString('es-PA')} es correcta?`)) { fo.focus(); return; }
  const cp = cobrosDe(S.ruta).filter(c => c.estado === 'pendiente'); if (cp.length && !confirm(`Tienes ${cp.length} cobro${cp.length === 1 ? '' : 's'} sin marcar (recibido o no recibido). Puedes marcarlos después, pero ¿registrar la llegada ahora?`)) return; if ($('f-palr')) { const pr = $('f-palr').value === '' ? null : +$('f-palr').value; const pb = $('f-palb').checked; S.ruta.pallets_retorno = pr; S.ruta.pallets_buen_estado = pb; await paso({ fn: 'update', table: 'rutas', match: { id: S.ruta.id }, patch: { pallets_retorno: pr, pallets_buen_estado: pb } }); }
  const fc2 = $('f-comb2'); const comb2 = fc2 ? fc2.value : ''; if (fc2) fc2.classList.remove('campo-error');
  if (fc2 && !comb2) { fc2.classList.add('campo-error'); toast('Marca el nivel de combustible con el que llega el camión'); fc2.focus(); return; }
  const odo = odoN; const now = new Date().toISOString(); const cierre = { estado: 'cerrada', llegada_at: now, odometro_llegada: odo, km_real: odo && S.ruta.odometro_salida ? odo - S.ruta.odometro_salida : null, ...(comb2 ? { combustible_llegada: comb2 } : {}) }; await paso({ fn: 'update', table: 'rutas', match: { id: S.ruta.id }, patch: cierre }); Object.assign(S.ruta, cierre); await evento('llegada', `Llegada a bodega · odómetro ${odo.toLocaleString('es-PA')} km · ${S.paradas.filter(s => s.estado === 'parcial' || s.estado === 'no_entregada').length} devoluciones entregadas a bodega · ${S.incidencias.filter(i => i.ruta_id === S.ruta.id).length} incidencias`, { detalle: { odometro: odo, incidencias: S.incidencias.filter(i => i.ruta_id === S.ruta.id).length } }); stopPing(); toast('Ruta cerrada');
  if (comb2 && comb2 !== 'Lleno' && (S.reglas.combustible_lleno || {}).activo !== false) { try { await paso({ fn: 'insert', table: 'alertas', rows: [{ tipo: 'combustible', severidad: 'media', titulo: `${S.ruta.codigo}: regresó con combustible ${comb2}`, detalle: `Regla de DGP: el camión regresa lleno. ${S.conductor.nombre} marcó ${comb2} al llegar.`, entidad: 'ruta', destinatario: 'Torre de control', created_at: new Date().toISOString() }] }); } catch (e) { } }
  try { if (DB.getMode() === 'supabase' && Q.online()) { await Q.flush(); await load(); } } catch (e) { }   // el resumen de cierre se pinta con lo que hay en la base
  render(); }
let pingT = null; function startPing() { stopPing(); pingT = setInterval(async () => { if (!S.ruta || S.ruta.estado !== 'en_ruta') return; const p = await geo(true); if (p.lat == null) return; Q.push({ fn: 'insert', table: 'posiciones', rows: [{ ruta_id: S.ruta.id, lat: p.lat, lng: p.lng, velocidad: p.real ? null : 24, ts: new Date().toISOString() }] }); }, 30000); } function stopPing() { if (pingT) clearInterval(pingT); pingT = null; }
// -------- cobros en ruta --------
const tipoInc = c => ((S.tiposIncidente && S.tiposIncidente.length) ? S.tiposIncidente : TI_DEF).find(x => x.codigo === c);
const cobrosDe = r => (S.cobros || []).filter(c => c.ruta_id === r.id && c.estado !== 'anulado');
/* Tarjeta de cobros del viaje. editable = el conductor puede marcar Recibido / No recibido (en ruta o ruta cerrada, antes de entregar en oficina). */
/* 7-dic: un cobro de un cliente sin entrega en el viaje es una parada (servicio/cobro): se gestiona dentro de esa parada. */
const paradaCobro = cid => S.paradas.find(p => p.tipo === 'servicio' && p.subtipo === 'cobro' && p.cliente_id === cid);
function cobroFila(c, editable, soloCliente) {
  const F = S.form.cobro; const k = cli(c.cliente_id); const pc = !soloCliente && paradaCobro(c.cliente_id); const abierto = editable && !(pc && ['pendiente', 'en_sitio'].includes(pc.estado)) && ['pendiente', 'recibido', 'no_recibido'].includes(c.estado);
    let h = `<div class="q" style="grid-template-columns:1fr auto"><span><b>${esc(k.nombre || 'Cliente')}</b><br><span class="mini">${esc(c.documento || 'sin documento')} · ${esc(cbForma(c))}</span>${c.notas ? `<br><span class="mini">📝 ${esc(c.notas)}</span>` : ''}</span><span style="text-align:right"><b>B/. ${fmt(c.monto)}</b><br>${cbPill(c.estado)}</span></div>`;
    if (c.estado === 'recibido' || c.estado === 'entregado') h += `<div class="mini">Recibido B/. ${fmt(c.monto_recibido)}${c.estado === 'entregado' ? ` · entregado a ${esc(c.entregado_a || '')}` : ''}${c.nota_conductor ? ' · ' + esc(c.nota_conductor) : ''}</div>`;
    if (c.estado === 'no_recibido') h += `<div class="mini">No recibido: ${esc(c.causa_nombre || '')}${c.nota_conductor ? ' · ' + esc(c.nota_conductor) : ''}</div>`;
    if (abierto && F && F.id === c.id) {
      h += F.modo === 'si' ? `<label>Monto recibido B/.</label><input id="cob-m" type="number" inputmode="decimal" step="0.01" min="0.01" value="${(+(c.monto_recibido || c.monto)).toFixed(2)}">${c.forma === 'cheque' ? `<p class="mini" style="margin:4px 0">Revisa el cheque: ${esc(c.banco || '')} nº ${esc(c.numero_cheque || '')}, monto, fecha, beneficiario y firma.</p>` : ''}<label>Nota (obligatoria si el monto es distinto)</label><input id="cob-n" maxlength="200">`
        : `<label>¿Por qué no se recibió?</label><select id="cob-c"><option value="">— Elegir causa —</option>${cbCausas(S.causasCobro).map(x => `<option value="${esc(x.codigo)}">${esc(x.nombre)}</option>`).join('')}</select><label>Nota</label><input id="cob-n" maxlength="200" placeholder="Obligatoria en algunas causas">`;
      h += `<div class="row"><button class="big sec" data-cob-x>Cancelar</button><button class="big ${F.modo === 'si' ? '' : 'crit'}" data-cob-ok="${c.id}">${F.modo === 'si' ? 'Confirmar recibido' : 'Confirmar no recibido'}</button></div>`;
    } else if (abierto && c.estado === 'pendiente') h += `<div class="row"><button class="big" data-cob-si="${c.id}" style="padding:8px">Recibido</button><button class="big crit" data-cob-no="${c.id}" style="padding:8px">No recibido</button></div>`;
    else if (pc && c.estado === 'pendiente') h += `<div class="mini" style="margin-top:4px">💵 Se cobra en la parada ${pc.secuencia} de la ruta (haz check-in allí).</div>`;
    else if (abierto) h += `<div class="mini" style="margin-top:4px">¿Te equivocaste? <a href="#" data-cob-${c.estado === 'recibido' ? 'si' : 'no'}="${c.id}">corregir monto/nota</a> · <a href="#" data-cob-${c.estado === 'recibido' ? 'no' : 'si'}="${c.id}">cambiar a ${c.estado === 'recibido' ? 'no recibido' : 'recibido'}</a></div>`;
    return `<div style="border-bottom:1px solid var(--line);padding-bottom:6px;margin-bottom:6px">${h}</div>`; }
function cobrosHtml(r, editable, soloCliente) {
  const todos = cobrosDe(r); const cs = soloCliente ? todos.filter(c => c.cliente_id === soloCliente) : todos; if (!cs.length) return '';
  const tot = cs.reduce((a, c) => a + +c.monto, 0); const pend = cs.filter(c => c.estado === 'pendiente').length;
  const filas = cs.map(c => cobroFila(c, editable, soloCliente)).join('');
  if (soloCliente) return `<div style="margin-top:8px">${filas}</div>`;
  return `<div class="card"><h2 style="margin:0 0 2px">Cobros de este viaje</h2><p class="mini" style="margin:0 0 6px">${cs.length} cobro${cs.length === 1 ? '' : 's'} · B/. ${fmt(tot)}${pend ? ` · <b>${pend} por gestionar</b>` : ''}. Guarda el efectivo y los cheques: al regresar los entregas en la oficina con firma.</p>
  ${filas}</div>`;
}

function cobrosEventos() {
  document.querySelectorAll('[data-cob-si]').forEach(b => b.onclick = e => { e.preventDefault(); S.form.cobro = { id: b.dataset.cobSi, modo: 'si' }; render(); });
  document.querySelectorAll('[data-cob-no]').forEach(b => b.onclick = e => { e.preventDefault(); S.form.cobro = { id: b.dataset.cobNo, modo: 'no' }; render(); });
  document.querySelectorAll('[data-cob-x]').forEach(b => b.onclick = () => { S.form.cobro = null; render(); });
  document.querySelectorAll('[data-cob-ok]').forEach(b => b.onclick = () => cobroGuardar(b.dataset.cobOk));
}
async function cobroGuardar(id) {
  const c = (S.cobros || []).find(x => x.id === id); const F = S.form.cobro; if (!c || !F) return; const r = S.todas.find(x => x.id === c.ruta_id) || S.ruta;
  const si = F.modo === 'si'; const nota = ($('cob-n') ? $('cob-n').value : '').trim(); const m = si ? Math.round(+$('cob-m').value * 100) / 100 : null; const causa = si ? null : $('cob-c').value;
  // mismas validaciones que la base, para no encolar algo que se rechazará
  if (si && !(m > 0)) { toast('Escribe el monto recibido'); $('cob-m').focus(); return; }
  if (si && Math.abs(m - +c.monto) > 0.004 && nota.length < 3) { toast(`Recibiste B/. ${fmt(m)} y el cobro es B/. ${fmt(c.monto)}: explica la diferencia en la nota`); $('cob-n').focus(); return; }
  const ca = si ? null : cbCausas(S.causasCobro).find(x => x.codigo === causa);
  if (!si && !ca) { toast('Elige la causa'); $('cob-c').focus(); return; }
  if (!si && ca.requiere_nota && nota.length < 3) { toast(`La causa «${ca.nombre}» requiere una nota`); $('cob-n').focus(); return; }
  const p = await geo(true); const args = { cid: c.id, recibido: si, monto_recibido: m, causa, nota: nota || null, lat: p.lat, lng: p.lng };
  if (DB.getMode() === 'supabase') {
    await paso({ fn: 'rpc', name: 'registrar_cobro', args });
    Object.assign(c, si ? { estado: 'recibido', monto_recibido: m, causa_codigo: null, causa_nombre: null } : { estado: 'no_recibido', monto_recibido: null, causa_codigo: ca.codigo, causa_nombre: ca.nombre }, { nota_conductor: nota || null, gestion_at: new Date().toISOString(), conductor: S.conductor.nombre });
  } else { try { await cbRegistrarLocal(c, r, Object.assign({}, args), S.causasCobro, S.conductor.nombre); } catch (e) { toast(e.message || String(e)); return; } }
  await evento(si ? 'cobro_recibido' : 'cobro_no_recibido', `${si ? 'Cobro RECIBIDO' : 'Cobro NO recibido'} · ${cli(c.cliente_id).nombre || ''} · B/. ${fmt(si ? m : c.monto)} ${cbForma(c)}${ca ? ' · causa: ' + ca.nombre : ''}${nota ? ' · ' + nota : ''}`, { detalle: { cobro_id: c.id } }, p);
  const pc = paradaCobro(c.cliente_id);   // la base cierra la parada de cobro; aquí se refleja sin recargar
  if (pc && ['pendiente', 'en_sitio'].includes(pc.estado) && !cobrosDe(r).some(x => x.cliente_id === c.cliente_id && x.estado === 'pendiente')) { const ok = cobrosDe(r).some(x => x.cliente_id === c.cliente_id && ['recibido', 'entregado'].includes(x.estado)); Object.assign(pc, { estado: ok ? 'atendida' : 'no_entregada', checkout_at: new Date().toISOString(), resultado: ok ? 'Cobro recibido' : 'Cobro NO recibido' }); }
  S.form.cobro = null; toast(si ? `Cobro recibido · B/. ${fmt(m)}` : 'Cobro marcado como no recibido'); render();
}
// -------- firma y foto --------
/* 3-dic-2026 (DGP): sin firma no se cierra la parada. Entrega total o parcial: firma quien recibe. No entregada: firma el conductor. */
function borrarFirma() { S.form.firma = null; const c = document.querySelector('canvas.sig'); if (c) c.getContext('2d').clearRect(0, 0, c.width, c.height); }
document.addEventListener('click', e => { if (e.target.closest && e.target.closest('[data-firma-borrar]')) borrarFirma(); });
function initSig() { const c = document.querySelector('canvas.sig'); if (!c) return; const ctx = c.getContext('2d'); c.width = c.offsetWidth * 2; c.height = 280; ctx.scale(2, 2); ctx.lineWidth = 2; ctx.lineCap = 'round'; ctx.strokeStyle = '#0F172A'; if (S.form.firma) { const im = new Image(); im.onload = () => ctx.drawImage(im, 0, 0, c.offsetWidth, 140); im.src = S.form.firma; } let d = false; const pos = e => { const r = c.getBoundingClientRect(); const t = e.touches ? e.touches[0] : e; return [t.clientX - r.left, t.clientY - r.top]; };
  const down = e => { d = true; ctx.beginPath(); ctx.moveTo(...pos(e)); e.preventDefault(); }, move = e => { if (!d) return; ctx.lineTo(...pos(e)); ctx.stroke(); S.form.firma = c.toDataURL('image/png'); e.preventDefault(); }, up = () => d = false;
  c.addEventListener('pointerdown', down); c.addEventListener('pointermove', move); window.addEventListener('pointerup', up); }
/* Dos botones: «Tomar foto» abre la cámara dentro de la app (getUserMedia); «Subir archivo» abre la galería / archivos.
   Si el navegador no deja usar la cámara, «Tomar foto» abre la cámara del teléfono (input capture). destino: '' = formulario, 'inc' = incidente. */
const fotoBotones = (destino = '') => `<div class="row foto-btns"><button type="button" class="big info" data-foto-cam="${destino}" style="padding:10px">📷 Tomar foto</button><label class="big sec" style="padding:10px;cursor:pointer">🖼 Subir archivo<input type="file" accept="image/*" data-foto-file="${destino}" hidden></label></div>`;
/* 21-nov: delegado en el documento. Antes se enganchaba pantalla por pantalla y en la inspección previa (salida) faltaba
   la llamada: «Tomar foto» no hacía nada. Ahora cualquier botón de foto funciona en cualquier pantalla u hoja. */
function fotoEventos() { }
document.addEventListener('click', e => { const b = e.target.closest && e.target.closest('[data-foto-cam]'); if (b) { e.preventDefault(); tomarFoto(b.dataset.fotoCam); } });
document.addEventListener('change', e => { const i = e.target; if (i && i.matches && i.matches('[data-foto-file]')) foto(i, i.dataset.fotoFile); });
function fotoComprimir(src, cb) { const img = new Image(); img.onload = () => { const cv = document.createElement('canvas'); const k = Math.min(1, 1024 / Math.max(img.width, img.height)); cv.width = Math.round(img.width * k); cv.height = Math.round(img.height * k); cv.getContext('2d').drawImage(img, 0, 0, cv.width, cv.height); cb(cv.toDataURL('image/jpeg', .62)); }; img.onerror = () => toast('No se pudo leer la imagen'); img.src = src; }
function agregarFoto(dataUrl, destino) {
  if (destino === 'inc') { S.inc = S.inc || {}; S.inc.foto = dataUrl; const el = $('i-foto'); if (el) { el.src = dataUrl; el.style.display = 'block'; } toast('Foto adjuntada'); return; }
  S.form.foto = dataUrl; const el = document.querySelector('.foto:not(#i-foto)'); if (el) { el.src = dataUrl; el.style.display = 'block'; }
  const max = (S.reglas.fotos_entrega || {}).maximo || 3; const box = $('fotos');
  if (box) { S.form.fotos = (S.form.fotos || []).concat([dataUrl]).slice(-max); box.innerHTML = S.form.fotos.map(x => `<img src="${esc(urlFoto(x))}" alt="">`).join(''); }
  toast(`Foto adjuntada${box ? ' (' + S.form.fotos.length + '/' + max + ')' : ''}`);
}
function foto(input, destino = '') { const f = input.files[0]; if (!f) return; const u = URL.createObjectURL(f); fotoComprimir(u, d => { URL.revokeObjectURL(u); agregarFoto(d, destino); }); input.value = ''; }
function fotoCapturaNativa(destino) { const i = document.createElement('input'); i.type = 'file'; i.accept = 'image/*'; i.setAttribute('capture', 'environment'); i.onchange = () => foto(i, destino); i.click(); }
async function tomarFoto(destino = '') {
  if (!window.isSecureContext || !navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) return fotoCapturaNativa(destino);
  let stream; try { stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: 'environment' }, width: { ideal: 1920 }, height: { ideal: 1080 } }, audio: false }); }
  catch (e) { toast(e && e.name === 'NotAllowedError' ? 'Permite el uso de la cámara para esta página (o usa «Subir archivo»)' : 'No se pudo abrir la cámara: se abre la del teléfono'); if (!(e && e.name === 'NotAllowedError')) fotoCapturaNativa(destino); return; }
  const ov = document.createElement('div'); ov.id = 'cam-ov';
  ov.innerHTML = `<video autoplay playsinline muted></video><div class="cam-bar"><button class="big sec" data-c="x">Cancelar</button><button class="big" data-c="ok">● Capturar</button></div>`;
  document.body.appendChild(ov); const v = ov.querySelector('video'); v.srcObject = stream;
  const cerrar = () => { stream.getTracks().forEach(t => t.stop()); ov.remove(); };
  ov.querySelector('[data-c=x]').onclick = cerrar;
  ov.querySelector('[data-c=ok]').onclick = () => { if (!v.videoWidth) return toast('La cámara aún no está lista'); const cv = document.createElement('canvas'); cv.width = v.videoWidth; cv.height = v.videoHeight; cv.getContext('2d').drawImage(v, 0, 0); cerrar(); fotoComprimir(cv.toDataURL('image/jpeg', .9), d => agregarFoto(d, destino)); };
}
function hoja(html) { cerrarHoja(); const h = document.createElement('div'); h.id = 'hoja'; h.innerHTML = `<div class="hoja-in card">${html}</div>`; h.onclick = e => { if (e.target === h) cerrarHoja(); }; document.body.appendChild(h); }
function cerrarHoja() { const h = $('hoja'); if (h) h.remove(); }
// -------- preparación de salida (infografía, pasos 3 y 4) --------
function prepHtml(r) {
  const q = S.paquetes.filter(x => x.ruta_id === r.id); const fir = q.filter(x => ['firmado', 'registrado', 'en_bodega', 'entregado_gd'].includes(x.estado)).length; const ver = q.filter(x => x.estado !== 'pendiente' && ['verificado', 'firmado', 'registrado', 'en_bodega', 'entregado_gd'].includes(x.estado)).length;
  const col = r.color || '#64748B'; const h = (col.replace('#', '')); const n = parseInt(h, 16); const claro = ((n >> 16) * 299 + ((n >> 8) & 255) * 587 + (n & 255) * 114) / 1000 > 160;
  return `<div style="background:${col};color:${claro ? '#0F172A' : '#fff'};border-radius:12px;padding:12px;margin-top:10px"><div style="font-size:22px;font-weight:800;letter-spacing:.02em">${esc((r.color_nombre || '').toUpperCase())}</div><div style="font-size:13px">Tu color de ruta · ${q.length} facturas · ${r.cajas || 0} cajas</div></div>
  <div class="kv" style="margin-top:8px"><b>Paquetes impresos</b><span>${q.filter(x => x.impreso_at).length}/${q.length}</span><b>Verificados</b><span>${ver}/${q.length}</span><b>Firmados</b><span>${fir}/${q.length}</span></div>
  ${!r.area_cargue_at ? `<p class="mini" style="margin:8px 0 0">Revisa la cantidad de facturas, identifica el color de tu ruta y lleva la mercancía al área de cargue.</p><button class="big" data-area="${r.id}">Mercancía en el área de cargue</button>` : !r.verificador_llamado_at ? `<button class="big info" data-llamar="${r.id}">Llamar al verificador</button>` : `<p class="mini" style="margin:8px 0 0">Verificador llamado a las ${new Date(r.verificador_llamado_at).toLocaleTimeString('es-PA', { hour: '2-digit', minute: '2-digit' })}. Dicta los artículos y cantidades de cada factura; al final firman los dos. La ruta se libera cuando todo esté firmado y registrado en Books.</p>`}`;
}
// -------- render --------
function header() { const q = Q.list().length; const on = Q.online(); const dz = Q.dead().length; $('hd-st').innerHTML = `<i></i>${on ? 'En línea' : 'Sin señal'}${q ? ' · ' + q + ' en cola' : ''}${dz ? ' · ' + dz + ' sin sincronizar' : ''}${S.sinSenalDesde ? ' · datos de ' + new Date(S.sinSenalDesde).toLocaleTimeString('es-PA', { hour: '2-digit', minute: '2-digit' }) : ''}`; $('hd-st').className = 'st' + (on ? '' : ' off') + (dz ? ' reint' : ''); $('hd-st').onclick = dz ? async () => { if (!confirm(`Hay ${dz} cambio(s) que la base rechazó. ¿Reintentar enviarlos ahora?`)) return; const n = await Q.revivir(); await Q.flush(); header(); const quedan = Q.dead().length; toast(quedan ? `${n - quedan} enviados · ${quedan} siguen rechazados` : `${n} cambio(s) enviados`); try { await load(); render(); } catch (e) { } } : null; $('hd-sub').textContent = S.conductor ? `${S.conductor.nombre}${S.ruta ? ' · ' + S.ruta.codigo + ' · v' + (S.ruta.version || 1) : ''} · ${DB.getMode() === 'supabase' ? 'Supabase' : 'modo local'}` : 'Elige tu usuario'; }
function render() {
  header(); const M = $('main'); const B = $('bottom'); B.classList.add('hidden');
  if (!S.conductor) { M.innerHTML = `<div class="login"><div class="logo"><img src="img/arbol-192.png" alt="DGP"></div><h1 style="text-align:center">¿Quién conduce hoy?</h1><p class="mini" style="text-align:center">Demo: sin contraseña. En producción, SSO de DGP.</p>${S.personas.map(p => `<div class="opt" data-p="${p.id}"><div class="av">${p.nombre.split(' ').map(x => x[0]).join('')}</div><div><b>${esc(p.nombre)}</b><span class="mini">Conductor</span></div></div>`).join('')}</div>`; document.querySelectorAll('[data-p]').forEach(o => o.onclick = async () => { S.conductor = S.personas.find(p => p.id === o.dataset.p); localStorage.setItem('dgp_conductor', JSON.stringify(S.conductor)); await load(); S.screen = S.ruta && S.ruta.estado === 'en_ruta' ? 'ruta' : 'home'; render(); }); return; }
  const RST = { publicada: ['En preparación en bodega', 'p-mut'], en_cargue: ['Cargando en bodega', 'p-info'], liberada: ['Lista para salir', 'p-ok'], en_ruta: ['En ruta', 'p-warn'], cerrada: ['Cerrada', 'p-ok'], conciliada: ['Conciliada', 'p-ok'] };
  const incHtml = (list) => list.length ? list.slice(0, 8).map(i => { const r = S.todas.find(x => x.id === i.ruta_id) || {}; return `<div class="q" style="grid-template-columns:auto 1fr auto"><span class="pill ${i.tipo === 'demora' ? 'p-warn' : (tipoInc(i.tipo) || {}).severidad === 'alta' || i.tipo === 'accidente' ? 'p-crit' : 'p-info'}">${esc(i.tipo === 'demora' ? 'Demora' : (tipoInc(i.tipo) || {}).nombre || i.tipo)}</span><span><b>${r.codigo || ''}</b> · ${esc(i.descripcion || '')}${i.demora_min ? ' · ' + i.demora_min + ' min' : ''}<div class="mini">${new Date(i.created_at).toLocaleTimeString('es-PA', { hour: '2-digit', minute: '2-digit' })}</div></span><span class="pill ${i.estado === 'cerrada' ? 'p-ok' : 'p-mut'}">${i.estado === 'cerrada' ? 'Cerrada' : 'Abierta'}</span></div>`; }).join('') : '<p class="mini">Sin incidencias hoy.</p>';
  if (!S.ruta || S.screen === 'home') {
    // 8-dic (Miguel): filtro por fecha (por defecto hoy); vacío = todas
    if (S.fechaF === undefined) S.fechaF = hoyPA();
    const LT = S.todas.filter(r => !S.fechaF || r.fecha === S.fechaF);
    const hoy = `${new Date().toLocaleDateString('es-PA', { weekday: 'long', timeZone: 'America/Panama' })} ${fmtF(hoyPA())}`;
    M.innerHTML = `<div class="card"><h1>Hola, ${esc(S.conductor.nombre.split(' ')[0])}</h1><p class="mini" style="margin:0 0 6px">${hoy} · ${LT.length} ruta${LT.length === 1 ? '' : 's'} ${S.fechaF ? 'el ' + fmtF(S.fechaF) : 'en total'}</p>
      <label>Fecha</label><input type="date" id="f-fechaF" value="${S.fechaF || ''}">
      ${LT.length ? LT.map(r => { const ps = S.paradasTodas.filter(p => p.ruta_id === r.id); const ent = ps.filter(p => p.tipo === 'entrega'); const done = ps.filter(p => !['pendiente', 'en_sitio'].includes(p.estado)).length; const st = RST[r.estado] || [r.estado, 'p-mut']; const activa = ['liberada', 'en_ruta', 'cerrada', 'conciliada'].includes(r.estado); return `<div class="card" style="margin:10px 0 0;padding:12px"><div class="t"><div><b>${r.codigo}</b> · ${esc(r.zona_codigo || '')}<div class="mini">${ent.length} entregas · ${r.cajas || 0} cajas · B/. ${fmt(r.valor)} · salida ${r.hora_salida || '07:00'} · regreso ${r.hora_fin_prevista || '—'}${r.ayudante ? ' · ayudante ' + esc(r.ayudante) : ''}</div></div><span class="pill ${st[1]}">${st[0]}</span></div>${ps.length ? `<div class="prog"><i style="width:${done / ps.length * 100}%"></i></div><div class="mini">${done}/${ps.length} paradas · primera: ${ent[0] && ent[0].cliente_id ? esc(cli(ent[0].cliente_id).nombre) : '—'}</div>` : ''}${activa ? `<button class="big" data-open="${r.id}">${r.estado === 'liberada' ? 'Iniciar ruta' : r.estado === 'en_ruta' ? 'Continuar ruta' : 'Ver resumen'}</button>` : prepHtml(r)}</div>`; }).join('') : `<div class="card" style="margin-top:10px;padding:12px"><b>Sin rutas asignadas hoy</b><p class="mini">Cuando planificación te asigne una ruta aparecerá aquí. ${DB.getMode() === 'local' ? 'Modo local: abre la torre de control en este mismo navegador.' : ''}</p></div>`}
      </div>
      <div class="card"><h2>Mis incidencias</h2>${incHtml(S.incidencias)}</div>
      <button class="big sec" id="b-reload">Actualizar</button>${btnTorre()}<button class="big sec" id="b-logout">${PROD ? 'Cerrar sesión' : 'Cambiar usuario'}</button>`;
    $('f-fechaF').onchange = e => { S.fechaF = e.target.value; render(); };
    $('b-reload').onclick = async () => { await load(); render(); }; $('b-logout').onclick = () => { if (Auth.activo) { /* 12-dic-2026: cola o rechazados que solo viven en memoria (almacenamiento lleno): se intentan guardar; si no caben, no se cierra sesión */ if (Q.mem || Q.deadMem) { try { localStorage.removeItem(snapKey()); } catch (e) { } if (Q.mem) Q.save(Q.mem); if (Q.deadMem) Q.saveDead(Q.deadMem); } if (Q.mem || Q.deadMem) { alert(`Hay ${(Q.mem || []).length + (Q.deadMem || []).length} cambios que solo están en la memoria de la app (el teléfono está lleno). Si cierras sesión se pierden. Espera a tener señal para que se envíen, o libera espacio en el teléfono, y vuelve a intentarlo.`); return; } const n = Q.list().length; if (n && !confirm(`Hay ${n} eventos sin sincronizar en este teléfono. Si cierras sesión se enviarán cuando vuelvas a entrar con tu usuario. ¿Cerrar sesión?`)) return; try { localStorage.removeItem(snapKey()); } catch (e) { } return Auth.logout(); }   /* B10: la copia de trabajo (clientes y paradas) no queda en un teléfono compartido */ localStorage.removeItem('dgp_conductor'); S.conductor = null; S.ruta = null; S.screen = 'home'; render(); };
    document.querySelectorAll('[data-area]').forEach(b => b.onclick = () => prepArea(S.todas.find(r => r.id === b.dataset.area)));
    document.querySelectorAll('[data-llamar]').forEach(b => b.onclick = () => prepLlamar(S.todas.find(r => r.id === b.dataset.llamar)));
    document.querySelectorAll('[data-open]').forEach(b => b.onclick = async () => { S.ruta = S.rutas.find(r => r.id === b.dataset.open); S.screen = 'ruta'; await load(); render(); if (S.ruta && S.ruta.estado === 'en_ruta') startPing(); });
    return;
  }
  const r = S.ruta; const ent = S.paradas.filter(s => s.tipo === 'entrega'); const done = S.paradas.filter(s => !['pendiente', 'en_sitio'].includes(s.estado)).length; const cur = curStop();
  if (S.rutas.length > 1) { /* selector */ }
  if (r.estado === 'liberada') {
    M.innerHTML = `<div class="card"><button class="big sec" data-home style="display:inline-flex;width:auto;padding:6px 10px;font-size:12px;margin:0 0 8px">‹ Mi día</button><h1>Inspección previa · ${r.codigo}</h1><div class="kv"><b>Vehículo</b><span>${esc(r.conductor)} · ${S.paradas.length} paradas · ${ent.length} entregas</span><b>Bultos</b><span>${r.cajas} cajas · B/. ${fmt(r.valor)}</span><b>Salida prevista</b><span class="eta">${r.hora_salida || '07:00'}</span></div>
      <label>Kilometraje del tablero (odómetro, km)</label><input id="f-odo" type="number" inputmode="numeric" ${PROD ? 'placeholder="Los km que marca el tablero ahora" required' : 'value="48212"'}><label>Combustible <span class="mini">· el camión sale lleno</span></label><select id="f-comb"><option selected>Lleno</option><option>3/4</option><option>1/2</option><option>1/4</option><option>Reserva</option></select>
      ${esCamion(r) ? '<label>Pallets cargados</label><input id="f-pal" type="number" inputmode="numeric" placeholder="Ej.: 12">' : ''}
      <label>Lista de verificación</label>${['Luces y direccionales', 'Llantas y presión', 'Frenos', 'Documentos y Panapass', 'Carga asegurada'].map((t, i) => `<div class="q"><span>${t}</span><span></span><input type="checkbox" data-chk checked style="width:22px;height:22px;margin:0"></div>`).join('')}
      <label>Foto del odómetro (opcional)</label>${fotoBotones()}<img class="foto" alt="">
      <button class="big" id="b-salida">Registrar salida de bodega</button></div>${cobrosHtml(r, false)}`; $('b-salida').onclick = salida; document.querySelector('[data-home]').onclick = () => { S.screen = 'home'; render(); }; return;
  }
  if (r.estado === 'cerrada' || r.estado === 'conciliada') { M.innerHTML = `<div class="card"><button class="big sec" data-home style="display:inline-flex;width:auto;padding:6px 10px;font-size:12px;margin:0 0 8px">‹ Mi día</button><h1>Ruta cerrada · ${r.codigo}</h1><div class="kv"><b>Paradas</b><span>${done}/${S.paradas.length}</span><b>Entregas totales</b><span>${ent.filter(s => s.estado === 'atendida').length}</span><b>Parciales</b><span>${ent.filter(s => s.estado === 'parcial').length}</span><b>No entregadas</b><span>${ent.filter(s => s.estado === 'no_entregada').length}</span><b>Km reales</b><span>${r.km_real ?? '—'}</span><b>Incidencias</b><span>${S.incidencias.filter(i => i.ruta_id === r.id).length}</span></div><p class="mini">La torre de control concilia costos, combustible y Panapass.</p><h2 style="margin-top:8px">Incidencias de esta ruta</h2>${incHtml(S.incidencias.filter(i => i.ruta_id === r.id))}</div>${cobrosHtml(r, r.estado === 'cerrada')}`; document.querySelector('[data-home]').onclick = () => { S.screen = 'home'; render(); }; cobrosEventos(); return; }
  // en ruta
  if (S.reorden) { renderOrden(M); return; }
  let html = `<div class="card" style="padding:10px 14px"><div class="t"><div><button class="big sec" data-home style="display:inline-flex;width:auto;padding:6px 10px;font-size:12px;margin:0 8px 0 0">‹ Mi día</button><b>${r.codigo}</b> <span class="mini">· ${done}/${S.paradas.length} paradas · regreso ${r.hora_fin_prevista || '—'}</span></div><span class="pill p-info">v${r.version || 1}</span></div><div class="prog"><i style="width:${done / Math.max(S.paradas.length, 1) * 100}%"></i></div>${ordenMovibles().length > 1 ? `<button class="big sec" data-orden style="padding:9px;font-size:14px">↕ Cambiar orden de entrega</button>` : ''}</div>`;
  html += cobrosHtml(r, true);
  const pintar = (s, gi, gn) => {
    const c = s.cliente_id ? cli(s.cliente_id) : null; const p = s.pedido_id ? ped(s.pedido_id) : null; const isCur = cur && cur.id === s.id; const isDone = !['pendiente', 'en_sitio'].includes(s.estado);
    const title = s.tipo === 'entrega' ? (p && p.encomienda_empresa ? `Encomienda ${p.encomienda_empresa} · para ${c.nombre}` : c.nombre) : s.tipo === 'servicio' ? `${subDe(s).t} · ${lugarDe(s)}${s.referencia ? ' · ' + s.referencia : ''}` : s.tipo === 'almuerzo' ? 'Almuerzo del equipo' : s.tipo === 'compra' ? 'Compra en proveedor' : s.tipo;
    let body = `<div class="t"><div><b>${s.secuencia}. ${gi ? `Factura ${gi + 1} de ${gn}` : esc(title)}</b><div class="mini">${s.tipo === 'entrega' ? `${esc(p.numero_factura || 'Sin factura · ' + (p.numero_so || ''))} · ${p.cajas} bultos · B/. ${fmt(p.valor)}<br>${esc(((p && p.direccion_entrega) || c.direccion || '').slice(0, 70))}${c.ventana_inicio ? `<br>Ventana ${c.ventana_inicio}–${c.ventana_fin}` : ''} · ${esc(c.contacto || '')} ${esc(c.telefono || '')}` : esc(s.notas || '')}</div></div><div style="text-align:right">${gi ? '' : `<div class="eta">${s.eta || '—'}</div>`}<span class="pill ${{ pendiente: 'p-mut', en_sitio: 'p-info', atendida: 'p-ok', parcial: 'p-warn', no_entregada: 'p-crit' }[s.estado] || 'p-mut'}">${(s.tipo === 'servicio' ? Object.assign({ pendiente: 'Pendiente', en_sitio: 'En sitio' }, subDe(s).est) : { pendiente: 'Pendiente', en_sitio: 'En sitio', atendida: 'Atendida', parcial: 'Parcial', no_entregada: 'No entregada' })[s.estado] || s.estado}</span></div></div>`;
    const cobP = s.cliente_id ? cobrosDe(r).filter(c => c.cliente_id === s.cliente_id && c.estado === 'pendiente') : [];
    if (cobP.length && !isDone) body += `<div class="mini" style="margin-top:6px;color:#B45309"><b>💵 Cobrar B/. ${fmt(cobP.reduce((a, c) => a + +c.monto, 0))}</b> · ${cobP.map(c => esc(cbForma(c))).join(' · ')} (ver «Cobros de este viaje»)</div>`;
    if (!isCur && s.estado === 'pendiente' && !(cur && cur.estado === 'en_sitio') && visitaDe(s).find(x => x.estado === 'pendiente') === s)
      body += `<button class="big sec" data-elegir="${s.id}" style="margin-top:8px">Ir a este cliente</button>`;
    // 15-dic-2026 (Miguel): con la ubicación sin confirmar (aproximada o dudosa) «Navegar» busca por el TEXTO de la dirección
    // de la orden («negocio, dirección, Panamá») y no lleva al punto aproximado, que puede estar a km del cliente.
    const nav = !isCur || s.estado !== 'pendiente' || !['entrega', 'servicio'].includes(s.tipo) ? null
      : s.tipo === 'servicio' ? GEO.destinoNavegar({ nombre: '', direccion: (s.detalle || {}).direccion || '', lat: s.lat, lng: s.lng, estado: 'manual' })
      : GEO.destinoNavegar({ nombre: p && p.encomienda_empresa ? p.encomienda_empresa : (c && c.nombre) || '', direccion: (p && p.direccion_entrega) || (s.detalle || {}).direccion || (c && c.direccion) || '',
          lat: s.lat, lng: s.lng, estado: p && p.encomienda_id ? 'manual' : p && (p.direccion_id || p.entrega_lat != null) ? p.entrega_geo_estado : (c && c.geo_estado) });
    if (isCur && s.estado === 'pendiente') body += `<div class="row">${nav ? `<a class="big sec" href="${esc(nav.url)}" target="_blank" rel="noopener"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M12 22s7-7 7-12a7 7 0 10-14 0c0 5 7 12 7 12z"/><circle cx="12" cy="10" r="2.5"/></svg>Navegar</a>` : ''}<button class="big" data-ci="${s.id}">Check-in (GPS)${gn > 1 && !visitaDe(s).some(x => x.checkin_at) ? ` · ${gn - gi} facturas` : ''}</button></div>`;
    if (nav && nav.modo === 'texto') body += `<div class="mini" style="margin-top:6px;color:#B45309">📍 Ubicación sin confirmar: «Navegar» busca la dirección «${esc(nav.texto.slice(0, 90))}».${nav.punto ? ` <a href="${esc(nav.punto)}" target="_blank" rel="noopener">Ver punto aproximado</a>` : ''}</div>`;
    // 10-dic-2026 (Miguel): si marcó la llegada por error, la deshace (vuelve a pendiente) y puede ir a otro cliente
    if (isCur && s.estado === 'en_sitio' && !gi) body += `<button type="button" class="big sec" data-deshacer="${s.id}" style="display:inline-flex;width:auto;padding:5px 10px;font-size:12px;margin-top:6px">↩ Deshacer llegada (la marqué por error)</button>`;
    if (isCur && s.estado === 'en_sitio' && s.tipo === 'entrega') {
      const ls = S.lineas.filter(l => l.pedido_id === p.id);
      body += `<div class="mini" style="margin-top:8px">Check-in a ${s.distancia_checkin_m ?? '—'} m · ${new Date(s.checkin_at).toLocaleTimeString('es-PA', { hour: '2-digit', minute: '2-digit' })}</div>
      <label>Recibe (nombre) *</label><input id="f-rec" placeholder="Nombre de quien recibe" autocomplete="off" value="${esc(S.form.rec ?? c.recibe_defecto ?? '')}">
      <label id="f-firma-lbl">Firma de quien recibe *${gi && S.form.firma ? ' <span class="mini">· la misma de la factura anterior (bórrala si firma otra persona)</span>' : ''}</label><canvas class="sig"></canvas><button type="button" class="big sec" data-firma-borrar style="padding:6px;margin-top:4px">Borrar firma</button>
      <label>Fotos de evidencia (hasta ${(S.reglas.fotos_entrega || {}).maximo || 3})</label>${fotoBotones()}<div class="fotos" id="fotos">${(S.form.fotos || []).map(f => `<img src="${esc(urlFoto(f))}" alt="">`).join('')}</div>
      <div class="act3"><button class="big" data-ent="total" data-s="${s.id}"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><path d="M5 12l5 5L20 7"/></svg>Entrega total</button><button class="big warn" data-modo="p">Parcial…</button><button class="big crit" data-modo="n">No entregada…</button></div>
      <div id="pan-p" class="panel-ent" hidden><h2 style="margin:10px 0 2px">Entrega parcial</h2><label>Artículos (cajas entregadas / requeridas)</label>${ls.map(l => { const a = S.articulos.find(x => x.sku === l.sku) || {}; return `<div class="q"><span>${esc(a.nombre || l.sku)}<br><span class="mini">${l.sku}</span></span><span class="mini">/ ${l.cantidad_cajas}</span><input type="number" inputmode="numeric" min="0" max="${l.cantidad_cajas}" step="1" data-q="${l.sku}" data-req="${l.cantidad_cajas}" value="${l.cantidad_cajas}"></div>`; }).join('')}
      <label>Causa de la entrega parcial *</label><select id="f-causa-p"><option value="">— Elegir causa —</option>${causasEntregaPara(S.causasEntrega, 'parcial').map(x => `<option value="${esc(x.codigo)}">${esc(x.nombre)}</option>`).join('')}</select><label>Nota</label><input id="f-nota-p" maxlength="200" placeholder="Obligatoria en algunas causas">
      <button class="big warn" data-ent="parcial" data-s="${s.id}">Confirmar entrega parcial</button></div>
      <div id="pan-n" class="panel-ent" hidden><h2 style="margin:10px 0 2px">No entregada</h2><label>Causa de la no entrega *</label><select id="f-causa-n"><option value="">— Elegir causa —</option>${causasEntregaPara(S.causasEntrega, 'no_entrega').map(x => `<option value="${esc(x.codigo)}">${esc(x.nombre)}</option>`).join('')}</select><label>Nota</label><input id="f-nota-n" maxlength="200" placeholder="Obligatoria en algunas causas">
      <label>¿El cliente pidió otra fecha de entrega? (opcional)</label><input id="f-fecha-n" type="date" min="${hoyPA()}"><div class="mini" style="margin:2px 0 8px">Si la dejas en blanco, el paquete se queda en tu camión y va primero en tu próximo viaje. Con fecha, va primero ese día.</div>
      <button class="big crit" data-ent="no" data-s="${s.id}">Confirmar no entregada</button></div>`;
    }
    if (s.tipo === 'servicio' && s.subtipo === 'cobro' && !isDone) body += isCur && s.estado === 'en_sitio' ? `<div class="mini" style="margin-top:8px">Check-in a ${s.distancia_checkin_m ?? '—'} m · marca cada cobro como recibido o no recibido; la parada se cierra sola.</div>${cobrosHtml(r, true, s.cliente_id)}` : cobrosHtml(r, false, s.cliente_id);
    else if (isCur && s.estado === 'en_sitio' && s.tipo === 'servicio') { const T = subDe(s); const k = s.subtipo || 'servicio'; const esp = (s.detalle || {}).esperado || [];
      body += `<div class="mini" style="margin-top:8px">Check-in a ${s.distancia_checkin_m ?? '—'} m · ${s.checkin_at ? new Date(s.checkin_at).toLocaleTimeString('es-PA', { hour: '2-digit', minute: '2-digit' }) : ''}</div>
      ${k !== 'servicio' && esp.length ? `<label>${k === 'recogida' ? 'Lo que recoges' : 'Lo que retiras'} (cantidad real / esperada)</label>${esp.map((a, i) => `<div class="q"><span>${esc(a.articulo)}</span><span class="mini">${a.cantidad != null ? '/ ' + a.cantidad : ''}</span><input type="number" inputmode="decimal" min="0" step="any" data-sq="${i}" value="${a.cantidad ?? ''}"></div>`).join('')}` : ''}
      <label>${T.quien} *</label><input id="f-srec" autocomplete="off" placeholder="Nombre" value="${esc(S.form.srec ?? (k === 'recogida' ? '' : c.recibe_defecto) ?? '')}">
      <label>Firma</label><canvas class="sig"></canvas>
      <label>${k === 'recogida' ? 'Foto de la factura o nota de entrega del proveedor' : k === 'retiro' ? 'Fotos de la mercancía retirada' : 'Fotos del trabajo'} (hasta ${(S.reglas.fotos_entrega || {}).maximo || 3})</label>${fotoBotones()}<div class="fotos" id="fotos">${(S.form.fotos || []).map(f => `<img src="${esc(urlFoto(f))}" alt="">`).join('')}</div>
      <label>Nota</label><input id="f-snota" maxlength="250" placeholder="${k === 'servicio' ? 'Ej.: se instalaron 2 dispensadores' : 'Obligatoria si algo no cuadra'} · obligatoria si no se pudo">
      <div class="act3" style="grid-template-columns:1.3fr 1fr"><button class="big" data-srv="ok" data-s="${s.id}">${T.btnOk}</button><button class="big crit" data-srv="no" data-s="${s.id}">${T.btnNo}</button></div>`; }
    if (isCur && s.estado === 'en_sitio' && s.tipo !== 'entrega' && s.tipo !== 'servicio') body += `${s.tipo === 'compra' ? `<label>Foto de la factura del proveedor</label>${fotoBotones()}<img class="foto" alt="">` : ''}<button class="big" data-fin="${s.id}">${s.tipo === 'almuerzo' ? 'Terminar almuerzo' : 'Registrar compra'}</button>`;
    if (isDone && s.resultado) body += `<div class="mini" style="margin-top:6px">${esc(s.resultado)}${s.receptor ? ' · recibe ' + esc(s.receptor) : ''}${s.firma ? ' · firma ✔' : ''}${s.foto ? ' · foto ✔' : ''}</div>`;
    return gn > 1 ? `<div style="${gi ? 'border-top:1px dashed #CBD5E1;margin-top:10px;padding-top:10px' : ''}">${body}</div>` : `<div class="card ${isCur ? 'cur' : ''} ${isDone ? 'done' : ''}">${body}</div>`;
  };
  html += visitas().map(g => { const n = g.paradas.length; if (n === 1) return pintar(g.paradas[0], 0, 1);
    const ab = g.paradas.filter(abierta).length; const esCur = cur && g.paradas.some(x => x.id === cur.id); const tot = g.paradas.reduce((a, x) => a + (+ped(x.pedido_id).valor || 0), 0);
    return `<div class="card ${esCur ? 'cur' : ''} ${ab ? '' : 'done'}"><div class="mini" style="margin-bottom:8px;padding:6px 8px;border-radius:8px;background:#EFF6FF;color:#1E40AF"><b>Visita con ${n} facturas</b> · llegada ${g.paradas[0].eta || '—'} · mismo cliente y dirección · B/. ${fmt(tot)}${ab ? ` · <b>entrega las ${n} antes de seguir</b>` : ''}</div>${g.paradas.map((s, i) => pintar(s, i, n)).join('')}</div>`; }).join('');
  if (!cur) html += `<div class="card"><h2>Llegada a bodega</h2><label>Kilometraje del tablero al llegar (odómetro, km) * <span class="mini">obligatorio para cerrar</span></label><input id="f-odo2" type="number" inputmode="numeric" min="1" step="1" required ${PROD ? `placeholder="${+r.odometro_salida ? 'Salió con ' + (+r.odometro_salida).toLocaleString('es-PA') + ' km' : 'Lectura actual'}"` : `value="${(+r.odometro_salida || 48212) + Math.round((+r.km_plan || 60) * 1.06)}"`}><label>Combustible al llegar * <span class="mini">· debe regresar lleno (llénalo antes de entrar)</span></label><select id="f-comb2"><option value="">— Marca el nivel —</option>${['Lleno', '3/4', '1/2', '1/4', 'Reserva'].map(n => `<option>${n}</option>`).join('')}</select>${esCamion(r) ? `<label>Pallets devueltos (salieron ${r.pallets_salida ?? '—'})</label><input id="f-palr" type="number" inputmode="numeric" value="${r.pallets_salida ?? ''}"><label class="row" style="align-items:center"><input type="checkbox" id="f-palb" checked style="width:22px;height:22px;margin:0"> Pallets en buen estado</label>` : ''}<button class="big" id="b-llegada">Cerrar ruta</button></div>`;
  M.innerHTML = html; initSig(); cobrosEventos(); const bh = document.querySelector('[data-home]'); if (bh) bh.onclick = () => { S.screen = 'home'; render(); };
  document.querySelectorAll('[data-ci]').forEach(b => b.onclick = () => checkin(S.paradas.find(s => s.id === b.dataset.ci)));
  document.querySelectorAll('[data-deshacer]').forEach(b => b.onclick = () => deshacerCheckin(S.paradas.find(s => s.id === b.dataset.deshacer)));
  const bo = document.querySelector('[data-orden]'); if (bo) bo.onclick = ordenAbrir;
  document.querySelectorAll('[data-elegir]').forEach(b => b.onclick = () => { S.sel = b.dataset.elegir; S.form = {}; render(); const el = document.querySelector('.card.cur'); if (el) el.scrollIntoView({ behavior: 'smooth', block: 'start' }); });
  document.querySelectorAll('[data-ent]').forEach(b => b.onclick = () => cerrarParada(S.paradas.find(s => s.id === b.dataset.s), b.dataset.ent));
  document.querySelectorAll('[data-modo]').forEach(b => b.onclick = () => { const m = b.dataset.modo; const pp = $('pan-p'), pn = $('pan-n'); const abrir = m === 'p' ? pp : pn, cerrar = m === 'p' ? pn : pp;
    const eraConductor = !pn.hidden; abrir.hidden = !abrir.hidden; cerrar.hidden = true; const esConductor = !pn.hidden;
    if (eraConductor !== esConductor) { borrarFirma(); const lb = $('f-firma-lbl'); if (lb) lb.textContent = esConductor ? 'Firma del conductor * (no entregada: confirma que estuviste en el sitio)' : 'Firma de quien recibe *'; } document.querySelectorAll('[data-modo]').forEach(x => x.classList.toggle('sel', x.dataset.modo === m && !abrir.hidden)); if (!abrir.hidden) { abrir.scrollIntoView({ behavior: 'smooth', block: 'start' }); toast(m === 'n' ? 'Elige la causa, firma tú (conductor) y pulsa «Confirmar no entregada»' : 'Pon las cantidades entregadas, la causa y pulsa «Confirmar entrega parcial»'); } });
  const fr = $('f-rec'); if (fr) fr.oninput = () => { S.form.rec = fr.value; };
  fotoEventos();
  document.querySelectorAll('[data-srv]').forEach(b => b.onclick = () => cerrarServicio(S.paradas.find(s => s.id === b.dataset.s), b.dataset.srv === 'ok'));
  const fsr = $('f-srec'); if (fsr) fsr.oninput = () => { S.form.srec = fsr.value; };
  document.querySelectorAll('[data-fin]').forEach(b => b.onclick = () => terminarParada(S.paradas.find(s => s.id === b.dataset.fin)));
  const bl = $('b-llegada'); if (bl) bl.onclick = llegada;
  B.classList.remove('hidden'); B.innerHTML = `${PROD ? '' : `<button class="big sec" id="b-off">${S.simOffline ? 'Recuperar señal' : 'Simular sin señal'}</button>`}<button class="big warn" id="b-dem">Demora</button><button class="big info" id="b-comb">Combustible</button><button class="big crit" id="b-inc">Incidente</button>`;
  if ($('b-off')) $('b-off').onclick = () => { S.simOffline = !S.simOffline; toast(S.simOffline ? 'Sin señal: los eventos se guardan en el teléfono' : 'Señal recuperada: sincronizando…'); render(); if (!S.simOffline) Q.flush(); };
  $('b-dem').onclick = demora; $('b-comb').onclick = combustible; $('b-inc').onclick = incidente;
}
/* 15-dic-2026 (Miguel): el conductor cambia el orden de entrega desde el teléfono, de forma muy simple:
   «↕ Cambiar orden de entrega» abre la lista de clientes pendientes; cada uno se mueve con ▲ ▼, con «Primero» o arrastrando ☰.
   Solo se mueven las visitas pendientes (las facturas del mismo cliente y dirección van juntas). Las atendidas, la que tiene
   check-in abierto y el almuerzo no se mueven. Guarda con la RPC conductor_reordenar (sube la versión del viaje; la torre ve el
   orden nuevo) y las horas estimadas quedan pegadas a la posición. Sin señal queda en la cola como cualquier otro cambio. */
const ordenMovibles = () => visitas().filter(g => g.paradas.every(x => x.estado === 'pendiente' && x.tipo !== 'almuerzo'));
function ordenAbrir() { S.reorden = ordenMovibles(); S.reordenIni = S.reorden.map(g => g.paradas[0].id).join(); render(); window.scrollTo(0, 0); }
function ordenTitulo(g) {
  const s = g.paradas[0]; const c = s.cliente_id ? cli(s.cliente_id) : {}; const p = s.pedido_id ? ped(s.pedido_id) : {};
  const t = s.tipo === 'entrega' ? (p.encomienda_empresa ? `Encomienda ${p.encomienda_empresa}` : c.nombre || 'Cliente') : s.tipo === 'servicio' ? `${subDe(s).t} · ${lugarDe(s)}` : s.tipo === 'compra' ? 'Compra en proveedor' : s.tipo;
  const dir = s.tipo === 'entrega' ? ((p.direccion_entrega || c.direccion || '').slice(0, 60)) : ((s.detalle || {}).direccion || s.notas || '').slice(0, 60);
  return { t, dir, n: g.paradas.length };
}
function renderOrden(M) {
  const L = S.reorden; const sucio = L.map(g => g.paradas[0].id).join() !== S.reordenIni;
  const fila = (g, i) => { const o = ordenTitulo(g); const bt = 'all:unset;cursor:pointer;display:flex;align-items:center;justify-content:center;width:44px;height:44px;border-radius:10px;border:1px solid var(--line);background:#fff;font-size:20px;font-weight:700';
    return `<li data-i="${i}" style="display:grid;grid-template-columns:34px 1fr auto;gap:8px;align-items:center;background:#fff;border:1px solid var(--line);border-radius:12px;padding:8px;margin-bottom:6px;list-style:none">
      <span data-asa style="touch-action:none;cursor:grab;display:flex;flex-direction:column;align-items:center;color:#64748B;font-size:22px;line-height:1;user-select:none">☰<b style="font-size:13px;color:var(--ink);margin-top:2px">${i + 1}</b></span>
      <div style="min-width:0"><b style="display:block;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${esc(o.t)}</b><span class="mini" style="display:block;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${esc(o.dir)}${o.n > 1 ? ` · ${o.n} facturas` : ''}</span>${i ? `<button type="button" data-prim="${i}" style="all:unset;cursor:pointer;font-size:12px;font-weight:700;color:var(--info);padding:4px 0">⤒ Ir primero</button>` : `<span class="mini" style="color:var(--brand-dark);font-weight:700">Siguiente</span>`}</div>
      <div style="display:flex;gap:6px"><button type="button" data-sube="${i}" aria-label="Subir" style="${bt}" ${i ? '' : 'disabled'}>▲</button><button type="button" data-baja="${i}" aria-label="Bajar" style="${bt}" ${i < L.length - 1 ? '' : 'disabled'}>▼</button></div></li>`; };
  M.innerHTML = `<div class="card"><h1 style="margin:0 0 4px">Cambiar orden de entrega</h1><p class="mini" style="margin:0">Pon arriba el cliente al que vas primero. Usa ▲ ▼, «Ir primero» o arrastra ☰. Los clientes ya atendidos no se mueven.</p></div>
    <ol id="ord-l" style="padding:0;margin:0">${L.map(fila).join('')}</ol><div style="height:120px"></div>`;
  const B = $('bottom'); B.classList.remove('hidden');
  B.innerHTML = `<button class="big sec" id="ord-no">Cancelar</button><button class="big" id="ord-ok" ${sucio ? '' : 'disabled'}>Guardar orden</button>`;
  $('ord-no').onclick = () => { S.reorden = null; render(); };
  $('ord-ok').onclick = ordenGuardar;
  const mover = (de, a) => { if (a < 0 || a >= L.length || a === de) return; const [g] = L.splice(de, 1); L.splice(a, 0, g); render(); const li = document.querySelector(`#ord-l li[data-i="${a}"]`); if (li) { li.style.background = '#ECFDF5'; li.scrollIntoView({ block: 'nearest' }); } };
  M.querySelectorAll('[data-sube]').forEach(b => b.onclick = () => mover(+b.dataset.sube, +b.dataset.sube - 1));
  M.querySelectorAll('[data-baja]').forEach(b => b.onclick = () => mover(+b.dataset.baja, +b.dataset.baja + 1));
  M.querySelectorAll('[data-prim]').forEach(b => b.onclick = () => mover(+b.dataset.prim, 0));
  // arrastrar con el dedo desde ☰ (pointer events; funciona con dedo y con ratón)
  const ol = $('ord-l');
  M.querySelectorAll('[data-asa]').forEach(h => h.addEventListener('pointerdown', e => {
    const li = h.closest('li'); e.preventDefault(); h.setPointerCapture(e.pointerId); li.style.boxShadow = '0 10px 24px -8px rgba(15,23,42,.35)'; li.style.borderColor = 'var(--brand)'; li.style.position = 'relative'; li.style.zIndex = 2;
    const mv = ev => { const y = ev.clientY; const hermanos = [...ol.children].filter(x => x !== li);
      const sig = hermanos.find(x => { const r = x.getBoundingClientRect(); return y < r.top + r.height / 2; });
      if (sig) { if (li.nextSibling !== sig) ol.insertBefore(li, sig); } else if (ol.lastChild !== li) ol.appendChild(li);
      if (y < 70) window.scrollBy(0, -12); else if (y > window.innerHeight - 140) window.scrollBy(0, 12); };
    const fin = () => { h.removeEventListener('pointermove', mv); h.removeEventListener('pointerup', fin); h.removeEventListener('pointercancel', fin);
      const nuevo = [...ol.children].map(x => L[+x.dataset.i]); L.splice(0, L.length, ...nuevo); render(); };
    h.addEventListener('pointermove', mv); h.addEventListener('pointerup', fin); h.addEventListener('pointercancel', fin);
  }));
}
async function ordenGuardar() {
  const L = S.reorden; if (!L) return; const b = $('ord-ok'); if (b) { b.disabled = true; b.textContent = 'Guardando…'; }
  const orden = L.flatMap(g => g.paradas.map(x => x.id));
  const mov = S.paradas.filter(x => x.estado === 'pendiente' && x.tipo !== 'almuerzo').sort((a, c) => a.secuencia - c.secuencia);
  const pos = mov.map(x => x.secuencia), etas = mov.map(x => x.eta); const nuevo = [...orden.map(id => mov.find(x => x.id === id)).filter(Boolean), ...mov.filter(x => !orden.includes(x.id))];
  try {
    if (DB.getMode() === 'supabase') { const res = await paso({ fn: 'rpc', name: 'conductor_reordenar', args: { rid: S.ruta.id, orden } }); void res; }
    else for (const [i, x] of nuevo.entries()) await paso({ fn: 'update', table: 'paradas', match: { id: x.id }, patch: { secuencia: pos[i], eta: etas[i] } });
  } catch (e) { if (b) { b.disabled = false; b.textContent = 'Guardar orden'; } if (!(e && e.rechazo)) toast('No se pudo guardar el orden: ' + (e.message || e)); return; }
  nuevo.forEach((x, i) => { x.secuencia = pos[i]; x.eta = etas[i]; }); S.paradas.sort((a, c) => a.secuencia - c.secuencia);
  S.ruta.version = (+S.ruta.version || 1) + 1;   // la misma subida que hace la base: así el sondeo de 15 s no lo toma como cambio de la oficina
  S.reorden = null; S.sel = null; S.form = {};
  try { await evento('orden_conductor', `El conductor cambió el orden de entrega: ${L.map((g, i) => `${i + 1}. ${ordenTitulo(g).t}`).join(' · ').slice(0, 900)}`, { detalle: { orden } }); } catch (e) { }
  if (DB.getMode() === 'supabase' && Q.online()) { try { await load(); } catch (e) { } }
  render(); window.scrollTo(0, 0); toast('Orden guardado');
}
// DATA-001: todas las acciones del conductor se detienen ante un rechazo de la base y vuelven al estado real del servidor
for (const n of ['prepArea', 'prepLlamar', 'salida', 'checkin', 'cerrarParada', 'terminarParada', 'demora', 'incidente', 'combustible', 'llegada', 'cobroGuardar', 'incidenteGuardar', 'cerrarServicio']) window[n] = conRechazo(window[n]);
// Usuarios con acceso a la torre (admin, planificación, bodega…) pueden volver a ella sin cerrar sesión (la sesión es compartida).
const verTorre = () => !!(Auth.activo && Auth.perfil && (Auth.perfil.permisos || []).some(x => x.startsWith('ver.')));
const btnTorre = () => verTorre() ? `<a class="big info" href="index.html">‹ Volver a la Torre de Control</a>` : '';
// -------- inicio --------
(async function () {
  try { await Auth.init({ requiere: 'app.conductor', offline: true, textoSinAcceso: 'Esta aplicación es para conductores. Usa la Torre de Control desde el computador.' }); } catch (e) { return; }
  try { await DB.init({ offline: true }); } catch (e) { $('main').innerHTML = `<div class="card"><h2>Sin conexión con la base</h2><p class="mini">${esc(e.message || e)}</p><button class="big" data-accion="recargar">Reintentar</button></div>`; return; }
  if (Auth.activo) {
    if (!Auth.perfil.persona_id) { $('main').innerHTML = `<div class="card"><h2>Usuario sin conductor vinculado</h2><p class="mini">Tu usuario (${esc(Auth.perfil.email)}) no está vinculado a una persona del maestro. Pide a Administración que lo vincule en Usuarios y permisos.</p>${btnTorre()}<button class="big sec" id="b-out">Cerrar sesión</button></div>`; $('b-out').onclick = () => Auth.logout(); return; }
    S.conductor = { id: Auth.perfil.persona_id, nombre: Auth.perfil.persona_nombre }; S.personas = [S.conductor];
  } else {
    S.personas = (await DB.all('personas', { rol: 'conductor' })).filter(p => p.activo !== false);
    try { S.conductor = JSON.parse(localStorage.getItem('dgp_conductor') || 'null'); } catch (e) { }
    if (S.conductor && !S.personas.some(p => p.id === S.conductor.id)) S.conductor = S.personas.find(p => p.nombre === S.conductor.nombre) || null;
  }
  if (S.conductor) { try { await load(); } catch (e) { $('main').innerHTML = `<div class="card"><h2>No se pudieron cargar tus rutas</h2><p class="mini">${esc(e.message || e)}</p><button class="big" data-accion="recargar">Reintentar</button></div>`; return; } } S.screen = S.ruta && S.ruta.estado === 'en_ruta' ? 'ruta' : 'home'; render();
  if (S.ruta && S.ruta.estado === 'en_ruta') startPing();
  Q.compactar(); header();
  window.addEventListener('online', async () => { header(); if (Auth.offline && !(await Auth.revalidar({ requiere: 'app.conductor' }))) return; if (DB.offline && !Auth.offline) { DB.offline = false; await Q.flush(); try { await load(); render(); } catch (e) { } return; } Q.flush(); }); window.addEventListener('offline', header);
  setInterval(async () => { if (!S.conductor || document.hidden || !Q.online()) return;
    if (DB.offline) { if (Auth.offline && !(await Auth.revalidar({ requiere: 'app.conductor' }))) return; if (Auth.offline) return; DB.offline = false; }   // volvió la señal sin evento "online"
    await Q.flush(); if (S.screen === 'home' || !S.ruta || S.ruta.estado === 'liberada') { const sig = JSON.stringify([S.todas.map(r => r.estado), S.incidencias.length]); await load(); if (JSON.stringify([S.todas.map(r => r.estado), S.incidencias.length]) !== sig) render(); }
    // 10-dic-2026: viaje en ruta reordenado desde «Configuración de rutas» (sube la versión): se recarga el orden si no hay un check-in abierto
    // 11-dic-2026: también cuando la oficina cierra un cliente (cierre desde administración): si la llegada abierta quedó cerrada, se recarga
    else if (S.ruta.estado === 'en_ruta') { try { const [x] = await DB.all('rutas', { id: S.ruta.id }); if (x && +x.version !== +S.ruta.version) {
      const abiertas = S.paradas.filter(y => y.estado === 'en_sitio');
      if (!abiertas.length) { await load(); render(); toast('Tus paradas cambiaron desde la oficina'); }
      else { const hoyBD = await DB.all('paradas', { id: abiertas.map(y => y.id) }); if (hoyBD.some(y => !['pendiente', 'en_sitio'].includes(y.estado))) { S.form = {}; S.sel = null; await load(); render(); toast('La oficina cerró la parada en la que estabas'); } }
    } } catch (e) { } } }, 15000);
  if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => { });
})();
