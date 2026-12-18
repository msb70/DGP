/* DGP · Salida verificada (infografía "¡Cada pedido sale verificado!") + picking masivo por ruta + gestión documental + avisos.
   Pasos: 1 imprime por color de ruta · 2 paquete sobre la mercancía · 3 conductor organiza y lleva al área de cargue ·
   4 llama al verificador · 5 dicta y verifica cada artículo · 6 firman conductor y verificador · 7 verificador registra el envío en Books ·
   8 encargado de bodega entrega a Gestión Documental. */
const PQ_ORD = ['pendiente', 'impreso', 'en_area', 'verificado', 'firmado', 'registrado', 'en_bodega', 'entregado_gd'];
const zohoActivo = () => !!((S.integraciones || []).find(i => (i.sistema === 'zoho_books' || i.sistema === 'zoho_inventory') && i.activo));
const PQ_N = { pendiente: ['Por imprimir', 'p-mut'], impreso: ['Impreso', 'p-info'], en_area: ['En área de color', 'p-info'], verificado: ['Verificado', 'p-vio'], firmado: ['Firmado', 'p-vio'], registrado: ['Registrado en Books', 'p-ok'], en_bodega: ['Con encargado de bodega', 'p-ok'], entregado_gd: ['Entregado a Gestión Documental', 'p-ok'] };
const pqPill = e => { const x = PQ_N[e] || [e, 'p-mut']; return `<span class="pill ${x[1]}">${x[0]}</span>`; };
const pqMin = (rid, e) => { const q = S.paquetes.filter(x => x.ruta_id === rid); return q.length > 0 && q.every(x => PQ_ORD.indexOf(x.estado) >= PQ_ORD.indexOf(e)); };
const claro = hex => { const h = (hex || '#000').replace('#', ''); const n = parseInt(h.length === 3 ? h.split('').map(c => c + c).join('') : h, 16); return ((n >> 16) * 299 + ((n >> 8) & 255) * 587 + (n & 255) * 114) / 1000 > 160; };
const hora = t => t ? new Date(t).toLocaleTimeString('es-PA', { hour: '2-digit', minute: '2-digit' }) : '';
const rutaColor = r => r.color || (veh(r.vehiculo_id) || {}).color || '#64748B';
const rutaColorN = r => r.color_nombre || (veh(r.vehiculo_id) || {}).color_nombre || '';
const pedPq = q => S.pedidos.find(p => p.id === q.pedido_id) || {};
const seqDe = q => (S.paradas.find(s => s.pedido_id === q.pedido_id) || {}).secuencia || 0;

// ===================== IMPRESIÓN =====================
function imprimir(html) {
  const pa = $('print-area'); pa.innerHTML = html; document.body.classList.add('printing');
  const fin = () => { document.body.classList.remove('printing'); window.removeEventListener('afterprint', fin); };
  window.addEventListener('afterprint', fin); setTimeout(() => window.print(), 80);
}
function qrData(text) { try { const d = document.createElement('div'); new QRCode(d, { text, width: 96, height: 96, correctLevel: QRCode.CorrectLevel.M }); const c = d.querySelector('canvas'); return c ? c.toDataURL() : ''; } catch (e) { return ''; } }
function descargarCSV(nombre, filas) { const t = '﻿' + Papa.unparse(filas); const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([t], { type: 'text/csv;charset=utf-8' })); a.download = nombre; a.click(); }

// ===================== PICKING MASIVO =====================
function rutasPk() { const todas = $('pk-filtro') && $('pk-filtro').value === 'todas'; const F = fechaFiltro('pk-fecha'); return S.rutas.filter(r => enFecha(r, F) && (todas || r.estado !== 'simulada')).filter(r => !['cerrada', 'conciliada'].includes(r.estado)).sort((a, b) => a.codigo.localeCompare(b.codigo)); }
function matrizPicking(rutas) {
  const m = {}; const tot = {}; const fac = {};
  rutas.forEach(r => { tot[r.id] = 0; const ps = S.pedidos.filter(p => p.ruta_id === r.id); fac[r.id] = ps.length; ps.forEach(p => S.lineas.filter(l => l.pedido_id === p.id).forEach(l => { m[l.sku] = m[l.sku] || {}; m[l.sku][r.id] = (m[l.sku][r.id] || 0) + +l.cantidad_cajas; tot[r.id] += +l.cantidad_cajas; })); });
  const filas = Object.keys(m).map(sku => { const a = S.articulos.find(x => x.sku === sku) || {}; const t = rutas.reduce((s, r) => s + (m[sku][r.id] || 0), 0); return { sku, a, por: m[sku], total: t }; }).sort((x, y) => (x.a.ubicacion || 'ZZ').localeCompare(y.a.ubicacion || 'ZZ') || x.sku.localeCompare(y.sku));
  return { filas, tot, fac, gran: Object.values(tot).reduce((s, x) => s + x, 0) };
}
function renderPicking() {
  const rutas = rutasPk(); const M = matrizPicking(rutas);
  if (!rutas.length) { $('pk-tiles').innerHTML = '<div class="empty" style="grid-column:1/-1">Publica las rutas en Planificación (o elige "Incluir propuesta sin publicar") para ver el picking masivo.</div>'; $('pk-tabla').innerHTML = ''; $('pk-rutas').innerHTML = ''; $('pk-note').textContent = ''; return; }
  const nPq = S.paquetes.filter(q => rutas.some(r => r.id === q.ruta_id));
  $('pk-tiles').innerHTML = [['Rutas', rutas.length, rutas.map(r => r.codigo).join(' · ')], ['Total cajas a sacar', M.gran.toLocaleString('es-PA'), `${M.filas.length} artículos distintos`], ['Facturas / paquetes', Object.values(M.fac).reduce((s, x) => s + x, 0), `${nPq.filter(q => q.impreso_at).length} paquetes impresos`], ['En área de color', `${nPq.filter(q => PQ_ORD.indexOf(q.estado) >= 2).length} / ${nPq.length}`, 'paquete sobre su mercancía']].map(k => `<div class="tile"><div class="l">${k[0]}</div><div class="v" style="font-size:24px">${k[1]}</div><div class="s">${esc(k[2])}</div></div>`).join('');
  $('pk-note').textContent = `${M.gran} cajas · ordenado por ubicación para recorrer la bodega una sola vez`;
  $('pk-tabla').className = 'pk';
  $('pk-tabla').innerHTML = `<thead><tr><th>Ubicación</th><th>SKU</th><th>Artículo</th>${rutas.map(r => `<th class="rc" style="background:${rutaColor(r)};${claro(rutaColor(r)) ? 'color:#0F172A' : ''}">${r.codigo}<br><small>${esc(rutaColorN(r))}</small></th>`).join('')}<th class="num">Total cajas</th></tr></thead>
  <tbody>${M.filas.map(f => `<tr><td class="code">${esc(f.a.ubicacion || '—')}</td><td class="code">${f.sku}</td><td>${esc(f.a.nombre || '')}</td>${rutas.map(r => `<td class="c ${f.por[r.id] ? '' : 'z'}">${f.por[r.id] || '·'}</td>`).join('')}<td class="num"><b>${f.total}</b></td></tr>`).join('')}</tbody>
  <tfoot><tr><td colspan="4">Total cajas por ruta</td>${rutas.map(r => `<td class="c">${M.tot[r.id]}</td>`).join('')}<td class="num">${M.gran}</td></tr><tr><td colspan="4" class="mini">Facturas (paquetes)</td>${rutas.map(r => `<td class="c mini">${M.fac[r.id]}</td>`).join('')}<td class="num mini">${Object.values(M.fac).reduce((s, x) => s + x, 0)}</td></tr></tfoot>`;
  $('pk-rutas').innerHTML = rutas.map(r => { const v = veh(r.vehiculo_id) || {}; const q = S.paquetes.filter(x => x.ruta_id === r.id); const col = rutaColor(r); const items = M.filas.filter(f => f.por[r.id]);
    return `<div class="card flat" style="padding:0;overflow:hidden"><div class="banda ${claro(col) ? 'claro' : ''}" style="background:${col};border-radius:0;margin:0"><div><b>${esc(rutaColorN(r)).toUpperCase() || r.codigo}</b><div class="mini" style="color:inherit;opacity:.9">${r.codigo} · ${v.placa} · ${esc(r.conductor || '')}</div></div><div style="text-align:right"><b>${M.tot[r.id]} cajas</b><div class="mini" style="color:inherit;opacity:.9">${M.fac[r.id]} facturas · ${f1(r.peso_kg)} kg</div></div></div>
    <div style="padding:10px 14px"><div class="tw"><table><thead><tr><th>Ubic.</th><th>Artículo</th><th class="num">Cajas</th></tr></thead><tbody>${items.map(f => `<tr><td class="code">${esc(f.a.ubicacion || '')}</td><td>${esc(f.a.nombre || f.sku)}</td><td class="num"><b>${f.por[r.id]}</b></td></tr>`).join('')}</tbody></table></div>
    <div class="row" style="margin-top:10px;justify-content:space-between"><span class="mini">Paquetes: ${q.filter(x => x.impreso_at).length}/${q.length} impresos · ${q.filter(x => PQ_ORD.indexOf(x.estado) >= 2).length}/${q.length} en área</span><div class="row" style="gap:6px">${r.estado === 'simulada' ? '<span class="pill p-mut">Propuesta: publicar para imprimir paquetes</span>' : `<button class="btn sec xs" data-pkq="${r.id}">Imprimir paquetes</button><button class="btn xs" data-area="${r.id}" ${q.length && q.every(x => x.impreso_at) && !pqMin(r.id, 'en_area') ? '' : 'disabled'}>Mercancía y paquetes en área ${esc(rutaColorN(r))}</button>`}</div></div></div></div>`; }).join('');
  document.querySelectorAll('[data-pkq]').forEach(b => b.onclick = () => imprimirPaquetes([b.dataset.pkq]));
  document.querySelectorAll('[data-area]').forEach(b => b.onclick = () => marcarArea(b.dataset.area));
}
function htmlPickingMasivo() {
  const rutas = rutasPk(); const M = matrizPicking(rutas); const f = fechaLarga(fechaFiltro('pk-fecha') || hoy());
  return `<div class="pp"><h2 style="margin:0">DGP · Lista de picking masivo por ruta</h2><div>${esc(S.bodega ? S.bodega.nombre : '')} · ${f} · ${M.gran} cajas · ${rutas.length} rutas</div>
  <table><thead><tr><th>Ubic.</th><th>SKU</th><th>Artículo</th>${rutas.map(r => `<th class="rc" style="background:${rutaColor(r)};${claro(rutaColor(r)) ? 'color:#000' : ''}">${r.codigo}<br>${esc(rutaColorN(r))}</th>`).join('')}<th class="n">Total</th><th>✓</th></tr></thead>
  <tbody>${M.filas.map(x => `<tr><td>${esc(x.a.ubicacion || '')}</td><td>${x.sku}</td><td>${esc(x.a.nombre || '')}</td>${rutas.map(r => `<td class="c">${x.por[r.id] || ''}</td>`).join('')}<td class="n"><b>${x.total}</b></td><td><span class="chk"></span></td></tr>`).join('')}</tbody>
  <tfoot><tr><td colspan="3">TOTAL CAJAS POR RUTA</td>${rutas.map(r => `<td class="c">${M.tot[r.id]}</td>`).join('')}<td class="n">${M.gran}</td><td></td></tr><tr><td colspan="3">Facturas</td>${rutas.map(r => `<td class="c">${M.fac[r.id]}</td>`).join('')}<td class="n">${Object.values(M.fac).reduce((s, x) => s + x, 0)}</td><td></td></tr></tfoot></table>
  <div class="firmas"><div>Preparó</div><div>Revisó (encargado de bodega)</div><div>Hora fin de picking</div></div></div>`;
}
function htmlSeparacion() {
  const rutas = rutasPk(); const M = matrizPicking(rutas);
  return rutas.map(r => { const v = veh(r.vehiculo_id) || {}; const col = rutaColor(r); return `<div class="pp"><div class="band" style="background:${col};${claro(col) ? 'color:#000' : ''}"><div><div class="big">${esc(rutaColorN(r)).toUpperCase()}</div>Área de separación · ${r.codigo}</div><div style="text-align:right"><div class="big">${M.tot[r.id]} cajas</div>${v.placa} · ${esc(r.conductor || '')} · ${M.fac[r.id]} facturas</div></div>
  <table><thead><tr><th>Ubic.</th><th>SKU</th><th>Artículo</th><th class="n">Cajas</th><th>Separado</th></tr></thead><tbody>${M.filas.filter(f => f.por[r.id]).map(f => `<tr><td>${esc(f.a.ubicacion || '')}</td><td>${f.sku}</td><td>${esc(f.a.nombre || '')}</td><td class="n"><b>${f.por[r.id]}</b></td><td><span class="chk"></span></td></tr>`).join('')}</tbody><tfoot><tr><td colspan="3">Total ${r.codigo}</td><td class="n">${M.tot[r.id]}</td><td></td></tr></tfoot></table>
  <div class="firmas"><div>Separó</div><div>Revisó</div><div>Hora</div></div></div>`; }).join('');
}
/* SEG-06: una firma solo se pinta si es una imagen PNG/JPEG en data URL; cualquier otro texto se descarta (nunca se interpola en src). */
const FIRMA_OK = /^data:image\/(png|jpeg);base64,[A-Za-z0-9+/=]+$/;
const imgFirma = f => typeof f === 'string' && FIRMA_OK.test(f) ? `<img src="${esc(urlFoto(f))}" alt="firma">` : '';
function htmlPaquete(q) {
  const r = S.rutas.find(x => x.id === q.ruta_id) || {}; const v = veh(r.vehiculo_id) || {}; const p = pedPq(q); const c = cli(p.cliente_id) || {}; const col = q.color || rutaColor(r); const s = S.paradas.find(x => x.pedido_id === p.id) || {}; const nEnt = S.paradas.filter(x => x.ruta_id === r.id && x.tipo === 'entrega').length;
  const ls = S.lineas.filter(l => l.pedido_id === p.id).map(l => ({ l, a: S.articulos.find(a => a.sku === l.sku) || {} })).sort((x, y) => (x.a.ubicacion || '').localeCompare(y.a.ubicacion || ''));
  const qr = qrData(`${q.numero}|${p.numero_factura || p.numero_so}|${r.codigo}`);
  return `<div class="pp"><div class="band" style="background:${col};${claro(col) ? 'color:#000' : ''}"><div><div class="big">PAQUETE</div>${esc(q.numero)}${q.nota && q.nota.startsWith('Reasignado') ? ' · REIMPRESIÓN' : ''}</div><div style="text-align:right"><div class="big">${esc(q.color_nombre || rutaColorN(r)).toUpperCase()}</div>Ruta ${r.codigo} · ${v.placa} · ${esc(r.conductor || '')}</div></div>
  <div style="display:flex;gap:14px;align-items:flex-start"><div class="meta" style="flex:1"><b>Cliente</b><span>${esc(c.nombre)}</span><b>Factura</b><span>${esc(p.numero_factura || 'SIN FACTURA')} · ${esc(p.numero_so)}</span><b>Dirección</b><span>${esc(p.direccion_entrega || c.direccion || '')}</span><b>Entrega</b><span>${s.secuencia || '—'} de ${nEnt} · ETA ${s.eta || '—'}${c.ventana_inicio ? ' · ventana ' + c.ventana_inicio + '–' + c.ventana_fin : ''}</span><b>Contacto</b><span>${esc(c.contacto || '')} ${esc(c.telefono || '')}</span><b>Ejecutivo</b><span>${esc(c.ejecutivo || '')}</span></div>${qr ? `<img src="${esc(urlFoto(qr))}" alt="" style="width:86px;height:86px">` : ''}</div>
  <table><thead><tr><th>Ubic.</th><th>SKU</th><th>Artículo</th><th class="n">Cajas factura</th><th class="n">Cajas mercancía</th><th>OK</th></tr></thead><tbody>${ls.map(({ l, a }) => `<tr><td>${esc(a.ubicacion || '')}</td><td>${l.sku}</td><td>${esc(a.nombre || '')}</td><td class="n"><b>${l.cantidad_cajas}</b></td><td></td><td><span class="chk"></span></td></tr>`).join('')}</tbody><tfoot><tr><td colspan="3">Total</td><td class="n">${ls.reduce((s, x) => s + +x.l.cantidad_cajas, 0)}</td><td></td><td></td></tr></tfoot></table>
  <p style="font-size:9.5pt;margin:8px 0 0">Factura, paquete y mercancía deben coincidir. El conductor dicta los artículos y cantidades de la factura; el verificador compara con este paquete y con la mercancía.</p>
  <div class="firmas"><div>Conductor: ${esc(r.conductor || '')}${imgFirma(q.firma_conductor)}</div><div>Verificador: ${esc(q.verificador || '')}${imgFirma(q.firma_verificador)}</div><div>Envío Zoho Books: ${esc(q.books_shipment_id || '________________')}</div></div></div>`;
}
async function imprimirPaquetes(rids) {
  const qs = S.paquetes.filter(q => rids.includes(q.ruta_id)).sort((a, b) => { const ra = S.rutas.find(r => r.id === a.ruta_id).codigo, rb = S.rutas.find(r => r.id === b.ruta_id).codigo; return ra.localeCompare(rb) || seqDe(b) - seqDe(a); });
  if (!qs.length) { toast('No hay paquetes: publica las rutas primero'); return; }
  imprimir(qs.map(htmlPaquete).join(''));
  const now = new Date().toISOString(); const pend = qs.filter(q => q.estado === 'pendiente');
  for (const q of pend) await DB.update('paquetes', { id: q.id }, { estado: 'impreso', impreso_at: now });
  await DB.audit('paquetes', 'impresion', `${qs.length} paquetes impresos por color de ruta (${[...new Set(qs.map(q => S.rutas.find(r => r.id === q.ruta_id).codigo))].join(', ')}) · orden inverso a la entrega`, ACTOR, false);
  await loadAll(); render();
}
async function marcarArea(rid) {
  const r = S.rutas.find(x => x.id === rid); const qs = S.paquetes.filter(q => q.ruta_id === rid);
  if (qs.some(q => !q.impreso_at)) { toast('Imprime primero todos los paquetes de la ruta'); return; }
  const now = new Date().toISOString(); for (const q of qs.filter(q => PQ_ORD.indexOf(q.estado) < 2)) await DB.update('paquetes', { id: q.id }, { estado: 'en_area', en_area_at: now });
  if (r.estado === 'publicada') await DB.update('rutas', { id: rid }, { estado: 'en_cargue' });
  await DB.audit('paquetes', 'en_area', `${r.codigo}: mercancía separada en el área ${rutaColorN(r)} con cada paquete sobre su pedido (${qs.length})`, ACTOR, false, rid);
  toast(`${r.codigo}: en área ${rutaColorN(r)}`); await loadAll(); render();
}

// ===================== VERIFICACIÓN =====================
async function areaCargue(rid) { const r = S.rutas.find(x => x.id === rid); await DB.update('rutas', { id: rid }, { area_cargue_at: new Date().toISOString() }); await DB.audit('rutas', 'area_cargue', `${r.codigo}: ${r.conductor} revisó la cantidad de facturas, identificó el color ${rutaColorN(r)} y llevó la mercancía al área de cargue`, r.conductor, false, rid); await loadAll(); render(); }
async function llamarVerificador(rid) {
  const r = S.rutas.find(x => x.id === rid); const ver = S.personas.filter(p => p.rol === 'verificador').map(p => p.nombre);
  await DB.update('rutas', { id: rid }, { verificador_llamado_at: new Date().toISOString() });
  for (const v of ver) await DB.notificar('telegram', v, 'verificador', `${r.codigo} lista para verificar`, `${r.conductor} espera en el área de cargue con ${S.paquetes.filter(q => q.ruta_id === rid).length} facturas de la ruta ${r.codigo} (${rutaColorN(r)}). Lleva los paquetes impresos.`, 'llamado al verificador (paso 4)', rid);
  await DB.alerta('verificacion', 'media', `${r.codigo}: el conductor llama al verificador`, `${r.conductor} en el área de cargue · ${rutaColorN(r)}`, 'ruta', ver.join(', '));
  await DB.audit('rutas', 'llamado_verificador', `${r.codigo}: ${r.conductor} llamó al verificador`, r.conductor, false, rid); toast('Verificador notificado'); await loadAll(); render();
}
function pasosRuta(r) {
  const q = S.paquetes.filter(x => x.ruta_id === r.id); const n = q.length; const c = f => q.filter(f).length;
  const P = [
    ['Imprime por color de ruta', c(x => x.impreso_at), n], ['Paquete sobre la mercancía', c(x => PQ_ORD.indexOf(x.estado) >= 2), n],
    ['Conductor en área de cargue', r.area_cargue_at ? 1 : 0, 1, hora(r.area_cargue_at)], ['Llama al verificador', r.verificador_llamado_at ? 1 : 0, 1, hora(r.verificador_llamado_at)],
    ['Dicta y verifica cada artículo', c(x => PQ_ORD.indexOf(x.estado) >= 3), n], ['Firman conductor y verificador', c(x => PQ_ORD.indexOf(x.estado) >= 4), n],
    ['Registra el envío en Books', c(x => PQ_ORD.indexOf(x.estado) >= 5), n], ['Entrega a Gestión Documental', c(x => x.estado === 'entregado_gd'), n]];
  let cur = false; return P.map((p, i) => { const ok = p[2] > 0 && p[1] >= p[2]; const st = ok ? 'ok' : !cur ? (cur = true, 'cur') : ''; return { i: i + 1, t: p[0], v: p[3] || (p[2] > 1 || i !== 2 && i !== 3 ? `${p[1]}/${p[2]}` : ok ? '✔' : '—'), st }; });
}
function renderVerif() {
  // 7-dic (Miguel): además de la ruta, se filtra por fecha (por defecto hoy). El contador del menú sigue contando todas las pendientes.
  const F = vfFecha();
  const todas = S.rutas.filter(r => r.estado !== 'simulada'); const sel = $('vf-ruta'); const prev = sel.value;
  const pendT = todas.filter(r => ['publicada', 'en_cargue'].includes(r.estado)); $('n-verif').textContent = pendT.length; $('n-verif').className = 'n' + (pendT.length ? ' hot' : '');
  const rutas = todas.filter(r => r.fecha === F).sort((a, b) => a.codigo.localeCompare(b.codigo));
  const pend = rutas.filter(r => ['publicada', 'en_cargue'].includes(r.estado));
  const otrosDias = [...new Set(pendT.filter(r => r.fecha !== F).map(r => r.fecha))].sort();
  if ($('vf-fecha-nota')) $('vf-fecha-nota').innerHTML = otrosDias.length ? `Pendientes de verificar en otros días: ${otrosDias.map(d => `<a href="#" data-vfdia="${d}">${fmtFecha(d)}</a>`).join(', ')}` : '';
  sel.innerHTML = rutas.map(r => `<option value="${r.id}">${r.codigo} · ${esc(rutaColorN(r))} · ${(veh(r.vehiculo_id) || {}).placa} · ${esc(r.conductor || '')}${['liberada', 'en_ruta', 'cerrada', 'conciliada'].includes(r.estado) ? ' ✔✔' : listaParaSalir(r.id) ? ' ✔' : ''}</option>`).join('') || `<option value="">Sin rutas publicadas el ${fmtFecha(F)}</option>`;
  if (rutas.some(r => r.id === prev)) sel.value = prev; else if (pend[0]) sel.value = pend[0].id;
  const r = rutas.find(x => x.id === sel.value);
  if (!r) { if ($('vf-cobros')) $('vf-cobros').innerHTML = ''; if ($('vf-cambios')) $('vf-cambios').innerHTML = ''; $('vf-pasos').innerHTML = '<div class="empty" style="grid-column:1/-1">Publica las rutas para iniciar la verificación de salida.</div>'; $('vf-tb').innerHTML = ''; $('vf-acc').innerHTML = ''; $('vf-log').innerHTML = ''; pintarLiberarTodas(); pintarConductor(null); return; }
  const col = rutaColor(r); const qs = S.paquetes.filter(q => q.ruta_id === r.id).sort((a, b) => seqDe(b) - seqDe(a));
  $('vf-pasos').innerHTML = `<div class="banda ${claro(col) ? 'claro' : ''}" style="background:${col};grid-column:1/-1;margin:0"><div><b>${esc(rutaColorN(r)).toUpperCase()} · ${r.codigo}</b><div class="mini" style="color:inherit">${(veh(r.vehiculo_id) || {}).placa} · conductor ${esc(r.conductor || '')}${r.ayudante ? ' + ' + esc(r.ayudante) : ''}</div></div><div style="text-align:right"><b>${qs.length} facturas · ${r.cajas} cajas</b><div class="mini" style="color:inherit">${rpill(r.estado)}</div></div></div>` + pasosRuta(r).map(p => `<div class="paso ${p.st}"><span class="k">${p.i}</span><b>${p.t}</b>${p.v}</div>`).join('');
  const sal = ['liberada', 'en_ruta', 'cerrada', 'conciliada'].includes(r.estado); const ver = qs.filter(q => q.estado === 'verificado').length, fir = qs.filter(q => q.estado === 'firmado').length; const porVer = qs.filter(q => PQ_ORD.indexOf(q.estado) < PQ_ORD.indexOf('verificado')).length;
  $('vf-acc').innerHTML = sal ? `<span class="pill p-ok">Ruta ${r.estado}</span>` : [
    pedidosSinPaquete(r.id).length ? `<button class="btn sm" id="vf-faltan" style="background:#B45309" title="Hay pedidos del viaje sin paquete de verificación. Pulsa para generarlos.">⚠ Faltan ${pedidosSinPaquete(r.id).length} paquetes · Generar</button>` : '',
    `<button class="btn sec sm" id="vf-print">Imprimir paquetes</button>`,
    !r.area_cargue_at ? `<button class="btn sec sm" id="vf-area">Conductor en área de cargue</button>` : '',
    !r.verificador_llamado_at ? `<button class="btn sec sm" id="vf-llamar">Llamar al verificador</button>` : '',
    porVer ? `<button class="btn sm" id="vf-camion" title="Verifica todos los paquetes del camión a la vez, por producto">Verificar camión completo (${porVer})</button>` : '',
    ver ? `<button class="btn sm" id="vf-firmar">Firmar ${ver} verificados</button>` : '',
    fir ? `<button class="btn sm info" id="vf-books">Registrar ${fir} envíos en Books</button>` : '',
    fir ? `<button class="btn sm sec" id="vf-sinzoho" title="Cuando Zoho no confirma los envíos: libera igualmente con autorización (queda auditado y en Alertas)">Liberar sin confirmar Zoho (${fir})…</button>` : '',
    `<button class="btn sm" id="vf-liberar" ${listaParaSalir(r.id) ? '' : 'disabled'}>Liberar ruta al conductor</button>`].join('');
  $('vf-tb').innerHTML = qs.map(q => { const p = pedPq(q); const c = cli(p.cliente_id) || {}; return `<tr><td class="code">${esc(q.numero)}${q.nota ? `<div class="mini">${esc(q.nota)}</div>` : ''}</td><td class="num">${seqDe(q) || '—'}</td><td><b>${esc(c.nombre)}</b><br><span class="mini">${esc(p.numero_factura || 'Sin factura · ' + (p.numero_so || ''))}${q.verificador ? ' · verificó ' + esc(q.verificador) + ' ' + hora(q.verificado_at) : ''}${q.books_shipment_id ? ' · Books ' + esc(q.books_shipment_id) : ''}</span></td><td class="num">${p.cajas}${+q.faltante_cajas ? `<br><span class="pill p-crit nodot">faltan ${q.faltante_cajas}</span>` : ''}</td><td>${pqPill(q.estado)}</td><td>${!sal && PQ_ORD.indexOf(q.estado) < 5 ? `<button class="btn ${PQ_ORD.indexOf(q.estado) >= 3 ? 'sec' : ''} xs" data-vq="${q.id}">${PQ_ORD.indexOf(q.estado) >= 3 ? 'Revisar' : 'Verificar'}</button>` : ''}</td></tr>`; }).join('') || '<tr><td colspan="6" class="note">Sin paquetes.</td></tr>';
  const cods = new Set(qs.map(q => q.numero)); $('vf-log').innerHTML = S.auditoria.filter(a => (a.detalle || '').includes(r.codigo) || [...cods].some(n => (a.detalle || '').includes(n))).slice(0, 80).map(a => `<div><span>${hora(a.created_at)}</span> <b>${esc(a.accion)}</b> ${esc(a.detalle)} <span>· ${esc(a.actor || '')}</span></div>`).join('') || '<div><span>Sin movimientos.</span></div>';
  const on = (id, f) => { const e = $(id); if (e) e.onclick = f; };
  on('vf-print', () => imprimirPaquetes([r.id])); on('vf-faltan', async () => { try { await generarDocsRuta(r); await DB.audit('paquetes', 'paquetes_regenerados', `${r.codigo}: se generaron los paquetes que faltaban`); await loadAll(); render(); toast('Paquetes generados'); } catch (e) { toast('No se pudieron generar los paquetes: ' + (e.message || e)); } }); on('vf-area', () => areaCargue(r.id)); on('vf-llamar', () => llamarVerificador(r.id)); on('vf-firmar', () => firmarTodos(r.id)); on('vf-camion', () => verificarCamion(r.id)); on('vf-books', () => registrarBooks(r.id)); on('vf-sinzoho', () => liberarSinZoho(r.id)); on('vf-liberar', () => liberar(r.id)); pintarLiberarTodas(); pintarConductor(r); pintarCobrosVerif(r); pintarCambiosVerif(r);
  document.querySelectorAll('[data-vq]').forEach(b => b.onclick = () => verificarPaquete(b.dataset.vq));
}
function firmaPad(cv) {
  const ctx = cv.getContext('2d'); const k = window.devicePixelRatio || 1; cv.width = cv.offsetWidth * k; cv.height = cv.offsetHeight * k; ctx.scale(k, k); ctx.lineWidth = 2.2; ctx.lineCap = 'round'; ctx.strokeStyle = '#0F172A'; let d = false, n = 0;
  const pos = e => { const b = cv.getBoundingClientRect(); const t = e.touches ? e.touches[0] : e; return [t.clientX - b.left, t.clientY - b.top]; };
  const down = e => { e.preventDefault(); d = true; const [x, y] = pos(e); ctx.beginPath(); ctx.moveTo(x, y); }; const move = e => { if (!d) return; e.preventDefault(); const [x, y] = pos(e); ctx.lineTo(x, y); ctx.stroke(); n++; }; const up = () => { d = false; };
  cv.addEventListener('mousedown', down); cv.addEventListener('mousemove', move); window.addEventListener('mouseup', up); cv.addEventListener('touchstart', down, { passive: false }); cv.addEventListener('touchmove', move, { passive: false }); cv.addEventListener('touchend', up);
  return { vacia: () => n < 5, url: () => cv.toDataURL('image/png'), limpiar: () => { ctx.clearRect(0, 0, cv.width, cv.height); n = 0; } };
}
async function verificarPaquete(qid) {
  { const q0 = S.paquetes.find(x => x.id === qid); if (q0) await vfCargarCambios(q0.ruta_id); }
  const q = S.paquetes.find(x => x.id === qid); const r = S.rutas.find(x => x.id === q.ruta_id); const p = pedPq(q); const c = cli(p.cliente_id) || {}; const col = q.color || rutaColor(r);
  const prev = {}; (q.lineas || []).forEach(l => prev[l.sku] = l.mercancia);
  const L = S.lineas.filter(l => l.pedido_id === p.id).map(l => ({ sku: l.sku, a: S.articulos.find(a => a.sku === l.sku) || {}, factura: +l.cantidad_cajas, paquete: +l.cantidad_cajas, mercancia: prev[l.sku] ?? +l.cantidad_cajas })); // 20-nov: la mercancía arranca con las unidades de la factura; se corrige solo la línea con diferencia
  modal(`<div class="banda ${claro(col) ? 'claro' : ''}" style="background:${col}"><div><b>${esc(q.numero)}</b><div class="mini" style="color:inherit">${esc(c.nombre)} · ${esc(p.numero_factura || 'Sin factura · ' + (p.numero_so || ''))}</div></div><div style="text-align:right"><b>${esc(q.color_nombre || rutaColorN(r)).toUpperCase()}</b><div class="mini" style="color:inherit">${r.codigo} · ${esc(r.conductor)}</div></div></div>
  <div class="note" style="margin-bottom:8px"><b>Paso 5.</b> El conductor dicta artículos y cantidades de la factura; tú comparas con el paquete y cuentas la mercancía. La columna Mercancía viene con las unidades de la factura: <b>corrige solo la línea donde falte o sobre</b> (o escanea el código de barras / SKU para confirmarla).</div>
  <div class="row" style="margin-bottom:8px"><input id="vq-scan" placeholder="Escanear código de barras o SKU (Enter)" style="flex:1;font-family:var(--mono)"><button class="btn sec sm" id="vq-cam" type="button">📷 Cámara</button><button class="btn sm" id="vq-todo" type="button">✓ Todo coincide</button></div><div id="vq-cambox"></div>
  <div class="tw"><table class="vtab"><thead><tr><th>Artículo</th><th class="num">Factura</th><th class="num">Paquete</th><th class="num">Mercancía</th><th>Resultado</th></tr></thead><tbody id="vq-tb"></tbody></table></div>
  <label class="f" style="margin-top:8px">Nota (obligatoria si hay diferencia)<input id="vq-nota" value="${esc(q.nota && !q.nota.startsWith('Reasignado') ? q.nota : '')}" placeholder="Ej.: faltan 2 cajas de cloro, sin stock en ubicación A-02"></label>
  <div class="note" style="margin-top:10px"><b>Paso 6.</b> Firman conductor y verificador (o firma todos los paquetes verificados al final desde la lista).</div>
  <div class="firmas"><div><div class="mini">Conductor · ${esc(r.conductor)}</div><canvas class="firma" id="vq-f1"></canvas></div><div><div class="mini">Verificador · ${esc(ACTOR)}</div><canvas class="firma" id="vq-f2"></canvas></div></div>
  <div id="vq-msg" class="note" style="margin-top:8px"></div>
  <div class="row" style="margin-top:12px;justify-content:flex-end"><button class="btn sec" id="vq-x">Cerrar</button><button class="btn sec" id="vq-solo">Guardar verificación</button><button class="btn warn" id="vq-falt" style="display:none">Registrar faltante y continuar</button><button class="btn" id="vq-ok">Verificar y firmar</button></div>`);
  $('modal-body').classList.add('wide');
  const f1p = firmaPad($('vq-f1')), f2p = firmaPad($('vq-f2'));
  const draw = () => { $('vq-tb').innerHTML = L.map((l, i) => { const m = l.mercancia === '' ? null : +l.mercancia; const ok = m === l.factura; return `<tr class="${m == null ? '' : ok ? 'okl' : 'dif'}"><td><b>${esc(l.a.nombre || l.sku)}</b><br><span class="mini code">${l.sku} · ${esc(l.a.codigo_barras || '')} · ${esc(l.a.ubicacion || '')}</span>${(VCAMB[p.id] || []).filter(x => x.sku_original === l.sku).map(x => `<br><span class="pill p-info nodot">⇄ ${x.cantidad} por ${esc(x.articulo_sustituto || x.sku_sustituto)}</span>`).join('')} <a href="#" data-vchg="${esc(l.sku)}" class="mini" title="El producto no hay y se envía otro equivalente">⇄ cambio</a></td><td class="num">${l.factura}</td><td class="num">${l.paquete}</td><td class="num"><input type="number" min="0" inputmode="numeric" data-vm="${i}" value="${m ?? ''}"></td><td>${m == null ? '<span class="pill p-mut">Por contar</span>' : ok ? '<span class="pill p-ok">Coincide</span>' : m < l.factura ? `<span class="pill p-crit">Faltan ${l.factura - m}</span>` : `<span class="pill p-warn">Sobran ${m - l.factura}</span>`}</td></tr>`; }).join('');
    document.querySelectorAll('[data-vm]').forEach(i => i.onchange = () => { L[+i.dataset.vm].mercancia = i.value === '' ? '' : +i.value; draw(); });
    document.querySelectorAll('[data-vchg]').forEach(a => a.onclick = e => { e.preventDefault(); Camara.cerrar(); $('modal-body').classList.remove('wide'); cambioProducto({ ruta: r, pedido: p, sku: a.dataset.vchg, volver: () => verificarPaquete(q.id) }); });
    const dif = L.filter(l => l.mercancia !== '' && +l.mercancia !== l.factura); const falt = L.filter(l => l.mercancia !== '' && +l.mercancia < l.factura); const sob = L.filter(l => l.mercancia !== '' && +l.mercancia > l.factura); const pend = L.filter(l => l.mercancia === '');
    $('vq-msg').innerHTML = pend.length ? `${pend.length} líneas por contar.` : sob.length ? '<b style="color:var(--crit)">Hay mercancía de más: retírala antes de firmar.</b>' : falt.length ? `<b style="color:var(--crit)">Factura, paquete y mercancía no coinciden.</b> Completa la mercancía o registra el faltante (se avisa a Facturación y al ejecutivo; cuenta en incentivos).` : '<b style="color:var(--ok)">Factura, paquete y mercancía coinciden.</b>';
    $('vq-ok').style.display = dif.length ? 'none' : ''; $('vq-falt').style.display = falt.length && !sob.length && !pend.length ? '' : 'none'; };
  draw();
  const marcar = v => { v = String(v || '').trim(); if (!v) return; const l = L.find(x => codigoIgual({ sku: x.sku, codigo_barras: x.a.codigo_barras }, v)); if (!l) { const otro = S.articulos.find(a => codigoIgual(a, v)); toast(otro ? `${otro.nombre} NO está en esta factura` : `Código ${v} no existe`); return; } l.mercancia = l.factura; toast(`✔ ${l.a.nombre || l.sku}: ${l.factura} cajas`); draw(); };
  $('vq-scan').onkeydown = e => { if (e.key !== 'Enter') return; const v = e.target.value; e.target.value = ''; marcar(v); };
  $('vq-todo').onclick = () => { L.forEach(l => { l.mercancia = l.factura; }); draw(); toast('Mercancía = factura en todas las líneas'); };
  $('vq-cam').onclick = () => Camara.activa() ? Camara.cerrar() : Camara.abrir(marcar, 'vq-cambox');
  $('vq-x').onclick = () => { Camara.cerrar(); $('modal-body').classList.remove('wide'); closeModal(); };
  const guardar = async (firmar, faltante) => {
    if (!exige('verificar')) return; if (L.some(l => l.mercancia === '')) { toast('Cuenta todas las líneas'); return; }
    const falt = L.reduce((s, l) => s + Math.max(0, l.factura - +l.mercancia), 0); const nota = $('vq-nota').value.trim();
    if (falt && !nota) { toast('Escribe la nota del faltante'); return; } if (firmar && (f1p.vacia() || f2p.vacia())) { toast('Faltan las dos firmas'); return; }
    const now = new Date().toISOString(); const patch = { lineas: L.map(l => ({ sku: l.sku, factura: l.factura, paquete: l.paquete, mercancia: +l.mercancia })), diferencias: L.filter(l => +l.mercancia !== l.factura).length, faltante_cajas: falt, nota: nota || null, verificador: ACTOR, verificado_at: now, estado: 'verificado' };
    if (firmar) Object.assign(patch, { firma_conductor: f1p.url(), firma_verificador: f2p.url(), firmado_at: now, estado: 'firmado' });
    await DB.update('paquetes', { id: q.id }, patch);
    if (faltante) {
      const val = L.reduce((s, l) => s + Math.max(0, l.factura - +l.mercancia) * +(S.lineas.find(x => x.pedido_id === p.id && x.sku === l.sku) || {}).precio, 0);
      await DB.insert('incidencias', { ruta_id: r.id, tipo: 'faltante', descripcion: `${q.numero} ${p.numero_factura || p.numero_so || ''}: ${nota}`, estado: 'registrada', actor: ACTOR, monto: +val.toFixed(2), cliente_id: c.id, created_at: now });
      const fac = (S.personas.find(x => x.rol === 'facturacion') || {}).nombre || 'Facturación';
      await DB.notificar('telegram', fac, 'facturacion', `Faltante en ${p.numero_factura || p.numero_so || ''}`, `${q.numero} (${r.codigo}): faltan ${falt} cajas · B/. ${fmt(val)}. ${nota}. Ajustar factura / nota de crédito en Books antes de entregar.`, 'faltante en verificación', r.id);
      await DB.notificar('telegram', c.ejecutivo, 'ejecutivo', `Faltante · ${c.nombre}`, `${p.numero_factura || p.numero_so || ''} sale con ${falt} cajas menos (${nota}). Avisa al cliente.`, 'faltante en verificación', r.id);
    }
    await DB.audit('paquetes', firmar ? 'verificado_firmado' : 'verificado', `${q.numero} ${p.numero_factura || p.numero_so || ''} (${r.codigo}): ${falt ? 'FALTANTE ' + falt + ' cajas · ' + nota : 'factura, paquete y mercancía coinciden'}${firmar ? ' · firmado por ' + r.conductor + ' y ' + ACTOR : ''}`, ACTOR, false, q.id);
    $('modal-body').classList.remove('wide'); closeModal(); toast(firmar ? 'Paquete verificado y firmado' : 'Verificación guardada'); await loadAll(); render();
  };
  $('vq-solo').onclick = () => guardar(false, L.some(l => l.mercancia !== '' && +l.mercancia < l.factura)); $('vq-ok').onclick = () => guardar(true, false);
  $('vq-falt').onclick = () => guardar(!(f1p.vacia() || f2p.vacia()), true);
}
function firmarTodos(rid) {
  const r = S.rutas.find(x => x.id === rid); const qs = S.paquetes.filter(q => q.ruta_id === rid && q.estado === 'verificado');
  modal(`<h2>Firmar ${qs.length} paquetes verificados · ${r.codigo}</h2><div class="note" style="margin:6px 0 10px">Paso 6: el conductor firma el paquete y el verificador también firma todos los paquetes. La firma se aplica a: ${qs.map(q => esc(q.numero)).join(', ')}.</div>
  <div class="firmas"><div><div class="mini">Conductor · ${esc(r.conductor)}</div><canvas class="firma" id="ft-1"></canvas></div><div><div class="mini">Verificador · ${esc(ACTOR)}</div><canvas class="firma" id="ft-2"></canvas></div></div>
  <div class="row" style="margin-top:12px;justify-content:flex-end"><button class="btn sec" id="ft-x">Cancelar</button><button class="btn" id="ft-ok">Firmar todos</button></div>`);
  const a = firmaPad($('ft-1')), b = firmaPad($('ft-2')); $('ft-x').onclick = closeModal;
  $('ft-ok').onclick = async () => { if (!exige('verificar')) return; if (a.vacia() || b.vacia()) { toast('Faltan las dos firmas'); return; } const now = new Date().toISOString(); const u1 = a.url(), u2 = b.url();
    for (const q of qs) await DB.update('paquetes', { id: q.id }, { firma_conductor: u1, firma_verificador: u2, firmado_at: now, estado: 'firmado' });
    await DB.audit('paquetes', 'firmado', `${r.codigo}: ${qs.length} paquetes firmados por ${r.conductor} (conductor) y ${ACTOR} (verificador)`, ACTOR, false, rid); closeModal(); toast('Paquetes firmados'); await loadAll(); render(); };
}
/* ===================== VERIFICACIÓN DEL CAMIÓN COMPLETO POR PRODUCTO (20-nov) =====================
   En vez de abrir factura por factura: el camión se carga con el manifiesto (total por SKU) y se verifica en global.
   · Cada SKU viene dado por cargado con el total del manifiesto; solo se corrige (o escanea) lo que falta.
   · Si falta, se reparte entre las facturas que llevan ese SKU y se anota quién autorizó dejarlo pendiente.
   · Al confirmar, todos los paquetes del camión quedan verificados y firmados de una vez (conductor + verificador). */
async function verificarCamion(rid) {
  if (!exige('verificar')) return; await vfCargarCambios(rid);
  const r = S.rutas.find(x => x.id === rid); const todos = S.paquetes.filter(q => q.ruta_id === rid);
  const qs = todos.filter(q => PQ_ORD.indexOf(q.estado) < PQ_ORD.indexOf('verificado'));
  if (!qs.length) return toast('Todos los paquetes de esta ruta ya están verificados');
  const G = new Map();
  qs.forEach(q => { const p = pedPq(q); const c = cli(p.cliente_id) || {};
    S.lineas.filter(l => l.pedido_id === p.id).forEach(l => { const k = String(l.sku).trim(); const g = G.get(k) || { sku: k, a: S.articulos.find(a => String(a.sku).trim() === k) || {}, total: 0, facs: [], visto: false };
      g.total += +l.cantidad_cajas || 0; g.facs.push({ q, p, c, cant: +l.cantidad_cajas || 0, seq: seqDe(q), falta: 0, aut: '' }); G.set(k, g); }); });
  const L = [...G.values()].sort((x, y) => (x.a.ubicacion || 'ZZZ').localeCompare(y.a.ubicacion || 'ZZZ') || x.sku.localeCompare(y.sku));
  L.forEach(g => { g.cargado = g.total; g.facs.sort((a, b) => b.cant - a.cant || b.seq - a.seq); });
  const col = rutaColor(r); const tot = L.reduce((s, g) => s + g.total, 0);
  modal(`<div class="banda ${claro(col) ? 'claro' : ''}" style="background:${col}"><div><b>Verificar camión completo · ${esc(r.codigo)}</b><div class="mini" style="color:inherit">${esc((veh(r.vehiculo_id) || {}).placa || '')} · conductor ${esc(r.conductor || '—')}</div></div><div style="text-align:right"><b>${qs.length} paquetes · ${L.length} SKUs · ${tot} unidades</b><div class="mini" style="color:inherit">${todos.length - qs.length ? (todos.length - qs.length) + ' ya verificados aparte' : 'todas las facturas del camión'}</div></div></div>
  <div class="note" style="margin-bottom:8px">Si un producto no hay y se envía otro, regístralo antes en «Cambios de producto» (debajo de la lista de paquetes): el sustituto cuenta como cargado. El camión se cargó con el <b>manifiesto por camión</b>. Cada producto viene <b>dado por cargado</b> con el total: corrige o escanea <b>solo lo que falta</b>. Si falta, elige a qué factura le queda pendiente y quién lo autorizó.</div>
  <div class="row" style="margin-bottom:8px"><input id="vc-scan" placeholder="Escanear código de barras o SKU (Enter) para confirmar un producto" style="flex:1;font-family:var(--mono)"><button class="btn sec sm" id="vc-cam" type="button">📷 Cámara</button><button class="btn sec sm" id="vc-todo" type="button">↺ Todo cargado</button></div><div id="vc-cambox"></div>
  <div class="tw" style="max-height:46vh;overflow:auto"><table class="vtab"><thead><tr><th>Artículo</th><th class="num">Facturas</th><th class="num">Manifiesto</th><th class="num">Cargado</th><th>Resultado</th></tr></thead><tbody id="vc-tb"></tbody></table></div>
  <label class="f" style="margin-top:8px">Nota (obligatoria si hay faltante)<input id="vc-nota" placeholder="Ej.: sin stock de cloro en A-02; cliente acepta recibir en la próxima entrega"></label>
  <div class="firmas"><div><div class="mini">Conductor · ${esc(r.conductor || '')}</div><canvas class="firma" id="vc-f1"></canvas></div><div><div class="mini">Verificador · ${esc(ACTOR)}</div><canvas class="firma" id="vc-f2"></canvas></div></div>
  <div id="vc-msg" class="note" style="margin-top:8px"></div><div class="form-err" id="vc-err" hidden></div>
  <div class="row" style="margin-top:12px;justify-content:flex-end"><button class="btn sec" id="vc-x">Cerrar</button><button class="btn" id="vc-ok">Verificar y firmar ${qs.length} paquetes</button></div>`);
  $('modal-body').classList.add('wide');
  const f1 = firmaPad($('vc-f1')), f2 = firmaPad($('vc-f2'));
  // reparte el faltante: primero la factura con más unidades de ese SKU (la que menos se afecta en proporción)
  const repartir = g => { let resto = Math.max(0, g.total - g.cargado); g.facs.forEach(f => { f.falta = Math.min(f.cant, resto); resto -= f.falta; }); };
  const draw = () => {
    $('vc-tb').innerHTML = L.map((g, i) => { const falta = g.total - g.cargado; const st = g.cargado > g.total ? 'dif' : falta > 0 ? 'dif' : 'okl';
      const asig = g.facs.reduce((s, f) => s + f.falta, 0);
      let h = `<tr class="${st}"><td><b>${esc(g.a.nombre || g.sku)}</b>${g.visto ? ' <span class="pill p-ok nodot">escaneado</span>' : ''}${g.facs.flatMap(f => (VCAMB[f.p.id] || []).filter(x => x.sku_original === g.sku)).map(x => ` <span class="pill p-info nodot">⇄ ${x.cantidad} por ${esc(x.articulo_sustituto || x.sku_sustituto)}</span>`).join('')}<br><span class="mini code">${esc(g.sku)} · ${esc(g.a.codigo_barras || '')} · ${esc(g.a.ubicacion || '')}</span></td><td class="num">${g.facs.length}</td><td class="num"><b>${g.total}</b></td><td class="num"><input type="number" min="0" step="1" inputmode="numeric" data-vc="${i}" value="${g.cargado}"></td>
        <td>${g.cargado > g.total ? '<span class="pill p-crit">Sobra: retirar</span>' : falta > 0 ? `<span class="pill p-crit">Faltan ${falta}</span>${asig !== falta ? ` <span class="mini" style="color:var(--crit)">asignadas ${asig}/${falta}</span>` : ''}` : '<span class="pill p-ok">Cargado</span>'}</td></tr>`;
      if (falta > 0 && g.cargado <= g.total) h += `<tr><td colspan="5" style="background:#FFF7ED;padding:6px 10px"><div class="mini" style="margin-bottom:4px"><b>¿A qué factura le queda pendiente?</b> (las ${falta} que faltan)</div><table style="width:100%"><tbody>${g.facs.map((f, j) => `<tr><td style="background:transparent">${esc(f.c.nombre || '')} · <span class="code">${esc(f.p.numero_factura || f.p.numero_so || '')}</span> <span class="mini">parada ${f.seq || '—'} · lleva ${f.cant}</span></td><td style="background:transparent;white-space:nowrap" class="mini">le falta <input type="number" min="0" max="${f.cant}" step="1" data-vf="${i}:${j}" value="${f.falta}" style="width:60px"></td><td style="background:transparent">${f.falta > 0 ? `<input data-va="${i}:${j}" value="${esc(f.aut)}" placeholder="Autorizó (cliente / ejecutivo)" style="width:210px">` : ''}</td></tr>`).join('')}</tbody></table></td></tr>`;
      return h; }).join('');
    document.querySelectorAll('[data-vc]').forEach(inp => inp.onchange = () => { const g = L[+inp.dataset.vc]; const v = Math.round(+inp.value); g.cargado = inp.value === '' || !(v >= 0) ? g.total : v; repartir(g); draw(); });
    document.querySelectorAll('[data-vf]').forEach(inp => inp.onchange = () => { const [i, j] = inp.dataset.vf.split(':').map(Number); const f = L[i].facs[j]; f.falta = Math.max(0, Math.min(f.cant, Math.round(+inp.value) || 0)); draw(); });
    document.querySelectorAll('[data-va]').forEach(inp => inp.oninput = () => { const [i, j] = inp.dataset.va.split(':').map(Number); L[i].facs[j].aut = inp.value; });
    const fal = L.filter(g => g.cargado < g.total), sob = L.filter(g => g.cargado > g.total);
    $('vc-msg').innerHTML = sob.length ? `<b style="color:var(--crit)">Hay mercancía de más en ${sob.length} producto(s): retírala antes de firmar.</b>` : fal.length ? `<b style="color:var(--crit)">Faltan ${fal.reduce((s, g) => s + g.total - g.cargado, 0)} unidades en ${fal.length} producto(s).</b> Quedan pendientes en las facturas elegidas; se avisa a Facturación y al ejecutivo.` : `<b style="color:var(--ok)">Todo el manifiesto está cargado: ${tot} unidades en ${qs.length} paquetes.</b>`;
  };
  draw();
  const marcar = v => { v = String(v || '').trim(); if (!v) return; const g = L.find(x => codigoIgual({ sku: x.sku, codigo_barras: x.a.codigo_barras }, v)); if (!g) { const otro = S.articulos.find(a => codigoIgual(a, v)); toast(otro ? `${otro.nombre} NO va en este camión` : `Código ${v} no existe`); return; } g.visto = true; toast(`✔ ${g.a.nombre || g.sku}: ${g.cargado}/${g.total}`); draw(); };
  $('vc-scan').onkeydown = e => { if (e.key !== 'Enter') return; const v = e.target.value; e.target.value = ''; marcar(v); };
  $('vc-cam').onclick = () => Camara.activa() ? Camara.cerrar() : Camara.abrir(marcar, 'vc-cambox');
  $('vc-todo').onclick = () => { L.forEach(g => { g.cargado = g.total; repartir(g); }); draw(); };
  $('vc-x').onclick = () => { Camara.cerrar(); $('modal-body').classList.remove('wide'); closeModal(); };
  $('vc-ok').onclick = async () => {
    if (!exige('verificar')) return;
    const sob = L.find(g => g.cargado > g.total); if (sob) return formError('vc-err', `Sobra mercancía de ${sob.a.nombre || sob.sku}: retírala y corrige la cantidad.`);
    const fal = L.filter(g => g.cargado < g.total);
    for (const g of fal) { const asig = g.facs.reduce((s, f) => s + f.falta, 0); if (asig !== g.total - g.cargado) return formError('vc-err', `${g.a.nombre || g.sku}: reparte las ${g.total - g.cargado} unidades que faltan entre las facturas (llevas ${asig}).`);
      const sinAut = g.facs.find(f => f.falta > 0 && String(f.aut || '').trim().length < 3); if (sinAut) return formError('vc-err', `${g.a.nombre || g.sku}: indica quién autorizó el pendiente de ${sinAut.c.nombre || ''} (${sinAut.p.numero_factura || ''}).`); }
    const nota = $('vc-nota').value.trim(); if (fal.length && nota.length < 3) return formError('vc-err', 'Escribe la nota del faltante.', 'vc-nota');
    if (f1.vacia() || f2.vacia()) return formError('vc-err', 'Faltan las dos firmas (conductor y verificador).');
    $('vc-ok').disabled = true; const now = new Date().toISOString(); const u1 = f1.url(), u2 = f2.url(); let nFalt = 0;
    try {
      for (const q of qs) {
        const p = pedPq(q); const c = cli(p.cliente_id) || {};
        const mias = L.flatMap(g => g.facs.filter(f => f.q.id === q.id && f.falta > 0).map(f => ({ g, f })));
        const lineas = S.lineas.filter(l => l.pedido_id === p.id).map(l => { const m = mias.filter(x => x.g.sku === String(l.sku).trim()).reduce((s, x) => s + x.f.falta, 0); return { sku: l.sku, factura: +l.cantidad_cajas, paquete: +l.cantidad_cajas, mercancia: +l.cantidad_cajas - m }; });
        const falt = mias.reduce((s, x) => s + x.f.falta, 0);
        const txt = mias.map(x => `falta ${x.f.falta} de ${x.g.a.nombre || x.g.sku} (autorizó ${x.f.aut.trim()})`).join('; ');
        await DB.update('paquetes', { id: q.id }, { lineas, diferencias: lineas.filter(l => l.mercancia !== l.factura).length, faltante_cajas: falt, nota: falt ? `${txt}. ${nota}` : (nota || null), verificador: ACTOR, verificado_at: now, estado: 'firmado', firma_conductor: u1, firma_verificador: u2, firmado_at: now });
        if (falt) {
          nFalt++; const val = mias.reduce((s, x) => s + x.f.falta * +((S.lineas.find(l => l.pedido_id === p.id && String(l.sku).trim() === x.g.sku) || {}).precio || 0), 0);
          await DB.insert('incidencias', { ruta_id: r.id, tipo: 'faltante', descripcion: `${q.numero} ${p.numero_factura || p.numero_so || ''}: ${txt}. ${nota}`, estado: 'registrada', actor: ACTOR, monto: +val.toFixed(2), cliente_id: c.id, created_at: now });
          const fac = (S.personas.find(x => x.rol === 'facturacion') || {}).nombre || 'Facturación';
          await DB.notificar('telegram', fac, 'facturacion', `Faltante en ${p.numero_factura || p.numero_so || ''}`, `${q.numero} (${r.codigo}): ${txt} · B/. ${fmt(val)}. ${nota}. Queda pendiente para el cliente: ajustar factura / nota de crédito en Books.`, 'faltante en verificación por camión', r.id);
          if (c.ejecutivo) await DB.notificar('telegram', c.ejecutivo, 'ejecutivo', `Pendiente · ${c.nombre}`, `${p.numero_factura || p.numero_so || ''} sale con ${falt} unidad(es) menos: ${txt}.`, 'faltante en verificación por camión', r.id);
        }
      }
      await DB.audit('paquetes', 'verificacion_camion', `${r.codigo} (${(veh(r.vehiculo_id) || {}).placa || ''}): ${qs.length} paquetes verificados y firmados en global por ${ACTOR} y ${r.conductor || 'conductor'} · ${L.length} SKUs · ${fal.length ? fal.map(g => `${g.a.nombre || g.sku} −${g.total - g.cargado}`).join(', ') + ' · ' + nFalt + ' factura(s) con pendiente' : 'todo cargado'}`, ACTOR, false, r.id);
    } catch (e) { $('vc-ok').disabled = false; return formError('vc-err', 'No se pudo guardar: ' + (e.message || e)); }
    Camara.cerrar(); $('modal-body').classList.remove('wide'); closeModal();
    toast(`Camión verificado: ${qs.length} paquetes firmados${nFalt ? ` · ${nFalt} factura(s) con pendiente` : ''}`); await loadAll(); render();
  };
}
/* Paso 7. Con la integración de Zoho activa crea paquete y envío en Inventory (o, en modo solo Books, comentario en la orden) (Edge Function "zoho");
   si no, queda SIMULADO (id "SIM-…", marcado como tal en la auditoría). */
async function registrarBooks(rid) {
  if (!exige('verificar')) return; const r = S.rutas.find(x => x.id === rid); const qs = S.paquetes.filter(q => q.ruta_id === rid && q.estado === 'firmado'); const now = new Date().toISOString(); const d = hoy().replace(/-/g, '').slice(2);
  const real = zohoActivo();
  if (!real) {
    for (const q of qs) await DB.update('paquetes', { id: q.id }, { estado: 'registrado', books_shipment_id: `SIM-${d}-${q.numero.replace(/\D/g, '').slice(-6)}`, books_registrado_at: now, books_registrado_por: ACTOR });
    await DB.audit('paquetes', 'books_envio', `${r.codigo}: ${qs.length} envíos marcados como registrados con el conductor ${r.conductor} (SIMULADO: integración Zoho no activa)`, ACTOR, false, rid);
    toast(`${qs.length} envíos registrados (simulado: Zoho no está conectado)`); await loadAll(); render(); return;
  }
  if (!qs.length) return toast('No hay paquetes firmados pendientes de registrar en esta ruta');
  // Progreso visible: una llamada a Zoho por paquete (~3 s cada una).
  modal(`<div class="hd"><div><h2>Registrar envíos en Zoho · ${esc(r.codigo)}</h2><div class="mini">${qs.length} paquetes firmados · uno a uno, unos segundos cada uno. No cierres la página.</div></div></div>
    <div class="bar" style="margin:10px 0"><i id="zb-bar" style="width:0%"></i></div><div class="mini" id="zb-txt">Preparando…</div>
    <div id="zb-res" style="margin-top:10px;max-height:340px;overflow:auto"></div>
    <div class="row" style="margin-top:12px;justify-content:flex-end"><button class="btn sec" id="zb-x" disabled>Cerrar</button></div>`);
  $('modal-body').classList.add('wide');
  const Z = id => $(id) || { style: {} };   // si cierran la ventana a mitad, el registro sigue igual
  let ok = 0, vinculados = 0; const errs = []; const filas = [];
  const pintar = () => { Z('zb-res').innerHTML = filas.length ? `<table><thead><tr><th>Paquete</th><th>Cliente · factura</th><th>Resultado</th></tr></thead><tbody>${filas.map(f => `<tr><td class="code" style="white-space:nowrap">${esc(f.n)}</td><td class="mini">${esc(f.c)}</td><td class="${f.ok ? '' : 'note'}" style="${f.ok ? 'color:var(--ok)' : 'color:#991B1B'}">${esc(f.m)}</td></tr>`).join('')}</tbody></table>` : ''; };
  for (let i = 0; i < qs.length; i++) {
    const q = qs[i]; const p = pedPq(q); const c = cli(p.cliente_id) || {};
    Z('zb-txt').textContent = `Registrando ${i + 1} de ${qs.length}: ${q.numero}…`; Z('zb-bar').style.width = `${Math.round(i / qs.length * 100)}%`;
    try {
      const res = await DB.fn('zoho', { accion: 'registrar_envio', paquete_id: q.id });
      await DB.update('paquetes', { id: q.id }, { estado: 'registrado' }); ok++;
      const empacada = res && Array.isArray(res.detalle) && res.detalle.some(d => /ya estaba empacada/.test(d)); if (empacada) vinculados++;
      filas.push({ n: q.numero, c: `${c.nombre || ''} · ${p.numero_factura || ''}`, ok: true, m: empacada ? 'Ya estaba empacada en Zoho: vinculada sin duplicar' : res && res.ya ? 'Ya estaba registrada' : 'Registrado en Zoho' });
    } catch (e) { errs.push(`${q.numero}: ${e.message}`); filas.push({ n: q.numero, c: `${c.nombre || ''} · ${p.numero_factura || ''}`, ok: false, m: e.message }); }
    pintar();
  }
  Z('zb-bar').style.width = '100%';
  Z('zb-txt').innerHTML = errs.length ? `<b style="color:#991B1B">${ok} de ${qs.length} registrados · ${errs.length} con error.</b> El detalle de cada error queda en la tabla, en Alertas y en la auditoría.` : `<b style="color:var(--ok)">${ok} de ${qs.length} registrados en Zoho${vinculados ? ` (${vinculados} ya estaban empacados en Zoho y se vincularon)` : ''}.</b>`;
  Z('zb-x').disabled = false; Z('zb-x').onclick = closeModal;
  await DB.audit('paquetes', 'books_envio', `${r.codigo}: ${ok} de ${qs.length} despachos registrados en Zoho${vinculados ? ` (${vinculados} vinculados a paquetes ya existentes en Zoho)` : ''}${errs.length ? ' · errores: ' + errs.join(' | ') : ''}`, ACTOR, false, rid);
  if (errs.length) await DB.alerta('zoho', 'alta', `${r.codigo}: ${errs.length} envíos no se registraron en Zoho`, errs.join(' · ').slice(0, 900), 'ruta', 'Verificador');
  await loadAll(); render();
}

/* 8-dic-2026 (Miguel): si Zoho no pudo confirmar los envíos (error, caída, paquete ya empacado distinto…), la ruta se puede liberar
   igualmente con autorización explícita y motivo. Los paquetes firmados pasan a «registrado» SIN envío de Zoho (books_shipment_id
   vacío, books_error con la autorización): queda en la auditoría y una alerta para registrar el envío en Zoho a mano. */
async function liberarSinZoho(rid) {
  if (!exige('verificar')) return; const r = S.rutas.find(x => x.id === rid); if (!r) return;
  const qs = S.paquetes.filter(q => q.ruta_id === rid && q.estado === 'firmado'); const resto = S.paquetes.filter(q => q.ruta_id === rid && PQ_ORD.indexOf(q.estado) < PQ_ORD.indexOf('firmado'));
  if (!qs.length) return toast('No hay paquetes firmados pendientes de confirmar en Zoho');
  if (resto.length) return toast(`${r.codigo}: faltan ${resto.length} paquete(s) por verificar o firmar. Eso no se puede saltar.`);
  modal(`<h2>Liberar ${esc(r.codigo)} sin confirmar Zoho</h2>
    <div class="alert warn" style="margin:8px 0"><span class="dot"></span><div><b>${qs.length} ${qs.length === 1 ? 'envío' : 'envíos'} sin confirmar en Zoho</b><div class="mini">${qs.map(q => esc(q.numero)).join(', ')}. La ruta sale igual; los envíos quedan pendientes de registrar en Zoho a mano (se crea una alerta).</div></div></div>
    <label class="f">Motivo *<input id="sz-nota" maxlength="200" placeholder="Ej.: Zoho no responde, el camión no puede esperar"></label>
    <label class="mini" style="display:block;margin-top:8px"><input type="checkbox" id="sz-ok"> Autorizo liberar la ruta sin la confirmación de Zoho (queda a mi nombre en la auditoría)</label>
    <div class="form-err" id="sz-err" hidden></div>
    <div class="row" style="justify-content:flex-end;margin-top:12px"><button class="btn sec" data-accion="cerrar">Cancelar</button><button class="btn" id="sz-go">Liberar</button></div>`);
  $('sz-go').onclick = async () => {
    const nota = $('sz-nota').value.trim(); if (nota.length < 3) return formError('sz-err', 'Escribe el motivo.', 'sz-nota');
    if (!$('sz-ok').checked) return formError('sz-err', 'Marca la autorización.', 'sz-ok');
    $('sz-go').disabled = true; const now = new Date().toISOString(); const txt = `Sin confirmar en Zoho: liberado con autorización de ${ACTOR} el ${fmtFecha(now.slice(0, 10))} · ${nota}`;
    try {
      for (const q of qs) await DB.update('paquetes', { id: q.id }, { estado: 'registrado', books_registrado_at: now, books_registrado_por: ACTOR, books_error: txt.slice(0, 500) });
      await DB.audit('paquetes', 'liberado_sin_zoho', `${r.codigo}: ${qs.length} envíos sin confirmar en Zoho (${qs.map(q => q.numero).join(', ')}) · autorizó ${ACTOR} · motivo: ${nota}`, ACTOR, false, rid);
      await DB.alerta('zoho', 'alta', `${r.codigo}: ${qs.length} envíos por registrar en Zoho a mano`, `Liberada sin confirmación de Zoho por ${ACTOR} (${nota}). Paquetes: ${qs.map(q => q.numero).join(', ')}.`.slice(0, 900), 'ruta', 'Verificador');
    } catch (e) { $('sz-go').disabled = false; return formError('sz-err', 'No se pudo marcar: ' + (e.message || e)); }
    closeModal(); await loadAll(); await liberar(rid);
  };
}

// ===================== GESTIÓN DOCUMENTAL =====================
function renderGD() {
  const FG = fechaFiltro('gd-fecha');   // 8-dic: por fecha (por defecto hoy); vacío = todas
  const rutas = S.rutas.filter(r => r.estado !== 'simulada' && enFecha(r, FG)).sort((a, b) => a.codigo.localeCompare(b.codigo)); const all = S.paquetes.filter(q => rutas.some(r => r.id === q.ruta_id));
  const enB = all.filter(q => q.estado === 'en_bodega');
  $('gd-kpis').innerHTML = [['Paquetes del día', all.length, `${rutas.length} rutas`], ['Firmados y en Books', all.filter(q => PQ_ORD.indexOf(q.estado) >= 5).length, `${all.filter(q => PQ_ORD.indexOf(q.estado) < 4).length} sin firmar`], ['Con encargado de bodega', enB.length, 'por entregar a Gestión Documental'], ['Entregados a GD', all.filter(q => q.estado === 'entregado_gd').length, `${S.actas.length} actas`]].map(k => `<div class="tile"><div class="l">${k[0]}</div><div class="v" style="font-size:24px">${k[1]}</div><div class="s">${k[2]}</div></div>`).join('');
  $('gd-entregar').disabled = !enB.length; const pendTodo = all.filter(q => ['registrado', 'en_bodega'].includes(q.estado)); $('gd-todo').disabled = !pendTodo.length; $('gd-todo').textContent = pendTodo.length ? `Entregar todo a Gestión Documental (${pendTodo.length})` : 'Entregar todo a Gestión Documental';
  $('gd-rutas').innerHTML = rutas.map(r => { const q = all.filter(x => x.ruta_id === r.id); const reg = q.filter(x => x.estado === 'registrado'); const sinF = q.filter(x => PQ_ORD.indexOf(x.estado) < 5); return `<div class="card flat veh" style="--vc:${rutaColor(r)};padding:10px 14px"><div class="hd" style="margin-bottom:4px"><div><span class="swatch" style="background:${rutaColor(r)}"></span><b>${r.codigo}</b> · ${esc(rutaColorN(r))} · ${esc(r.conductor || '')}<div class="mini">${q.length} paquetes · ${q.filter(x => x.estado === 'entregado_gd').length} en GD · ${q.filter(x => x.estado === 'en_bodega').length} con encargado${sinF.length ? ` · <b style="color:var(--crit)">${sinF.length} sin firmar/registrar</b>` : ''}</div></div>${reg.length ? `<button class="btn xs" data-gdr="${r.id}">Recibir ${reg.length} firmados</button>` : q.length && q.every(x => x.estado === 'entregado_gd') ? '<span class="pill p-ok">Completo</span>' : ''}</div></div>`; }).join('') || '<div class="empty">Sin rutas publicadas.</div>';
  $('gd-actas').innerHTML = S.actas.filter(a => !FG || new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Panama' }).format(new Date(a.created_at)) === FG).map(a => `<tr><td class="code">${esc(a.numero)}</td><td>${hora(a.created_at)}</td><td>${esc(a.encargado)}</td><td>${esc(a.recibe)}</td><td class="num">${a.paquetes}</td><td class="mini">${esc((a.rutas || []).join(', '))}</td><td><button class="btn sec xs" data-acta="${a.id}">Imprimir</button></td></tr>`).join('') || '<tr><td colspan="7" class="note">Sin actas todavía.</td></tr>';
  document.querySelectorAll('[data-gdr]').forEach(b => b.onclick = () => recibirEncargado(b.dataset.gdr)); document.querySelectorAll('[data-acta]').forEach(b => b.onclick = () => imprimirActa(b.dataset.acta));
}
async function recibirEncargado(rid) { if (!exige('gd')) return; const r = S.rutas.find(x => x.id === rid); const qs = S.paquetes.filter(q => q.ruta_id === rid && q.estado === 'registrado'); const now = new Date().toISOString(); for (const q of qs) await DB.update('paquetes', { id: q.id }, { estado: 'en_bodega', encargado: ACTOR, recibido_encargado_at: now }); await DB.audit('paquetes', 'recibido_encargado', `${r.codigo}: ${ACTOR} recibió ${qs.length} paquetes firmados`, ACTOR, false, rid); toast(`${qs.length} paquetes recibidos`); await loadAll(); render(); }
/* 9-dic-2026: quién puede recibir en Gestión Documental = personas activas con ese rol + usuarios activos con ese rol
   (un usuario puede no tener ficha en Personas, p. ej. Elisbeth Delgado). Si no se pueden leer los usuarios, solo Personas. */
async function receptoresGD() {
  const nom = new Set(S.personas.filter(p => p.rol === 'gestion_documental' && p.activo !== false).map(p => String(p.nombre || '').trim()).filter(Boolean));
  try { (await DB.all('perfiles', { rol: 'gestion_documental' }) || []).forEach(u => { if (u.activo !== false && u.nombre) nom.add(String(u.nombre).trim()); }); } catch (e) { /* sin permiso o modo demo */ }
  return [...nom].sort((a, b) => a.localeCompare(b)).map(nombre => ({ nombre }));
}
async function entregarGD() {
  const FG = fechaFiltro('gd-fecha'); const qs = S.paquetes.filter(q => q.estado === 'en_bodega' && enFecha(S.rutas.find(r => r.id === q.ruta_id) || {}, FG)); const gd = await receptoresGD();   /* 9-dic: personas y usuarios activos con rol Gestión documental */ const rs = [...new Set(qs.map(q => (S.rutas.find(r => r.id === q.ruta_id) || {}).codigo))].sort();
  modal(`<h2>Entrega a Gestión Documental</h2><div class="note" style="margin:6px 0 10px">${qs.length} paquetes firmados de ${rs.length} rutas (${rs.join(', ')}). Se genera un acta con la lista.</div>
  <label class="f">Recibe<select id="gd-rec">${gd.map(p => `<option>${esc(p.nombre)}</option>`).join('') || '<option value="">— sin personas activas de Gestión Documental en Catálogo —</option>'}</select></label><label class="f" style="margin-top:8px">Observaciones<input id="gd-obs" placeholder="Opcional"></label>
  <div class="row" style="margin-top:12px;justify-content:flex-end"><button class="btn sec" id="gd-x">Cancelar</button><button class="btn" id="gd-ok">Entregar y generar acta</button></div>`);
  $('gd-x').onclick = closeModal;
  $('gd-ok').onclick = async () => { if (!exige('gd')) return; if (!$('gd-rec').value) { toast('Falta quién recibe en Gestión Documental: agrega en Catálogo → Personas una persona activa con rol Gestión documental.'); return; } const n = S.actas.filter(a => a.fecha === hoy()).length + 1; const acta = { id: DB.uuid(), numero: `ACT-${hoy().replace(/-/g, '')}-${n}`, fecha: hoy(), encargado: ACTOR, recibe: $('gd-rec').value, paquetes: qs.length, rutas: rs, observaciones: $('gd-obs').value };
    await DB.insert('actas_gd', [acta]); for (const q of qs) await DB.update('paquetes', { id: q.id }, { estado: 'entregado_gd', acta_id: acta.id });
    await DB.audit('paquetes', 'entrega_gd', `${acta.numero}: ${ACTOR} entregó ${qs.length} paquetes firmados (${rs.join(', ')}) a ${acta.recibe} de Gestión Documental`, ACTOR, false, acta.id); closeModal(); toast(`Acta ${acta.numero} generada`); await loadAll(); render(); imprimirActa(acta.id); };
}
function imprimirActa(id) {
  const a = S.actas.find(x => x.id === id); if (!a) return; const qs = S.paquetes.filter(q => q.acta_id === id).sort((x, y) => x.numero.localeCompare(y.numero));
  imprimir(`<div class="pp"><h2 style="margin:0">DGP · Acta de entrega a Gestión Documental</h2><div class="meta"><b>Acta</b><span>${esc(a.numero)}</span><b>Fecha</b><span>${fmtFechaHora(a.created_at)}</span><b>Entrega</b><span>${esc(a.encargado)} (encargado de bodega)</span><b>Recibe</b><span>${esc(a.recibe)}</span></div>
  <table><thead><tr><th>Ruta</th><th>Color</th><th>Paquete</th><th>Factura</th><th>Cliente</th><th>Verificador</th><th>Envío Books</th></tr></thead><tbody>${qs.map(q => { const r = S.rutas.find(x => x.id === q.ruta_id) || {}; const p = pedPq(q); return `<tr><td>${r.codigo || ''}</td><td>${esc(q.color_nombre || '')}</td><td>${esc(q.numero)}</td><td>${esc(p.numero_factura || '')}</td><td>${esc((cli(p.cliente_id) || {}).nombre || '')}</td><td>${esc(q.verificador || '')}</td><td>${esc(q.books_shipment_id || '')}</td></tr>`; }).join('')}</tbody><tfoot><tr><td colspan="7">Total: ${qs.length} paquetes firmados</td></tr></tfoot></table>
  ${a.observaciones ? `<p>Observaciones: ${esc(a.observaciones)}</p>` : ''}<div class="firmas"><div>Entrega: ${esc(a.encargado)}</div><div>Recibe: ${esc(a.recibe)}</div><div>Hora</div></div></div>`);
}

// ===================== AVISOS =====================
const CANAL = { whatsapp_cliente: ['WhatsApp cliente', 'p-ok'], telegram: ['Telegram', 'p-info'], correo: ['Correo', 'p-vio'] };
function renderAvisos() {
  const f = $('av-canal').value; const N = S.notificaciones; const rows = N.filter(n => !f || (n.canal || '').startsWith(f));
  $('n-avisos').textContent = N.length;
  $('av-kpis').innerHTML = [['Avisos generados', N.length, 'hoy'], ['WhatsApp a clientes', N.filter(n => n.canal === 'whatsapp_cliente').length, 'salida, hora estimada, demoras'], ['Telegram interno', N.filter(n => n.canal === 'telegram').length, 'ejecutivos, gerencia, conductor, verificador'], ['Correo', N.filter(n => n.canal === 'correo').length, 'dominio dgp.com.pa']].map(k => `<div class="tile"><div class="l">${k[0]}</div><div class="v" style="font-size:24px">${k[1]}</div><div class="s">${k[2]}</div></div>`).join('');
  $('av-tb').innerHTML = rows.slice(0, 300).map(n => { const c = CANAL[n.canal] || [n.canal, 'p-mut']; const r = S.rutas.find(x => x.id === n.ruta_id); return `<tr><td class="code">${hora(n.created_at)}${r ? `<br><span class="mini" style="color:${rutaColor(r)}">${r.codigo}</span>` : ''}</td><td><span class="pill ${c[1]} nodot">${c[0]}</span></td><td><b>${esc(n.destinatario)}</b><br><span class="mini">${esc(ROL_N[n.rol] || n.rol || '')}</span></td><td class="mini">${esc(n.motivo || '')}</td><td>${esc(n.mensaje)}</td><td><span class="pill p-mut nodot">${esc(n.estado)}</span></td></tr>`; }).join('') || '<tr><td colspan="6" class="note">Sin avisos todavía. Se generan al publicar rutas bajo el mínimo, al salir una ruta, al reportar una demora, al llamar al verificador y al registrar faltantes.</td></tr>';
}

// ===================== EVENTOS =====================
$('pk-filtro').onchange = renderPicking; ['pk-fecha', 'gd-fecha', 'f-fecha', 'torre-fecha'].forEach(id => { const e = $(id); if (e) e.onchange = () => render(); });
$('pk-print').onclick = () => { if (!rutasPk().length) return toast('Sin rutas'); imprimir(htmlPickingMasivo()); DB.audit('picking', 'impresion', `Lista de picking masivo impresa: ${rutasPk().map(r => r.codigo).join(', ')}`, ACTOR, false); };
$('pk-print-sep').onclick = () => { if (!rutasPk().length) return toast('Sin rutas'); imprimir(htmlSeparacion()); };
$('pk-paq').onclick = () => imprimirPaquetes(rutasPk().filter(r => r.estado !== 'simulada').map(r => r.id));
$('pk-csv').onclick = () => { const rutas = rutasPk(); const M = matrizPicking(rutas); if (!rutas.length) return toast('Sin rutas'); const h = ['Ubicación', 'SKU', 'EAN-13', 'Artículo', ...rutas.map(r => `${r.codigo} ${rutaColorN(r)}`), 'Total cajas']; const d = M.filas.map(f => [f.a.ubicacion || '', f.sku, f.a.codigo_barras || '', f.a.nombre || '', ...rutas.map(r => f.por[r.id] || 0), f.total]); d.push(['', '', '', 'TOTAL CAJAS POR RUTA', ...rutas.map(r => M.tot[r.id]), M.gran]); d.push(['', '', '', 'Facturas', ...rutas.map(r => M.fac[r.id]), Object.values(M.fac).reduce((s, x) => s + x, 0)]); descargarCSV(`picking_masivo_${hoy()}.csv`, [h, ...d]); };
$('vf-ruta').onchange = renderVerif; if ($('vf-fecha')) { if (!$('vf-fecha').value) $('vf-fecha').value = hoy(); $('vf-fecha').onchange = renderVerif; } if ($('vf-fecha-nota')) $('vf-fecha-nota').onclick = e => { const d = e.target.dataset && e.target.dataset.vfdia; if (d) { e.preventDefault(); $('vf-fecha').value = d; renderVerif(); } }; $('gd-entregar').onclick = entregarGD; $('gd-todo').onclick = entregarTodoGD; $('av-canal').onchange = renderAvisos;

// ===================== LIBERACIÓN: en lote + animación (20-nov-2026) =====================
const vfFecha = () => (($('vf-fecha') || {}).value) || hoy();
const rutasListasTodas = () => S.rutas.filter(r => r.fecha === vfFecha() && ['publicada', 'en_cargue'].includes(r.estado) && listaParaSalir(r.id)).sort((a, b) => a.codigo.localeCompare(b.codigo));
const rutasListas = () => rutasListasTodas().filter(r => String(r.conductor || '').trim());
const rutasSinConductor = () => rutasListasTodas().filter(r => !String(r.conductor || '').trim());
function pintarLiberarTodas() {
  const b = $('vf-liberar-todas'); if (!b) return; const n = rutasListas().length;
  b.disabled = !n; b.textContent = n ? `Liberar ${n === 1 ? 'la ruta lista' : `las ${n} rutas listas`}` : 'Liberar todas las listas';
  const sc = rutasSinConductor(); if (sc.length) b.textContent += ` · ${sc.length} sin conductor`;
  b.title = n ? rutasListas().map(r => `${r.codigo} · ${(veh(r.vehiculo_id) || {}).placa || ''} · ${r.conductor || ''}`).join('\n') : 'Ninguna ruta tiene todos sus paquetes verificados, firmados y registrados';
  b.onclick = liberarTodas;
}
async function liberarTodas() {
  if (!(puede('manifiesto.cargar') || puede('verificar'))) return exige('verificar');
  const listas = rutasListas(); const sc = rutasSinConductor();
  if (!listas.length) return sc.length ? pedirConductor(sc[0], true) : toast('No hay rutas listas para salir');
  const hechas = [];
  for (const r of listas) { const x = await liberar(r.id, { lote: true }); if (x) hechas.push(x); }
  if (hechas.length) await DB.audit('rutas', 'liberacion_lote', `${hechas.length} rutas liberadas: ${hechas.map(r => `${r.codigo} (${(veh(r.vehiculo_id) || {}).placa || ''}, ${r.conductor || ''})`).join(', ')}`, ACTOR, false);
  await loadAll(); render(); await animarLiberacion(hechas);
  if (sc.length) toast(`No se liberaron ${sc.length} ruta(s) sin conductor: ${sc.map(r => r.codigo).join(', ')}. Asígnalo en «Conductor» y libéralas.`);
}
/* Animación de camiones: una tarjeta por ruta (camión que cruza + texto), una tras otra, y un resumen final. Clic para saltar.
   items: [{ r, ok: 'texto verde', extra: 'línea inferior' }] · fin: { titulo, lineas: [html], pie } */
const viajeTxt = r => { const vs = S.rutas.filter(x => x.vehiculo_id === r.vehiculo_id && x.fecha === r.fecha && x.estado !== 'simulada').sort((a, b) => a.codigo.localeCompare(b.codigo)); return vs.length > 1 ? `vuelta ${vs.findIndex(x => x.id === r.id) + 1} de ${vs.length} del camión` : 'una vuelta'; };   // vueltas del MISMO camión en el día (≠ «Camión N de M» de la ruta)
function animarCamiones(items, fin) {
  items = (items || []).filter(x => x && x.r); if (!items.length) return Promise.resolve();
  document.getElementById('lib-anim')?.remove();
  const el = document.createElement('div'); el.id = 'lib-anim'; el.setAttribute('role', 'status'); el.setAttribute('aria-live', 'polite'); document.body.appendChild(el);
  const camion = col => `<svg class="la-truck" viewBox="0 0 120 60" width="150" height="75" aria-hidden="true"><rect x="2" y="10" width="70" height="36" rx="5" fill="${col}"/><rect x="2" y="10" width="70" height="36" rx="5" fill="none" stroke="#0F172A" stroke-width="2"/><path d="M72 22h22l14 14v10H72z" fill="#E2E8F0" stroke="#0F172A" stroke-width="2"/><rect x="78" y="26" width="14" height="9" rx="1.5" fill="#93C5FD"/><circle cx="22" cy="49" r="7" fill="#0F172A"/><circle cx="22" cy="49" r="3" fill="#CBD5E1"/><circle cx="92" cy="49" r="7" fill="#0F172A"/><circle cx="92" cy="49" r="3" fill="#CBD5E1"/><path d="M28 28l6 6 12-12" fill="none" stroke="#fff" stroke-width="4" stroke-linecap="round" stroke-linejoin="round"/></svg>`;
  let i = 0, saltar = false, resolver;
  const cerrar = () => { if (!el.isConnected) return; el.classList.add('out'); setTimeout(() => el.remove(), 350); if (resolver) resolver(); };
  el.onclick = () => { if (i < items.length) saltar = true; else cerrar(); };
  const espera = ms => new Promise(res => { const t0 = Date.now(); const tick = () => (saltar || Date.now() - t0 >= ms) ? res() : setTimeout(tick, 60); tick(); });
  return new Promise(async res => {
    resolver = res;
    for (i = 0; i < items.length; i++) {
      const { r, ok, extra } = items[i]; const v = veh(r.vehiculo_id) || {}; const col = rutaColor(r);
      el.innerHTML = `<div class="la-card"><div class="la-n">${items.length > 1 ? `${i + 1} de ${items.length}` : esc(fin && fin.titulo1 || 'Listo')}</div>
        <div class="la-road"><div class="la-move">${camion(col)}</div></div>
        <div class="la-t">Camión <b>${esc(v.placa || '—')}</b> <span class="la-v">${esc(v.nombre || '')}</span></div>
        <div class="la-c">${esc(r.conductor || 'Sin conductor')}${r.ayudante ? ' + ' + esc(r.ayudante) : ''}</div>
        <div class="la-ok">✓ ${esc(ok)}</div>
        <div class="la-m"><span class="swatch" style="background:${col}"></span>${esc(r.codigo)} · ${esc(rutaColorN(r) || zona(r.zona_codigo).nombre || '')} · ${esc(viajeTxt(r))}${extra ? ' · ' + esc(extra) : ''}</div>
        <div class="la-skip">clic para ${i + 1 < items.length ? 'pasar al siguiente' : 'continuar'}</div></div>`;
      el.classList.add('on'); saltar = false; await espera(2600);
    }
    el.innerHTML = `<div class="la-card la-fin"><div class="la-big">✓</div><div class="la-t">${esc(fin.titulo)}</div>
      <div class="la-list">${fin.lineas.join('')}</div><div class="la-skip">${esc(fin.pie)} · clic para cerrar</div></div>`;
    setTimeout(cerrar, 4500 + items.length * 300);
  });
}
function animarLiberacion(rutas) {
  rutas = (rutas || []).filter(Boolean); if (!rutas.length) return Promise.resolve();
  return animarCamiones(rutas.map(r => ({ r, ok: 'Documentación liberada', extra: `${S.paquetes.filter(q => q.ruta_id === r.id).length} paquetes · ${S.paradas.filter(p => p.ruta_id === r.id && p.tipo === 'entrega').length} entregas${r.hora_fin_prevista ? ' · regreso ' + r.hora_fin_prevista : ''}` })),
    { titulo1: 'Ruta liberada', titulo: rutas.length === 1 ? 'Ruta liberada' : `${rutas.length} rutas liberadas`, pie: 'Los conductores ya pueden salir',
      lineas: rutas.map(r => `<div><span class="swatch" style="background:${rutaColor(r)}"></span><b>${esc((veh(r.vehiculo_id) || {}).placa || '')}</b> · ${esc(r.conductor || '')} · ${esc(r.codigo)}</div>`) });
}

// ===================== CONDUCTOR DE LA RUTA (20-nov-2026) =====================
/* El conductor vive en el vehículo: al asignarlo a una ruta se guarda en su vehículo y en los viajes abiertos de ese vehículo;
   si estaba en otro vehículo se quita de allí (y de los viajes de ese vehículo que aún no salieron). En producción lo hace
   la función asignar_conductor de la base (atómica y auditada). Sin conductor la ruta no se libera (también lo impide la base). */
const conductores = () => S.personas.filter(p => p.rol === 'conductor' && p.activo !== false).sort((a, b) => a.nombre.localeCompare(b.nombre));
const vehDeConductor = n => S.vehiculos.find(v => v.conductor === n);
function opcionesConductor(r) {
  const lista = conductores(); const actual = String(r && r.conductor || '');
  const ops = lista.map(p => { const v = vehDeConductor(p.nombre); const otro = v && r && v.id !== r.vehiculo_id; return `<option value="${esc(p.nombre)}" ${p.nombre === actual ? 'selected' : ''}>${esc(p.nombre)}${otro ? ` · hoy en ${esc(v.placa)}` : v ? ` · ${esc(v.placa)}` : ''}</option>`; });
  if (actual && !lista.some(p => p.nombre === actual)) ops.unshift(`<option value="${esc(actual)}" selected>${esc(actual)} (no está en Personas)</option>`);
  return `<option value="" ${actual ? '' : 'selected'}>— Elegir conductor —</option>` + ops.join('');
}
function pintarConductor(r) {
  const sel = $('vf-cond'); if (!sel) return;
  if (!r) { sel.innerHTML = '<option value="">—</option>'; sel.disabled = true; return; }
  const salio = !CC_ABIERTAS.includes(r.estado);   // 'liberada' aún no salió: su conductor se puede asignar/cambiar
  const tiene = !!String(r.conductor || '').trim();
  sel.innerHTML = opcionesConductor(r); sel.disabled = salio || (tiene ? !ccPuedeCambiar() : !ccPuedeAsignar());
  sel.classList.toggle('campo-error', !salio && !String(r.conductor || '').trim());
  sel.title = salio ? 'La ruta ya salió: su conductor no se cambia' : tiene && !ccPuedeCambiar() ? 'Cambiar el conductor requiere el permiso «Cambiar o quitar el conductor» (módulo Cambio de conductor)' : 'El conductor se guarda también en el camión ' + ((veh(r.vehiculo_id) || {}).placa || '') + (tiene ? '. Cambiarlo pide motivo y quién lo autorizó.' : '');
  sel.onchange = () => { const n = sel.value; if (!n) return; if (tiene) { sel.value = r.conductor; ccModal('ruta', r.id, n); } else asignarConductor(r.id, n); };
}
async function asignarConductor(rid, nombre) {   // primera asignación (sin conductor); los cambios van por ccModal
  const r = S.rutas.find(x => x.id === rid); if (!r) return null;
  if (String(r.conductor || '').trim() && r.conductor !== nombre) { ccModal('ruta', rid, nombre); return null; }
  let res; try { res = await ccEjecutar({ tipo: 'ruta', id: rid, nombre }); } catch (e) { toast('No se pudo asignar el conductor: ' + (e.message || e)); await loadAll(); render(); return null; }
  toast(ccResumen(res, nombre)); await loadAll(); render(); return res;
}
/* Al liberar sin conductor: ventana para elegirlo y, si se pide, liberar a continuación. */
function pedirConductor(r, yLiberar) {
  const v = veh(r.vehiculo_id) || {};
  modal(`<div class="hd"><div><h2>Falta el conductor · ${esc(r.codigo)}</h2><div class="mini">Camión ${esc(v.placa || '—')} ${esc(v.nombre || '')}</div></div></div>
    <div class="form-err"><span><b>No se puede liberar la mercancía.</b> La ruta no tiene conductor asignado. Elígelo: se guarda también en el camión ${esc(v.placa || '')}.</span></div>
    <label class="f" style="margin-top:12px">Conductor<select id="pc-sel" class="campo-error">${opcionesConductor(r)}</select></label>
    <div class="row" style="margin-top:14px;justify-content:flex-end"><button class="btn sec" id="pc-x">Cancelar</button><button class="btn" id="pc-ok">${yLiberar ? 'Asignar y liberar' : 'Asignar'}</button></div>`);
  $('pc-x').onclick = closeModal;
  $('pc-ok').onclick = async () => {
    const n = $('pc-sel').value; if (!n) return formError('pc-err-none', 'Elige un conductor.', 'pc-sel');
    closeModal(); const res = await asignarConductor(r.id, n); if (res && yLiberar) await liberar(r.id);
  };
  setTimeout(() => $('pc-sel') && $('pc-sel').focus(), 50);
}

// ===================== GESTIÓN DOCUMENTAL: entregar todo de una vez + animación (20-nov-2026) =====================
/* Recibe (encargado de bodega) y entrega a Gestión Documental todos los paquetes firmados y registrados de todas las rutas
   en un solo paso y con una sola acta. Luego anima ruta por ruta (camión, viaje, conductor y nº de documentos). */
async function entregarTodoGD() {
  if (!exige('gd')) return;
  const rutas = S.rutas.filter(r => r.estado !== 'simulada' && enFecha(r, fechaFiltro('gd-fecha')));   // 8-dic: solo la fecha filtrada
  const qs = S.paquetes.filter(q => ['registrado', 'en_bodega'].includes(q.estado) && rutas.some(r => r.id === q.ruta_id));
  if (!qs.length) return toast('No hay paquetes firmados y registrados por entregar');
  const porRuta = rutas.map(r => ({ r, q: qs.filter(q => q.ruta_id === r.id) })).filter(x => x.q.length).sort((a, b) => a.r.codigo.localeCompare(b.r.codigo));
  const sinTerminar = rutas.map(r => ({ r, n: S.paquetes.filter(q => q.ruta_id === r.id && PQ_ORD.indexOf(q.estado) < 5).length })).filter(x => x.n);
  const gd = await receptoresGD();   /* 9-dic: personas y usuarios activos con rol Gestión documental */
  modal(`<div class="hd"><div><h2>Entregar todo a Gestión Documental</h2><div class="mini">${qs.length} documentos de ${porRuta.length} ruta(s). Se reciben como encargado de bodega y se entregan con una sola acta.</div></div></div>
    <div class="tw" style="max-height:260px;overflow:auto"><table><thead><tr><th>Ruta · viaje</th><th>Camión</th><th>Conductor</th><th class="num">Documentos</th></tr></thead><tbody>
    ${porRuta.map(x => { const v = veh(x.r.vehiculo_id) || {}; return `<tr><td><span class="swatch" style="background:${rutaColor(x.r)}"></span><b>${esc(x.r.codigo)}</b> <span class="mini">${esc(viajeTxt(x.r))}</span></td><td class="code">${esc(v.placa || '')}</td><td>${esc(x.r.conductor || '—')}</td><td class="num"><b>${x.q.length}</b></td></tr>`; }).join('')}</tbody></table></div>
    ${sinTerminar.length ? `<div class="note" style="margin-top:8px">No se incluyen ${sinTerminar.reduce((s, x) => s + x.n, 0)} paquetes que aún no están firmados o registrados (${sinTerminar.map(x => x.r.codigo).join(', ')}).</div>` : ''}
    <label class="f" style="margin-top:10px">Recibe (Gestión Documental)<select id="gt-rec">${gd.map(p => `<option>${esc(p.nombre)}</option>`).join('') || '<option value="">— sin personas de Gestión Documental en Catálogo —</option>'}</select></label>
    <label class="f" style="margin-top:8px">Observaciones<input id="gt-obs" placeholder="Opcional"></label>
    <div class="form-err" id="gt-err" hidden></div>
    <div class="row" style="margin-top:12px;justify-content:flex-end"><button class="btn sec" id="gt-x">Cancelar</button><button class="btn" id="gt-ok">Entregar ${qs.length} documentos y generar acta</button></div>`);
  $('gt-x').onclick = closeModal;
  $('gt-ok').onclick = async () => {
    const recibe = $('gt-rec').value; if (!recibe) return formError('gt-err', 'Falta quién recibe en Gestión Documental (agrégalo en Catálogo → Personas con rol gestion_documental).', 'gt-rec');
    $('gt-ok').disabled = true; const now = new Date().toISOString();
    for (const q of qs.filter(q => q.estado === 'registrado')) await DB.update('paquetes', { id: q.id }, { estado: 'en_bodega', encargado: ACTOR, recibido_encargado_at: now });
    const n = S.actas.filter(a => a.fecha === hoy()).length + 1; const rs = porRuta.map(x => x.r.codigo);
    const acta = { id: DB.uuid(), numero: `ACT-${hoy().replace(/-/g, '')}-${n}`, fecha: hoy(), encargado: ACTOR, recibe, paquetes: qs.length, rutas: rs, observaciones: $('gt-obs').value };
    await DB.insert('actas_gd', [acta]);
    for (const q of qs) await DB.update('paquetes', { id: q.id }, { estado: 'entregado_gd', acta_id: acta.id });
    await DB.audit('paquetes', 'entrega_gd', `${acta.numero}: ${ACTOR} recibió y entregó de una vez ${qs.length} documentos (${porRuta.map(x => `${x.r.codigo} ${x.q.length}`).join(', ')}) a ${recibe} de Gestión Documental`, ACTOR, false, acta.id);
    closeModal(); await loadAll(); render();
    await animarCamiones(porRuta.map(x => ({ r: x.r, ok: `${x.q.length} documento${x.q.length === 1 ? '' : 's'} entregado${x.q.length === 1 ? '' : 's'} a Gestión Documental`, extra: `acta ${acta.numero}` })),
      { titulo1: 'Documentos entregados', titulo: `${qs.length} documentos entregados`, pie: `Acta ${acta.numero} · recibe ${recibe}`,
        lineas: porRuta.map(x => `<div><span class="swatch" style="background:${rutaColor(x.r)}"></span><b>${esc((veh(x.r.vehiculo_id) || {}).placa || '')}</b> · ${esc(x.r.codigo)} · ${esc(viajeTxt(x.r))} · <b>${x.q.length}</b> doc.</div>`) });
    imprimirActa(acta.id);
  };
}

/* ===================== COBROS DEL VIAJE EN LA VERIFICACIÓN (G2, 20-nov) =====================
   Los retiros de cheque y cobros se gestionan aquí, dentro de la salida, como una orden extra del viaje.
   El conductor los ve en su app; al regresar se entregan con firma en «Cobros en ruta». */
async function pintarCobrosVerif(r) {
  const box = $('vf-cobros'); if (!box || typeof cbCargar !== 'function') return;
  if (!CB.rows) { box.innerHTML = '<div class="empty">Cargando cobros…</div>'; await cbCargar(); }
  if (($('vf-ruta') || {}).value !== r.id) return;
  const cs = CB.rows.filter(c => c.ruta_id === r.id && c.estado !== 'anulado'); const tot = cs.reduce((a, c) => a + +c.monto, 0);
  const abierta = CB_ABIERTAS.includes(r.estado); const ed = cbGest() && abierta;
  box.innerHTML = `<div class="hd"><div><h2>Cobros del viaje ${cs.length ? `<span class="mini">(${cs.length} · B/. ${fmt(tot)})</span>` : ''}</h2><div class="sub">Retiro de cheques y cobros en efectivo que hace el conductor en este viaje. Los ve en su app y los marca al cobrar.</div></div>${ed ? '<button class="btn sm" id="vfc-add">+ Agregar cobro</button>' : ''}</div>
    ${cs.length ? `<div class="tw"><table><thead><tr><th>Cliente</th><th>Documento</th><th>Forma</th><th class="num">Monto</th><th>Estado</th><th></th></tr></thead><tbody>${cs.map(c => `<tr><td>${esc((cli(c.cliente_id) || {}).nombre || '')}</td><td class="code">${esc(c.documento || '—')}</td><td>${esc(cbForma(c))}</td><td class="num">${fmt(c.monto)}</td><td>${cbPill(c.estado)}</td><td style="white-space:nowrap">${c.estado === 'pendiente' && ed ? `<button class="btn sec xs" data-vfc-ed="${c.id}">Editar</button> <button class="btn sec xs" data-vfc-an="${c.id}">Anular</button>` : ''}</td></tr>`).join('')}</tbody></table></div>` : `<div class="empty">Sin cobros en este viaje.${ed ? ' Agrega un retiro de cheque o un cobro en efectivo.' : ''}</div>`}`;
  if ($('vfc-add')) $('vfc-add').onclick = () => cbEditar(null, r.id);
  box.querySelectorAll('[data-vfc-ed]').forEach(b => b.onclick = () => cbEditar(b.dataset.vfcEd));
  box.querySelectorAll('[data-vfc-an]').forEach(b => b.onclick = () => cbAnular(b.dataset.vfcAn));
}
const refrescarVerifCobros = () => { if (S.view !== 'verif') return; const r = S.rutas.find(x => x.id === ($('vf-ruta') || {}).value); if (r) pintarCobrosVerif(r); };

/* ===================== CAMBIO DE PRODUCTO «ESTE POR ESTE» (F1, 20-nov) =====================
   No hay el producto facturado y se envía otro equivalente: queda registrado con ambos SKU, cantidad y motivo,
   se avisa a Facturación (que lo aplica en la factura de Zoho y lo marca aquí) y el sustituto cuenta como cargado. */
let VCAMB = {};   // pedido_id → cambios (cache de la ruta abierta)
async function vfCargarCambios(rid) {
  try { const L = await DB.all('cambios_producto', { ruta_id: rid }, 'created_at'); VCAMB = {}; L.forEach(c => (VCAMB[c.pedido_id] = VCAMB[c.pedido_id] || []).push(c)); return L; }
  catch (e) { VCAMB = {}; return []; }
}
/* F7 (8-dic-2026): el conteo global de cambios pendientes se pedía en cada repintado (≈930 consultas/día trayendo filas).
   Ahora: conteo sin filas y caché de 60 s (se invalida al resolver o crear un cambio). */
let VPEND = { n: 0, t: 0 };
async function vfPendGlobal(forzar) {
  if (!forzar && Date.now() - VPEND.t < 60000) return VPEND.n;
  try { VPEND = { n: await DB.count('cambios_producto', { estado: 'pendiente' }), t: Date.now() }; } catch (e) { }
  return VPEND.n;
}
async function pintarCambiosVerif(r) {
  const box = $('vf-cambios'); if (!box) return;
  const L = await vfCargarCambios(r.id); if (($('vf-ruta') || {}).value !== r.id) return;
  const fac = puede('cambios.facturar'); const ver = puede('verificar') && !['liberada', 'en_ruta', 'cerrada', 'conciliada'].includes(r.estado);
  let pendGlobal = 0; if (fac) pendGlobal = await vfPendGlobal();
  const EST = { pendiente: ['Pendiente de facturar', 'p-warn'], aplicado: ['Aplicado en factura', 'p-ok'], rechazado: ['Rechazado', 'p-crit'] };
  box.innerHTML = `<div class="hd"><div><h2>Cambios de producto ${L.length ? `<span class="mini">(${L.length})</span>` : ''}</h2><div class="sub">«Este por este»: el producto facturado no hay y sale otro equivalente. Facturación lo aplica en la factura.${fac && pendGlobal ? ` <b>${pendGlobal} pendiente(s) de facturar en todas las rutas.</b>` : ''}</div></div>${ver ? '<button class="btn sm" id="vfx-add">+ Registrar cambio</button>' : ''}</div>
    ${L.length ? `<div class="tw"><table><thead><tr><th>Factura</th><th>Sale en vez de…</th><th class="num">Cant.</th><th>Motivo</th><th>Estado</th><th></th></tr></thead><tbody>${L.map(c => { const e = EST[c.estado] || [c.estado, 'p-mut']; return `<tr><td class="code">${esc(c.factura || '')}<br><span class="mini">${esc((cli(c.cliente_id) || {}).nombre || '')}</span></td><td><b>${esc(c.articulo_sustituto || c.sku_sustituto)}</b> <span class="mini code">${esc(c.sku_sustituto)}</span><br><span class="mini">en vez de ${esc(c.articulo_original || c.sku_original)} (${esc(c.sku_original)})</span></td><td class="num">${c.cantidad}</td><td class="mini">${esc(c.motivo)}<br>${esc(c.registrado_por || '')}</td><td><span class="pill ${e[1]}">${e[0]}</span>${c.resuelto_por ? `<br><span class="mini">${esc(c.resuelto_por)}${c.nota_facturacion ? ' · ' + esc(c.nota_facturacion) : ''}</span>` : ''}</td><td style="white-space:nowrap">${fac && c.estado === 'pendiente' ? `<button class="btn xs" data-vfx-ok="${c.id}">Aplicado</button> <button class="btn sec xs" data-vfx-no="${c.id}">Rechazar</button>` : ''}</td></tr>`; }).join('')}</tbody></table></div>` : '<div class="empty">Sin cambios de producto en esta ruta.</div>'}`;
  if ($('vfx-add')) $('vfx-add').onclick = () => cambioProducto({ ruta: r });
  const resolver = async (id, ok) => { let nota = null; if (!ok) { nota = prompt('¿Por qué se rechaza el cambio?'); if (!nota || nota.trim().length < 3) return toast('Escribe el motivo del rechazo'); }
    try { if (DB.getMode() === 'supabase') await DB.rpc('resolver_cambio_producto', { cid: id, aplicado: ok, nota });
      else { await DB.update('cambios_producto', { id }, { estado: ok ? 'aplicado' : 'rechazado', resuelto_por: ACTOR, resuelto_at: new Date().toISOString(), nota_facturacion: nota }); await DB.audit('cambios_producto', ok ? 'cambio_aplicado' : 'cambio_rechazado', id, ACTOR, false, id); } }
    catch (e) { return toast('No se pudo: ' + (e.message || e)); }
    VPEND.t = 0; toast(ok ? 'Cambio aplicado en la factura' : 'Cambio rechazado'); pintarCambiosVerif(r); };
  box.querySelectorAll('[data-vfx-ok]').forEach(b => b.onclick = () => resolver(b.dataset.vfxOk, true));
  box.querySelectorAll('[data-vfx-no]').forEach(b => b.onclick = () => resolver(b.dataset.vfxNo, false));
}
function cambioProducto({ ruta, pedido, sku, volver }) {
  if (!exige('verificar')) return;
  const peds = S.pedidos.filter(p => p.ruta_id === ruta.id); if (!peds.length) return toast('La ruta no tiene facturas');
  const artTxt = a => `${a.sku} · ${a.nombre || ''}`;
  modal(`<h2 style="margin-bottom:4px">Cambio de producto · ${esc(ruta.codigo)}</h2><p class="mini" style="margin-top:0">El producto facturado no hay y se envía otro equivalente («este por este»). Se avisa a Facturación para que lo cambie en la factura.</p>
    <div class="grid g2" style="gap:10px">
      <label class="mini" style="grid-column:1/-1">Factura *<select id="cp-p" style="width:100%">${peds.map(p => `<option value="${p.id}">${esc(p.numero_factura || p.numero_so)} · ${esc((cli(p.cliente_id) || {}).nombre || '')}</option>`).join('')}</select></label>
      <label class="mini" style="grid-column:1/-1">Producto facturado (no hay) *<select id="cp-o" style="width:100%"></select></label>
      <label class="mini" style="grid-column:1/-1">Producto que se envía en su lugar *<input id="cp-s" list="cp-s-l" placeholder="SKU o nombre" autocomplete="off" style="width:100%"><datalist id="cp-s-l">${S.articulos.slice(0, 3000).map(a => `<option value="${esc(artTxt(a))}">`).join('')}</datalist></label>
      <label class="mini">Cantidad *<input id="cp-q" type="number" min="1" step="1" style="width:100%"></label>
      <label class="mini">Motivo *<input id="cp-m" maxlength="200" placeholder="Ej.: sin stock; mismo metraje, otra marca" style="width:100%"></label>
    </div><div class="form-err" id="cp-err" hidden></div>
    <div class="row" style="justify-content:flex-end;margin-top:14px"><button class="btn sec" id="cp-x">Cancelar</button><button class="btn" id="cp-ok">Registrar cambio y avisar a Facturación</button></div>`);
  const pintarO = () => { const p = S.pedidos.find(x => x.id === $('cp-p').value); const ls = S.lineas.filter(l => l.pedido_id === p.id);
    $('cp-o').innerHTML = ls.map(l => { const a = S.articulos.find(x => x.sku === l.sku) || {}; return `<option value="${esc(l.sku)}" data-q="${l.cantidad_cajas}">${esc(l.sku)} · ${esc(a.nombre || '')} · ${l.cantidad_cajas}</option>`; }).join('');
    const o = $('cp-o').selectedOptions[0]; $('cp-q').value = o ? o.dataset.q : ''; };
  $('cp-p').onchange = pintarO; if (pedido) $('cp-p').value = pedido.id; pintarO(); if (sku) { $('cp-o').value = sku; const o = $('cp-o').selectedOptions[0]; if (o) $('cp-q').value = o.dataset.q; }
  $('cp-o').onchange = () => { const o = $('cp-o').selectedOptions[0]; if (o) $('cp-q').value = o.dataset.q; };
  $('cp-x').onclick = () => { closeModal(); if (volver) volver(); };
  $('cp-ok').onclick = async () => {
    document.querySelectorAll('.campo-error').forEach(x => x.classList.remove('campo-error'));
    const p = S.pedidos.find(x => x.id === $('cp-p').value); const so = $('cp-o').value; const lin = S.lineas.find(l => l.pedido_id === p.id && l.sku === so);
    const v = $('cp-s').value.trim(); const sus = S.articulos.find(a => artTxt(a) === v) || S.articulos.find(a => codigoIgual(a, v));
    if (!so || !lin) return formError('cp-err', 'Elige el producto facturado.', 'cp-o');
    if (!sus) return formError('cp-err', 'Elige de la lista el producto que se envía.', 'cp-s');
    if (sus.sku === so) return formError('cp-err', 'El sustituto debe ser un producto distinto.', 'cp-s');
    const q = Math.round(+$('cp-q').value); if (!(q >= 1 && q <= +lin.cantidad_cajas)) return formError('cp-err', `La cantidad va de 1 a ${lin.cantidad_cajas}.`, 'cp-q');
    const mot = $('cp-m').value.trim(); if (mot.length < 3) return formError('cp-err', 'Escribe el motivo.', 'cp-m');
    const ao = S.articulos.find(a => a.sku === so) || {}; const c = cli(p.cliente_id) || {}; const qpk = S.paquetes.find(x => x.pedido_id === p.id);
    const fila = { id: DB.uuid(), created_at: new Date().toISOString(), ruta_id: ruta.id, paquete_id: qpk ? qpk.id : null, pedido_id: p.id, factura: p.numero_factura || p.numero_so, cliente_id: p.cliente_id, sku_original: so, articulo_original: ao.nombre || null, sku_sustituto: sus.sku, articulo_sustituto: sus.nombre || null, cantidad: q, motivo: mot, registrado_por: ACTOR, estado: 'pendiente' };
    $('cp-ok').disabled = true;
    try {
      await DB.insert('cambios_producto', [fila]); VPEND.t = 0;
      const facN = (S.personas.find(x => x.rol === 'facturacion') || {}).nombre || 'Facturación';
      await DB.notificar('telegram', facN, 'facturacion', `Cambio de producto · ${fila.factura}`, `${ruta.codigo} · ${c.nombre || ''}: sale ${q} × ${sus.nombre || sus.sku} (${sus.sku}) en vez de ${ao.nombre || so} (${so}). Motivo: ${mot}. Cambiar en la factura de Zoho y marcar «Aplicado» en Verificación de salida.`, 'cambio de producto', ruta.id);
      await DB.alerta('cambio_producto', 'media', `${ruta.codigo} · ${fila.factura}: cambio de producto`, `${q} × ${sus.sku} en vez de ${so} · ${mot}`, 'ruta', 'Facturación');
      await DB.audit('cambios_producto', 'cambio_registrado', `${ruta.codigo} ${fila.factura}: ${so} → ${sus.sku} × ${q} · ${mot}`, ACTOR, false, fila.id);
    } catch (e) { $('cp-ok').disabled = false; return formError('cp-err', 'No se pudo registrar: ' + (e.message || e)); }
    closeModal(); toast('Cambio registrado · Facturación avisada'); await vfCargarCambios(ruta.id);
    if (volver) volver(); else { pintarCambiosVerif(ruta); }
  };
}
