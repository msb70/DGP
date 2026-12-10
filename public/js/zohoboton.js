/* zohoboton.js v1.2 · 10-dic-2026 (Miguel): horario nuevo (fase 3 de planificación continua): paquetes cada 15 min de 6:00 a
   19:45 (sincronización ligera, sync_log «zoho_delta») y completa a las 6:00 y 13:00. La última actualización y el semáforo
   cuentan también la ligera.
   v1.1 · 10-dic-2026 (Miguel): franja propia a todo lo ancho bajo el encabezado de Pedidos (ya no comparte fila con
   «Validar elegibilidad»), botón azul destacado y última actualización en grande con semáforo de frescura
   (verde: está al día con la última hora programada; ámbar: se saltó una; rojo: más atrasada).
   v1.0 · 9-dic-2026 (Miguel): botón «Actualizar de Zoho» en Pedidos.
   - Lanza en el SERVIDOR la sincronización completa (clientes → artículos → pedidos → compras → coordenadas) con la RPC
     zoho_actualizar_ahora (pg_net → Edge Function zoho, por tramos). El navegador no hace el trabajo pesado: solo lee el avance
     en sync_log y, al terminar, recarga los datos.
   - Mientras corre (lanzada aquí o por la programación de cada hora, 6:00–19:00 Panamá) el botón gira y dice en qué paso va.
   - Debajo muestra la última actualización completa de pedidos y la próxima automática.
   Lectura ligera: una consulta de 1–12 filas a sync_log cada 60 s (cada 4 s solo mientras corre), y solo con la pestaña visible. */
const ZB = { corriendo: false, desde: null, t: null, ult: null, ultDelta: null, termino: null };
const ZB_PASOS = { clientes: 'Clientes', articulos: 'Artículos', direcciones: 'Direcciones', pedidos: 'Paquetes y pedidos', compras: 'Órdenes de compra', coordenadas: 'Coordenadas' };
const zbPuede = () => typeof puede === 'function' && (puede('planificar') || puede('pedidos.validar') || puede('integraciones.gestionar'));
const zbSb = () => (DB.getMode && DB.getMode() === 'supabase' && DB.client) ? DB.client() : null;
const zbHora = d => new Date(d).toLocaleTimeString('es-PA', { timeZone: 'America/Panama', hour: '2-digit', minute: '2-digit', hour12: true });
const zbHace = d => { const m = Math.round((Date.now() - new Date(d).getTime()) / 60000); return m < 1 ? 'hace un momento' : m < 60 ? `hace ${m} min` : m < 1440 ? `hace ${Math.floor(m / 60)} h${m % 60 ? ` ${m % 60} min` : ``}` : `hace ${Math.floor(m / 1440)} d`; };
/* Próxima automática: cada 15 min de 6:00 a 19:45 hora de Panamá (UTC-5, sin horario de verano). */
const zbHHMM = (h, m) => `${h > 12 ? h - 12 : h}:${String(m).padStart(2, '0')} ${h >= 12 ? 'p. m.' : 'a. m.'}`;
function zbProxima() {
  const pa = new Date(Date.now() - 5 * 3600_000); let h = pa.getUTCHours(), m = (Math.floor(pa.getUTCMinutes() / 15) + 1) * 15;
  if (m === 60) { h++; m = 0; }
  if (h < 6) return zbHHMM(6, 0); if (h > 19) return 'mañana 6:00 a. m.';
  return zbHHMM(h, m);
}
/* Frescura: la compara con la última vuelta programada (cada 15 min, 6:00–19:45 Panamá) que ya debió terminar (10 min de margen). */
function zbFrescura(d) {
  if (!d) return 'crit';
  const PA = 5 * 3600_000, ahora = new Date(Date.now() - PA - 10 * 60_000);   // «hora de pared» de Panamá menos el margen
  const slot = new Date(Date.UTC(ahora.getUTCFullYear(), ahora.getUTCMonth(), ahora.getUTCDate(), ahora.getUTCHours(), Math.floor(ahora.getUTCMinutes() / 15) * 15));
  if (ahora.getUTCHours() < 6) { slot.setUTCDate(slot.getUTCDate() - 1); slot.setUTCHours(19, 45); } else if (ahora.getUTCHours() > 19) slot.setUTCHours(19, 45);
  const esperado = slot.getTime() + PA, t = new Date(d).getTime();   // de vuelta a UTC real
  return t >= esperado ? 'ok' : t >= esperado - 30 * 60_000 ? 'warn' : 'crit';
}
/* Última actualización vista por el usuario: la más reciente entre la completa y la ligera. */
const zbUlt = () => [ZB.ult, ZB.ultDelta].filter(Boolean).sort((a, b) => new Date(b) - new Date(a))[0] || null;
function zbPintar(txtPaso) {
  const b = document.getElementById('b-zoho'), box = document.getElementById('zb-box'); if (!b || !box) return;
  const $q = s => box.querySelector(s);
  box.hidden = !zbPuede(); box.classList.toggle('run', ZB.corriendo);
  b.classList.toggle('zrun', ZB.corriendo); b.disabled = ZB.corriendo || !zbSb();
  b.querySelector('span').textContent = ZB.corriendo ? 'Actualizando…' : 'Actualizar de Zoho';
  const f = ZB.corriendo ? 'run' : !zbSb() ? 'off' : zbFrescura(zbUlt());
  box.dataset.f = f;
  if (ZB.corriendo) {
    $q('.zb-tit').textContent = 'Actualizando desde Zoho';
    $q('.zb-val').innerHTML = `<span class="zb-paso">${esc(txtPaso || 'Conectando con Zoho…')}</span>`;
    $q('.zb-sub').textContent = 'Lo hace el servidor: puedes seguir trabajando. Tarda unos 5 minutos.';
  } else if (!zbSb()) {
    $q('.zb-tit').textContent = 'Sincronización con Zoho';
    $q('.zb-val').textContent = 'No disponible en modo demo';
    $q('.zb-sub').textContent = 'Requiere conexión a la base de datos.';
  } else {
    $q('.zb-tit').textContent = 'Última actualización de Zoho';
    const u = zbUlt();
    $q('.zb-val').innerHTML = u ? `${esc(zbHora(u))} <span class="zb-hace">${esc(zbHace(u))}</span>` : 'Sin registros';
    $q('.zb-sub').innerHTML = `Próxima automática: <b>${esc(zbProxima())}</b> · paquetes cada 15 min de 6:00 a. m. a 7:45 p. m. · completa a las 6:00 a. m. y 1:00 p. m.${f === 'crit' && u ? ' · <b class="zb-alerta">atrasada: revisa Integraciones o actualiza ahora</b>' : ''}`;
  }
}
/* Estado actual: última actualización completa de pedidos y si hay una sincronización en marcha (algún tramo en los últimos 3 min). */
async function zbLeer() {
  const sb = zbSb(); if (!sb) { zbPintar(); return; }
  const { data } = await sb.from('sync_log').select('entidad,estado,inicio,fin,detalle').in('sistema', ['zoho_books', 'zoho_inventory']).order('inicio', { ascending: false }).limit(12);
  const L = data || [];
  { const { data: dl } = await sb.from('sync_log').select('fin').eq('sistema', 'zoho_delta').neq('estado', 'error').not('fin', 'is', null).order('fin', { ascending: false }).limit(1); ZB.ultDelta = dl && dl[0] ? dl[0].fin : ZB.ultDelta; }   // 10-dic: ligera
  const ped = L.find(x => x.entidad === 'pedidos' && x.fin && x.estado !== 'error');
  if (ped) ZB.ult = ped.fin;
  else { const { data: d2 } = await sb.from('sync_log').select('fin').eq('entidad', 'pedidos').neq('estado', 'error').not('fin', 'is', null).order('fin', { ascending: false }).limit(1); if (d2 && d2[0]) ZB.ult = d2[0].fin; }
  const ultimo = L[0]; const vivo = ultimo && (Date.now() - new Date(ultimo.inicio).getTime() < 3 * 60_000);
  // terminó: el último paso de la cadena (coordenadas) cerró después del inicio, o ya no hay tramos recientes
  const coordOk = L.find(x => x.entidad === 'coordenadas' && x.fin && (!ZB.desde || new Date(x.inicio) >= new Date(ZB.desde)));
  if (ZB.corriendo && (coordOk || (!vivo && ZB.desde && Date.now() - new Date(ZB.desde).getTime() > 90_000))) return zbFin(L);
  if (!ZB.corriendo && vivo && !(ultimo.entidad === 'coordenadas' && ultimo.fin)) { ZB.corriendo = true; ZB.desde = ultimo.inicio; ZB.auto = true; }
  if (ZB.corriendo) {
    const enCurso = L.find(x => !x.fin) || ultimo;
    const tot = enCurso && String((enCurso.detalle || []).join(' ')).match(/pendientes de entregar: (\d+) · tramo \d+–(\d+)/);
    zbPintar(`${ZB_PASOS[enCurso?.entidad] || 'Sincronizando'}${tot ? ` · ${tot[2]} de ${tot[1]}` : ''}…`);
  } else zbPintar();
  zbProgramar();
}
async function zbFin(L) {
  const desde = ZB.desde ? new Date(ZB.desde) : null; const auto = ZB.auto;
  const run = (L || []).filter(x => !desde || new Date(x.inicio) >= desde);
  const p = run.filter(x => x.entidad === 'pedidos'); const sum = k => p.reduce((s, x) => s + (+x[k] || 0), 0);
  ZB.corriendo = false; ZB.desde = null; ZB.auto = false;
  const ped = run.find(x => x.entidad === 'pedidos' && x.fin); if (ped) ZB.ult = ped.fin;
  zbPintar();
  if (!auto) {   // lanzada desde el botón: traer los datos nuevos a la pantalla
    try { await loadAll(); render(); } catch (e) { console.warn(e); }
    toast(`Zoho actualizado · ${sum('creados')} paquetes nuevos · ${sum('actualizados')} actualizados${sum('errores') ? ` · ${sum('errores')} con error (ver Integraciones)` : ''}`);
  }
  zbProgramar();
}
function zbProgramar() {
  clearTimeout(ZB.t);
  ZB.t = setTimeout(() => { if (document.visibilityState === 'visible') zbLeer().catch(e => console.warn('zoho botón', e)); else zbProgramar(); }, ZB.corriendo ? 4000 : 60000);
}
async function zbClick() {
  if (!zbPuede()) return toast('Tu rol no tiene permiso para actualizar desde Zoho');
  const sb = zbSb(); if (!sb) return toast('Requiere conexión a la base');
  ZB.corriendo = true; ZB.auto = false; zbPintar('Conectando con Zoho…');
  try {
    const r = await DB.rpc('zoho_actualizar_ahora');
    ZB.desde = (r && r.desde) || new Date().toISOString();
    if (r && r.estado === 'en_curso') toast('Ya se está actualizando desde Zoho: sigue el avance en el botón');
  } catch (e) { ZB.corriendo = false; zbPintar(); return toast('No se pudo lanzar la actualización: ' + (e.message || e)); }
  zbProgramar(); setTimeout(() => zbLeer().catch(() => {}), 2500);
}
function zbMontar() {
  const v = document.getElementById('b-validar'); if (!v || document.getElementById('b-zoho')) return;
  const hd = v.closest('.hd'); if (!hd) return;
  const w = document.createElement('div'); w.className = 'zb-box'; w.id = 'zb-box'; w.setAttribute('role', 'status'); w.setAttribute('aria-live', 'polite');
  w.innerHTML = `<div class="zb-dot" aria-hidden="true"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2"><path d="M4 7c0-1.7 3.6-3 8-3s8 1.3 8 3-3.6 3-8 3-8-1.3-8-3z"/><path d="M4 7v10c0 1.7 3.6 3 8 3s8-1.3 8-3V7"/><path d="M4 12c0 1.7 3.6 3 8 3s8-1.3 8-3"/></svg></div>`
    + `<div class="zb-txt"><div class="zb-tit"></div><div class="zb-val"></div><div class="zb-sub"></div></div>`
    + `<button class="btn" id="b-zoho" title="Trae de Zoho clientes, artículos, paquetes y órdenes de compra (lo hace el servidor; puede tardar unos minutos)"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" class="zb-ico"><path d="M21 12a9 9 0 1 1-2.64-6.36"/><path d="M21 3v6h-6"/></svg><span>Actualizar de Zoho</span></button>`
    + `<div class="zb-bar" aria-hidden="true"></div>`;
  hd.insertAdjacentElement('afterend', w);
  document.getElementById('b-zoho').onclick = zbClick;
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') zbLeer().catch(() => {}); });
  setInterval(() => { if (!ZB.corriendo && document.visibilityState === 'visible') zbPintar(); }, 30000);   // «hace X min» al día sin consultar la base
  zbPintar(); zbLeer().catch(e => console.warn('zoho botón', e));
}
if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', () => setTimeout(zbMontar, 1500)); else setTimeout(zbMontar, 1500);
