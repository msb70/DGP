/* DGP · Manifiesto del día (20-nov-2026).
   - Manifiesto total: una sola línea por SKU con la suma de todas las facturas de los camiones marcados.
   - Manifiesto por camión: agrupa todas las rutas/viajes del mismo vehículo en la fecha; una sola línea por SKU con la suma.
   - Cada camión se imprime en su propia página; se puede imprimir uno, los marcados o el total + los marcados.
   Fuente: líneas de los pedidos asignados a rutas publicadas (no simuladas) de la fecha, igual que el manifiesto por ruta. */
const MD = { fecha: '', excl: new Set() };
const mdSku = s => String(s == null ? '' : s).trim();
const mdN = n => (+n || 0).toLocaleString('es-PA', { maximumFractionDigits: 2 });

/* 7-dic-2026 (Miguel): solo los viajes que aún no salen (publicados o en cargue). Los que ya están en ruta, cerrados (camión
   recibido) o conciliados no aparecen: ya no hay nada que armar. */
/* 15-dic-2026 (Miguel): también los LIBERADOS. A un camión liberado se le puede agregar un paquete a mano (11-dic, por fallas
   en bodega o paquetes olvidados) y hace falta sacar su manifiesto adicional. Del camión liberado solo se trabaja lo agregado
   después de liberarlo: su manifiesto principal ya se cargó, no se reabre ni se vuelve a armar, y no suma en el total del día. */
const MD_EST_ARMABLE = ['publicada', 'en_cargue', 'liberada'];
const mdArmable = r => MD_EST_ARMABLE.includes(r.estado);
/* La unidad es el paquete de Zoho: numero_so = «OV · CD-PQT-…». mdPaq → número de paquete; mdFac → factura (u orden si no hay). */
const mdPaq = p => { const x = String((p && p.numero_so) || '').split(' · '); return x.length > 1 ? x[1] : ''; };
const mdFac = p => (p && (p.numero_factura || String(p.numero_so || '').split(' · ')[0])) || '';
const mdEtq = p => [mdPaq(p), mdFac(p)].filter(Boolean).join(' · ') || (p && p.numero_so) || '';
const mdLiberado = c => c.rutas.some(r => r.estado === 'liberada');
/* Paquetes agregados a mano a un viaje ya liberado (anexarALiberada deja la causa «Agregado a mano a X ya liberado»). */
const mdPostLib = c => new Set(S.pedidos.filter(p => c.rutas.some(r => r.id === p.ruta_id && r.estado === 'liberada') && /ya liberad/i.test(p.causa || '')).map(p => p.id));
function mdFechas() { return [...new Set(S.rutas.filter(r => mdArmable(r) && r.fecha).map(r => r.fecha))].sort().reverse(); }
function mdRutas(fecha) { return S.rutas.filter(r => mdArmable(r) && r.fecha === fecha && r.vehiculo_id).sort((a, b) => (a.codigo || '').localeCompare(b.codigo || '')); }
/* Camiones de la fecha: { id, v, rutas[] } ordenados por placa. */
function mdCamiones(fecha) {
  const g = {};
  mdRutas(fecha).forEach(r => { const k = r.vehiculo_id; (g[k] = g[k] || { id: k, v: veh(k) || {}, rutas: [] }).rutas.push(r); });
  return Object.values(g).sort((a, b) => (a.v.placa || '').localeCompare(b.v.placa || ''));
}
/* Consolida por SKU. clave(r) decide la columna de desglose (camión en el total, ruta/viaje en el camión). */
function mdConsolidar(rutas, clave, solo = null) {   // solo: Set de pedidos (manifiesto principal o adicional); null = todos
  const m = new Map(); const facs = new Set(); const fact = new Set(); const porCol = {};
  rutas.forEach(r => S.pedidos.filter(p => p.ruta_id === r.id && (!solo || solo.has(p.id))).forEach(p => {
    facs.add(p.id); fact.add(mdFac(p));
    S.lineas.filter(l => l.pedido_id === p.id).forEach(l => {
      const k = mdSku(l.sku); if (!k) return; const q = +l.cantidad_cajas || 0; const c = clave(r);
      const x = m.get(k) || { sku: k, total: 0, por: {}, facturas: new Set() };
      x.total += q; x.por[c] = (x.por[c] || 0) + q; x.facturas.add(mdFac(p)); m.set(k, x);
      porCol[c] = (porCol[c] || 0) + q;
    });
  }));
  const art = sku => S.articulos.find(a => mdSku(a.sku) === sku) || {};
  const filas = [...m.values()].map(x => Object.assign(x, { a: art(x.sku) }))
    .sort((x, y) => (x.a.nombre || x.sku || '').localeCompare(y.a.nombre || y.sku || '', 'es', { sensitivity: 'base' }) || x.sku.localeCompare(y.sku));   // 11-dic (Miguel): artículos en orden alfabético
  return { filas, total: filas.reduce((s, x) => s + x.total, 0), paquetes: facs.size, facturas: fact.size, porCol };
}
const mdMarcados = () => mdCamiones(MD.fecha).filter(c => !MD.excl.has(c.id));
/* Anchos fijos en % para que la tabla impresa no se descuadre: cada número es una columna; null = la descripción, que se queda con lo que sobra. */
function mdColgroup(anchos) {
  const resto = Math.max(16, 100 - anchos.reduce((t, x) => t + (x || 0), 0));
  return '<colgroup>' + anchos.map(x => `<col style="width:${(x == null ? resto : x).toFixed(1)}%">`).join('') + '</colgroup>';
}
/* Fecha de entrega legible en el encabezado impreso: «viernes, 28 de noviembre de 2026 (2026-11-28)». */
const mdFechaTxt = f => f ? fechaLarga(f) : '—';   // 8-dic: dd/mm/aaaa
// 7-dic (Miguel): monto en dólares que carga el camión (con ITBMS); alc = solo esas facturas (manifiesto adicional)
const mdValor = (c, alc = null) => S.pedidos.filter(p => c.rutas.some(r => r.id === p.ruta_id) && (!alc || alc.has(p.id))).reduce((t, p) => t + (+p.valor || 0), 0);
const mdUsd = v => '$' + fmt(v);
const mdConductores = c => [...new Set(c.rutas.map(r => r.conductor).filter(Boolean))].join(', ');
const mdAyudantes = c => [...new Set(c.rutas.map(r => r.ayudante).filter(Boolean))].join(', ');

// ===================== PANTALLA =====================
function renderManifDia() {
  const sel = $('md-fecha'); if (!sel) return;
  const fechas = mdFechas();
  if (!MD.fecha || !fechas.includes(MD.fecha)) MD.fecha = fechas.includes(hoy()) ? hoy() : (fechas[0] || '');
  sel.innerHTML = fechas.length ? fechas.map(f => `<option value="${f}">${fmtFecha(f)}${f === hoy() ? ' (hoy)' : ''}</option>`).join('') : '<option value="">Sin rutas publicadas</option>';
  sel.value = MD.fecha;
  const cams = mdCamiones(MD.fecha);
  MD.libVistos = MD.libVistos || new Set(); cams.filter(c => mdLiberado(c) && !MD.libVistos.has(MD.fecha + c.id)).forEach(c => { MD.libVistos.add(MD.fecha + c.id); MD.excl.add(c.id); });
  if (!cams.length) { $('md-cams').innerHTML = '<div class="empty">Aprueba y publica las rutas en Planificación para generar el manifiesto del día.</div>'; $('md-total').innerHTML = ''; return; }
  const filasCam = cams.map(c => { const k = mdConsolidar(c.rutas, r => r.id); return `<tr>
    <td><input type="checkbox" data-mdcam="${c.id}" ${MD.excl.has(c.id) ? '' : 'checked'}></td>
    <td class="code"><b>${esc(c.v.placa || '—')}</b><br><span class="mini">${esc(c.v.nombre || '')}</span></td>
    <td>${esc(mdConductores(c) || '—')}</td>
    <td>${c.rutas.map(r => `<span class="swatch" style="background:${rutaColor(r)}"></span>${esc(r.codigo)} <span class="mini">${esc(zona(r.zona_codigo).nombre || '')}</span>${r.estado === 'liberada' ? ' <span class="pill p-vio">Liberado</span>' : ''}`).join('<br>')}</td>
    <td class="num">${k.paquetes}</td><td class="num">${k.facturas}</td><td class="num">${k.filas.length}</td><td class="num"><b>${mdN(k.total)}</b></td><td class="num"><b>${mdUsd(mdValor(c))}</b></td>
    <td>${mdArmadorCelda(c)}</td>
    <td><button class="btn sec sm" data-mdprint="${c.id}">Imprimir</button></td></tr>`; }).join('');
  $('md-cams').innerHTML = `<div class="tw"><table><thead><tr><th><input type="checkbox" id="md-all" ${cams.every(c => !MD.excl.has(c.id)) ? 'checked' : ''} title="Marcar todos"></th><th>Camión</th><th>Conductor</th><th>Rutas / viajes</th><th class="num">Paquetes</th><th class="num">Facturas</th><th class="num">SKUs</th><th class="num">Cantidad</th><th class="num" title="Con ITBMS">Monto $</th><th>Armador (bodega)</th><th></th></tr></thead><tbody>${filasCam}</tbody></table></div>`;
  const marc = mdMarcados(); const T = mdConsolidar(marc.flatMap(c => c.rutas), r => r.vehiculo_id);
  $('md-total').innerHTML = marc.length ? `<h3 style="margin:14px 0 6px">Total del día · ${marc.length} camión(es) · ${T.filas.length} SKUs · ${mdN(T.total)} unidades · ${T.paquetes} paquetes · ${T.facturas} facturas</h3>
    <div class="tw"><table><thead><tr><th>Ubicación</th><th>SKU</th><th>Artículo</th>${marc.map(c => `<th class="num">${esc(c.v.placa || '')}</th>`).join('')}<th class="num">Total</th></tr></thead>
    <tbody>${T.filas.map(x => `<tr><td class="code">${esc(x.a.ubicacion || '')}</td><td class="code">${esc(x.sku)}</td><td>${esc(x.a.nombre || 'Artículo no encontrado en el catálogo')}</td>${marc.map(c => `<td class="num">${x.por[c.id] ? mdN(x.por[c.id]) : '<span class="mini">·</span>'}</td>`).join('')}<td class="num"><b>${mdN(x.total)}</b></td></tr>`).join('')}</tbody>
    <tfoot><tr><td colspan="3"><b>Total</b></td>${marc.map(c => `<td class="num"><b>${mdN(T.porCol[c.id] || 0)}</b></td>`).join('')}<td class="num"><b>${mdN(T.total)}</b></td></tr></tfoot></table></div>`
    : '<div class="empty">Marca al menos un camión.</div>';
  document.querySelectorAll('[data-mdcam]').forEach(x => x.onchange = () => { x.checked ? MD.excl.delete(x.dataset.mdcam) : MD.excl.add(x.dataset.mdcam); renderManifDia(); });
  document.querySelectorAll('[data-mdprint]').forEach(x => x.onclick = () => mdImprimir([cams.find(c => c.id === x.dataset.mdprint)], false));
  const all = $('md-all'); if (all) all.onchange = () => { cams.forEach(c => all.checked ? MD.excl.delete(c.id) : MD.excl.add(c.id)); renderManifDia(); };
  document.querySelectorAll('[data-mdarm]').forEach(x => x.onchange = () => mdAsignarArmador(cams.find(c => c.id === x.dataset.mdarm), x.value));
  document.querySelectorAll('[data-mdarmar]').forEach(x => x.onclick = () => { const c = cams.find(c => c.id === x.dataset.mdarmar); mdArmar(c, MD.arm[c.id]); });
  const adicDe = id => { for (const c of cams) { const a = mdAdics(c).find(x => x.id === id); if (a) return [c, a]; } return []; };
  document.querySelectorAll('[data-mdadic]').forEach(x => x.onclick = () => { const [c, a] = adicDe(x.dataset.mdadic); if (c) mdArmar(c, a); });
  document.querySelectorAll('[data-mdadicprint]').forEach(x => x.onclick = () => { const [c, a] = adicDe(x.dataset.mdadicprint); if (c) { mdPrint(mdHtmlCamion(c, a)); DB.audit('manifiestos', 'impresion', `Manifiesto adicional #${a.numero} ${fmtFecha(MD.fecha)} · ${c.v.placa}`, ACTOR, false, c.id); } });
  document.querySelectorAll('[data-mdnuevoadic]').forEach(x => x.onclick = () => mdNuevoAdicional(cams.find(c => c.id === x.dataset.mdnuevoadic)));
  if (MD.armFecha !== MD.fecha) mdCargarArmados();
}
// ===================== ARMADO DEL MANIFIESTO POR CAMIÓN (I1, 20-nov) =====================
/* Cada manifiesto de camión se asigna a un auxiliar de bodega responsable de sacarlo (no camina factura por factura).
   El armador marca en el sistema lo sacado por SKU (o lo escanea) y lo da por terminado; las diferencias llevan nota. */
MD.arm = {}; MD.adic = {}; MD.armFecha = null;
async function mdCargarArmados() {
  const f = MD.fecha; MD.armFecha = f;
  try { const L = await DB.all('armados', { fecha: f }); MD.arm = {}; MD.adic = {};
    L.forEach(a => { if ((+a.numero || 1) === 1) MD.arm[a.vehiculo_id] = a; else (MD.adic[a.vehiculo_id] = MD.adic[a.vehiculo_id] || []).push(a); });
    Object.values(MD.adic).forEach(x => x.sort((a, b) => a.numero - b.numero)); } catch (e) { MD.arm = {}; MD.adic = {}; }
  if (MD.fecha === f && S.view === 'manif') renderManifDia();
}
/* 3-dic-2026 (reunión): el manifiesto de un camión no se reabre. Cuando su armado empieza, queda fijo con las facturas que
   tenía (armados.pedidos). Una factura que entra después a ese camión va en un MANIFIESTO ADICIONAL (armados.numero ≥ 2)
   con su propio armador responsable, para que cada uno responda solo por lo que sacó. Mientras el armado no empieza,
   lo nuevo entra en el principal (nadie ha sacado nada todavía). Quitar una factura sí se permite en cualquier momento. */
const mdPedCam = c => new Set(S.pedidos.filter(p => c.rutas.some(r => r.id === p.ruta_id)).map(p => p.id));
const mdAdics = c => MD.adic[c.id] || [];
function mdAlcance(c, a) {
  const todos = mdPedCam(c);
  if (a && Array.isArray(a.pedidos)) return new Set(a.pedidos.filter(id => todos.has(id)));
  const enAdic = new Set(mdAdics(c).flatMap(x => x.pedidos || [])); const post = mdPostLib(c);
  return new Set([...todos].filter(id => !enAdic.has(id) && !post.has(id)));
}
function mdSinManifiesto(c) {
  const a = MD.arm[c.id];
  if (!a || !Array.isArray(a.pedidos)) { if (!mdLiberado(c)) return []; const enAdic = new Set(mdAdics(c).flatMap(x => x.pedidos || [])); const post = mdPostLib(c); return S.pedidos.filter(p => post.has(p.id) && !enAdic.has(p.id)); }
  const cubiertos = new Set([...(a.pedidos || []), ...mdAdics(c).flatMap(x => x.pedidos || [])]);
  return S.pedidos.filter(p => c.rutas.some(r => r.id === p.ruta_id) && !cubiertos.has(p.id));
}
const mdArmadores = () => S.personas.filter(p => ['bodega', 'encargado_bodega'].includes(p.rol) && p.activo !== false).map(p => p.nombre).sort((a, b) => a.localeCompare(b));
const mdPuedeArmar = () => puede('manifiesto.cargar') || puede('planificar');
const MD_EST = { asignado: ['Asignado', 'p-info'], en_proceso: ['Armando', 'p-warn'], terminado: ['Terminado', 'p-ok'] };
const mdSacado = a => Object.values(a.sacado || {}).reduce((s, x) => s + (+x || 0), 0);
function mdArmadorCelda(c) {
  const a = MD.arm[c.id]; const ed = mdPuedeArmar();
  const k = mdConsolidar(c.rutas, r => r.id, mdAlcance(c, a));
  const lib = mdLiberado(c);
  const sel = lib ? `<span class="pill p-vio">Liberado · ya cargado</span>${a ? `<br><span class="mini">Principal: ${esc(a.armador)}</span>` : ''}` : ed && (!a || a.estado !== 'terminado') ? `<select data-mdarm="${c.id}" style="max-width:170px"><option value="">— Asignar —</option>${mdArmadores().map(n => `<option ${a && a.armador === n ? 'selected' : ''}>${esc(n)}</option>`).join('')}</select>` : `<b>${esc(a ? a.armador : '—')}</b>`;
  let h = `${sel}${a && !lib ? `<br><span class="pill ${(MD_EST[a.estado] || [])[1] || 'p-mut'}">${(MD_EST[a.estado] || [a.estado])[0]}</span> <span class="mini">${mdN(mdSacado(a))}/${mdN(k.total)}</span> ${ed ? `<button class="btn sec xs" data-mdarmar="${c.id}">${a.estado === 'terminado' ? 'Ver' : 'Armar'}</button>` : ''}` : ''}`;
  for (const x of mdAdics(c)) { const kx = mdConsolidar(c.rutas, r => r.id, mdAlcance(c, x));
    h += `<div style="margin-top:6px;padding-top:6px;border-top:1px dashed var(--line,#e2e8f0)"><span class="mini"><b>Adicional #${x.numero}</b> · ${esc(x.armador)} · ${kx.facturas} fact.</span><br><span class="pill ${(MD_EST[x.estado] || [])[1] || 'p-mut'}">${(MD_EST[x.estado] || [x.estado])[0]}</span> <span class="mini">${mdN(mdSacado(x))}/${mdN(kx.total)}</span> ${ed ? `<button class="btn sec xs" data-mdadic="${x.id}">${x.estado === 'terminado' ? 'Ver' : 'Armar'}</button>` : ''} <button class="btn sec xs" data-mdadicprint="${x.id}">Imprimir</button></div>`; }
  const nuevas = mdSinManifiesto(c);
  if (nuevas.length) h += `<div class="note warn" style="margin-top:6px">${nuevas.length === 1 ? '1 factura nueva' : nuevas.length + ' facturas nuevas'} sin manifiesto (${nuevas.map(p => esc(p.numero_factura || p.numero_so)).join(', ')})${ed ? `<br><button class="btn xs" data-mdnuevoadic="${c.id}" style="margin-top:4px">Crear manifiesto adicional</button>` : ''}</div>`;
  return h;
}
async function mdAsignarArmador(c, nombre) {
  if (!mdPuedeArmar()) return toast('Asignar armadores requiere el permiso de manifiesto o planificación');
  const a = MD.arm[c.id];
  try {
    if (!nombre && a) { if (a.estado !== 'asignado') return toast('Ya empezó el armado: no se puede quitar el armador'); await DB.update('armados', { id: a.id }, { armador: '(sin asignar)', updated_at: new Date().toISOString() }); }
    else if (a) { await DB.update('armados', { id: a.id }, { armador: nombre, asignado_por: ACTOR, updated_at: new Date().toISOString() }); }
    else if (nombre) await DB.insert('armados', [{ id: DB.uuid(), fecha: MD.fecha, vehiculo_id: c.id, numero: 1, armador: nombre, asignado_por: ACTOR, estado: 'asignado', sacado: {}, created_at: new Date().toISOString(), updated_at: new Date().toISOString() }]);
    await DB.audit('armados', 'armador_asignado', `${fmtFecha(MD.fecha)} · ${c.v.placa}: ${nombre || 'sin armador'}`, ACTOR, false, c.id);
  } catch (e) { return toast('No se pudo asignar: ' + (e.message || e)); }
  toast(nombre ? `${c.v.placa}: arma ${nombre}` : 'Armador quitado'); MD.armFecha = null; mdCargarArmados();
}
function mdArmar(c, a) {
  if (!a) return toast('Asigna primero el armador');
  const adic = (+a.numero || 1) > 1; const alc = mdAlcance(c, a);
  const K = mdConsolidar(c.rutas, r => r.id, alc); const sac = Object.assign({}, a.sacado || {}); const fin = a.estado === 'terminado';
  const facsTxt = S.pedidos.filter(p => alc.has(p.id)).map(p => esc(p.numero_factura || p.numero_so)).join(', ');
  modal(`<div class="hd"><div><h2>${adic ? `Manifiesto adicional #${a.numero}` : 'Armado'} · ${esc(c.v.placa || '')} <span class="mini">${esc(c.v.nombre || '')}</span></h2>${adic ? `<div class="mini">Facturas: <b>${facsTxt}</b></div>` : ''}<div class="mini">Armador: <b>${esc(a.armador)}</b> · ${esc(fmtFecha(MD.fecha))} · ${K.filas.length} SKUs · ${mdN(K.total)} unidades · ${c.rutas.map(r => esc(r.codigo)).join(', ')}</div></div></div>
    ${fin ? '' : `<div class="row" style="margin-bottom:8px"><input id="ma-scan" placeholder="Escanear código de barras o SKU (Enter): marca sacado el total" style="flex:1;font-family:var(--mono)"><button class="btn sec sm" id="ma-cam" type="button">📷 Cámara</button></div><div id="ma-cambox"></div>`}
    ${fin ? '' : '<div class="row" style="margin-bottom:6px;gap:6px"><button class="btn sec xs" id="ma-todo" type="button">✓ Marcar todo sacado</button><button class="btn sec xs" id="ma-cero" type="button">Desmarcar todo</button><span class="mini">Luego corrige solo lo que no cuadre.</span></div>'}
    <div class="tw" style="max-height:50vh;overflow:auto"><table class="vtab"><thead><tr><th>Ubic.</th><th>Artículo</th><th class="num">Manifiesto</th><th class="num">Sacado</th><th></th></tr></thead><tbody id="ma-tb"></tbody></table></div>
    <label class="f" style="margin-top:8px">Nota (obligatoria si al terminar algo no cuadra)<input id="ma-nota" value="${esc(a.nota || '')}" ${fin ? 'disabled' : ''}></label>
    <div id="ma-msg" class="note" style="margin-top:8px"></div><div class="form-err" id="ma-err" hidden></div>
    <div class="row" style="justify-content:flex-end;margin-top:12px"><button class="btn sec" id="ma-x">Cerrar</button>${fin ? '' : '<button class="btn sec" id="ma-save">Guardar avance</button><button class="btn" id="ma-fin">Terminar armado</button>'}</div>`);
  $('modal-body').classList.add('wide');
  const draw = () => {
    $('ma-tb').innerHTML = K.filas.map((x, i) => { const v = +(sac[x.sku] || 0); const st = v === x.total ? 'okl' : v > x.total ? 'dif' : ''; return `<tr class="${st}"><td class="code">${esc(x.a.ubicacion || '')}</td><td><b>${esc(x.a.nombre || x.sku)}</b><br><span class="mini code">${esc(x.sku)} · ${esc(x.a.codigo_barras || '')}</span></td><td class="num"><b>${mdN(x.total)}</b></td><td class="num"><input type="number" min="0" step="1" data-ma="${i}" value="${v}" ${fin ? 'disabled' : ''}></td><td>${fin ? '' : `<button class="btn sec xs" data-maok="${i}">✓ todo</button>`}</td></tr>`; }).join('');
    $('ma-tb').querySelectorAll('[data-ma]').forEach(inp => inp.onchange = () => { sac[K.filas[+inp.dataset.ma].sku] = Math.max(0, Math.round(+inp.value) || 0); draw(); });
    $('ma-tb').querySelectorAll('[data-maok]').forEach(b => b.onclick = () => { const x = K.filas[+b.dataset.maok]; sac[x.sku] = x.total; draw(); });
    const hechos = K.filas.filter(x => +(sac[x.sku] || 0) === x.total).length; const tot = K.filas.reduce((s2, x) => s2 + Math.min(+(sac[x.sku] || 0), x.total), 0);
    $('ma-msg').innerHTML = `${hechos}/${K.filas.length} SKUs completos · ${mdN(tot)}/${mdN(K.total)} unidades sacadas${fin ? ` · <b>terminado ${a.fin_at ? fmtFechaHora(a.fin_at) : ''}</b>` : ''}`;
  };
  draw();
  if ($('ma-todo')) $('ma-todo').onclick = () => { K.filas.forEach(x => { sac[x.sku] = x.total; }); draw(); toast(`Marcados ${K.filas.length} SKUs con la cantidad del manifiesto`); };
  if ($('ma-cero')) $('ma-cero').onclick = () => { K.filas.forEach(x => { sac[x.sku] = 0; }); draw(); };
  const marcar = v => { v = String(v || '').trim(); if (!v) return; const x = K.filas.find(f => codigoIgual({ sku: f.sku, codigo_barras: f.a.codigo_barras }, v)); if (!x) return toast(`${v} no va en este camión`); sac[x.sku] = x.total; toast(`✔ ${x.a.nombre || x.sku}: ${x.total}`); draw(); };
  if ($('ma-scan')) $('ma-scan').onkeydown = e => { if (e.key !== 'Enter') return; const v = e.target.value; e.target.value = ''; marcar(v); };
  if ($('ma-cam')) $('ma-cam').onclick = () => Camara.activa() ? Camara.cerrar() : Camara.abrir(marcar, 'ma-cambox');
  $('ma-x').onclick = () => { Camara.cerrar(); $('modal-body').classList.remove('wide'); closeModal(); };
  const guardar = async terminar => {
    if (!mdPuedeArmar()) return toast('Sin permiso');
    const dif = K.filas.filter(x => +(sac[x.sku] || 0) !== x.total); const nota = $('ma-nota').value.trim();
    if (terminar && dif.length && nota.length < 3) return formError('ma-err', `${dif.length} SKU(s) no cuadran con el manifiesto: escribe la nota.`, 'ma-nota');
    const now = new Date().toISOString(); const patch = { sacado: sac, nota: nota || null, updated_at: now, estado: terminar ? 'terminado' : 'en_proceso' };
    if (!a.inicio_at) patch.inicio_at = now; if (terminar) patch.fin_at = now;
    if (!Array.isArray(a.pedidos)) patch.pedidos = [...alc];   // al empezar el armado, el manifiesto queda fijo con estas facturas
    try { await DB.update('armados', { id: a.id }, patch); if (terminar) await DB.audit('armados', 'armado_terminado', `${fmtFecha(MD.fecha)} · ${c.v.placa}${adic ? ' · adicional #' + a.numero : ''}: armó ${a.armador}${dif.length ? ' · ' + dif.length + ' SKU con diferencia: ' + nota : ' · completo'}`, ACTOR, false, c.id); }
    catch (e) { return formError('ma-err', 'No se pudo guardar: ' + (e.message || e)); }
    Camara.cerrar(); $('modal-body').classList.remove('wide'); closeModal(); toast(terminar ? 'Armado terminado' : 'Avance guardado'); MD.armFecha = null; mdCargarArmados();
  };
  if ($('ma-save')) $('ma-save').onclick = () => guardar(false); if ($('ma-fin')) $('ma-fin').onclick = () => guardar(true);
}

function mdNuevoAdicional(c) {
  if (!mdPuedeArmar()) return toast('Requiere el permiso de manifiesto o planificación');
  const nuevas = mdSinManifiesto(c); if (!nuevas.length) return toast('Este camión no tiene facturas nuevas sin manifiesto');
  const n = Math.max(1, ...mdAdics(c).map(x => +x.numero || 1)) + 1; const principal = MD.arm[c.id] || {};
  modal(`<h2>Manifiesto adicional #${n} · ${esc(c.v.placa || '')}</h2><p class="mini" style="margin-top:0">${mdLiberado(c) ? 'Este camión ya fue liberado: su manifiesto principal ya se cargó y no se reabre.' : `El manifiesto de este camión ya está en armado (${esc(principal.armador || '')}).`} Las facturas nuevas se sacan en un manifiesto aparte, con su propio responsable: cada armador responde solo por lo que sacó.</p>
    <div class="stack" style="gap:4px">${nuevas.map(p => { const cl = cli(p.cliente_id) || {}; return `<label class="mini"><input type="checkbox" data-adp="${p.id}" checked> <b>${esc(p.numero_factura || p.numero_so)}</b> · ${esc(cl.nombre || '')} · ${mdN(S.lineas.filter(l => l.pedido_id === p.id).reduce((s, l) => s + (+l.cantidad_cajas || 0), 0))} uds</label>`; }).join('')}</div>
    <label class="f" style="margin-top:10px">Armador responsable *<select id="ad-arm"><option value="">— Elegir —</option>${mdArmadores().map(x => `<option>${esc(x)}</option>`).join('')}</select></label>
    <div class="form-err" id="ad-err" hidden></div>
    <div class="row" style="justify-content:flex-end;margin-top:12px;gap:8px"><button class="btn sec" data-accion="cerrar">Cancelar</button><button class="btn sec" id="ad-ok">Crear</button><button class="btn" id="ad-okp">Crear e imprimir</button></div>`);
  const crear = async imprimir => {
    const ids = [...document.querySelectorAll('[data-adp]:checked')].map(x => x.dataset.adp); const arm = $('ad-arm').value;
    if (!ids.length) return formError('ad-err', 'Marca al menos una factura.'); if (!arm) return formError('ad-err', 'Elige el armador responsable.', 'ad-arm');
    const now = new Date().toISOString(); const row = { id: DB.uuid(), fecha: MD.fecha, vehiculo_id: c.id, numero: n, pedidos: ids, armador: arm, asignado_por: ACTOR, estado: 'asignado', sacado: {}, created_at: now, updated_at: now };
    try { await DB.insert('armados', [row]);
      await DB.audit('armados', 'manifiesto_adicional', `${fmtFecha(MD.fecha)} · ${c.v.placa}: adicional #${n} con ${ids.length} factura(s) (${S.pedidos.filter(p => ids.includes(p.id)).map(p => p.numero_factura || p.numero_so).join(', ')}) · arma ${arm}`, ACTOR, false, c.id);
    } catch (e) { return formError('ad-err', 'No se pudo crear: ' + (e.message || e)); }
    closeModal(); toast(`Manifiesto adicional #${n} · arma ${arm}`);
    if (imprimir) mdPrint(mdHtmlCamion(c, row));
    MD.armFecha = null; mdCargarArmados();
  };
  $('ad-ok').onclick = () => crear(false); $('ad-okp').onclick = () => crear(true);
}
/* Aviso desde Planificación / Excepciones: una factura entró a un camión cuyo armado ya empezó → hace falta manifiesto adicional. */
async function mdAvisarAdicional(rutaId, factura) {
  try { const r = S.rutas.find(x => x.id === rutaId); if (!r || !r.vehiculo_id || !r.fecha) return;
    const a = (await DB.all('armados', { fecha: r.fecha, vehiculo_id: r.vehiculo_id })).find(x => (+x.numero || 1) === 1);
    const lib = r.estado === 'liberada'; if (!lib && (!a || a.estado === 'asignado')) return; const v = veh(r.vehiculo_id) || {};
    if (lib) return void await DB.alerta('cambios', 'media', `${v.placa || r.codigo}: ${factura} se agregó con el camión ya liberado`, `Crea el manifiesto adicional en «Manifiesto del día» (${fmtFecha(r.fecha)}) para ${factura}, con su armador responsable.`, 'ruta', 'Encargado de bodega');
    await DB.alerta('cambios', 'media', `${v.placa || r.codigo}: ${factura} entró con el armado ya empezado`, `El manifiesto de ${a.armador} no se reabre: crea un manifiesto adicional en «Manifiesto del día» para ${factura}.`, 'ruta', 'Encargado de bodega');
  } catch (e) { console.warn('aviso de manifiesto adicional', e); }
}

// ===================== IMPRESIÓN =====================
/* Todo el manifiesto del día sale en horizontal (sin «páginas con nombre»: en Chrome generaban una primera página en blanco). */
function mdPrint(html) {
  let st = document.getElementById('md-page'); if (!st) { st = document.createElement('style'); st.id = 'md-page'; document.head.appendChild(st); }
  st.textContent = '@media print{@page{size:letter landscape;margin:10mm}@page vert{size:letter portrait;margin:10mm}.pp.md.cam{page:vert}}.pp.md.cam tbody tr:nth-child(even) td{background:#E5E7EB;-webkit-print-color-adjust:exact;print-color-adjust:exact}.pp.md.cam tbody tr:nth-child(odd) td{background:#fff}';   // 11-dic: filas alternas gris claro / blanco   // 11-dic (Miguel): el manifiesto por camión sale vertical
  const fin = () => { st.textContent = ''; window.removeEventListener('afterprint', fin); }; window.addEventListener('afterprint', fin);
  imprimir(html);
}
const mdConUbic = filas => filas.some(x => x.a.ubicacion);
function mdHtmlTotal(cams) {
  const T = mdConsolidar(cams.flatMap(c => c.rutas), r => r.vehiculo_id); const n = cams.length;
  const wc = Math.min(8, 42 / Math.max(n, 1)); const U = mdConUbic(T.filas); // columna por camión; Ubic. solo si algún artículo la tiene
  return `<div class="pp md tot"><div class="band" style="background:#0F172A"><div><div class="big">Manifiesto total</div>${esc(fmtFecha(MD.fecha))} · ${n} camión(es)</div><div style="text-align:right"><div class="big">${mdN(T.total)}</div>${T.filas.length} SKUs · ${T.paquetes} paquetes · ${T.facturas} facturas · ${mdUsd(cams.reduce((t, c) => t + mdValor(c), 0))}</div></div>
   <div class="meta"><b>Fecha de entrega</b><span style="grid-column:2/-1"><b>${esc(mdFechaTxt(MD.fecha))}</b></span><b>Camiones</b><span style="grid-column:2/-1">${cams.map(c => `<b>${esc(c.v.placa || '')}</b> · ${esc(mdConductores(c) || 'sin conductor')} · ${mdUsd(mdValor(c))} (${c.rutas.map(r => esc(r.codigo)).join(', ')})`).join('<br>')}</span></div>
   <table>${mdColgroup([...(U ? [5] : []), 13, null, ...cams.map(() => wc), 7, 6.5])}<thead><tr>${U ? '<th>Ubic.</th>' : ''}<th>SKU</th><th>Artículo</th>${cams.map(c => `<th class="n pl">${esc(c.v.placa || '')}<br><span style="font-weight:400;font-size:7pt">${esc((mdConductores(c) || '').split(' ')[0])}</span></th>`).join('')}<th class="n">Total</th><th>Sacado</th></tr></thead>
   <tbody>${T.filas.map(x => `<tr>${U ? `<td>${esc(x.a.ubicacion || '')}</td>` : ''}<td class="nw">${esc(x.sku)}</td><td>${esc(x.a.nombre || '')}</td>${cams.map(c => `<td class="n">${x.por[c.id] ? mdN(x.por[c.id]) : ''}</td>`).join('')}<td class="n"><b>${mdN(x.total)}</b></td><td class="ck"><span class="chk"></span></td></tr>`).join('')}</tbody>
   <tfoot><tr><td colspan="${U ? 3 : 2}">Total</td>${cams.map(c => `<td class="n">${mdN(T.porCol[c.id] || 0)}</td>`).join('')}<td class="n">${mdN(T.total)}</td><td></td></tr><tr><td colspan="${U ? 3 : 2}">Monto $ (con ITBMS)</td>${cams.map(c => `<td class="n">${mdUsd(mdValor(c))}</td>`).join('')}<td class="n">${mdUsd(cams.reduce((t, c) => t + mdValor(c), 0))}</td><td></td></tr></tfoot></table>
   <div class="firmas"><div>Preparó (bodega)</div><div>Jefe de bodega</div><div>Hora</div></div></div>`;
}
function mdHtmlCamion(c, a = null) {
  const arm = a || MD.arm[c.id]; const adic = a && (+a.numero || 1) > 1; const alc = mdAlcance(c, arm);
  const hayAdic = adic || mdAdics(c).length > 0;
  const K = mdConsolidar(c.rutas, r => r.id, alc); const varios = c.rutas.length > 1; const U = mdConUbic(K.filas);
  const col = varios ? '#0F172A' : rutaColor(c.rutas[0]); const txt = !varios && claro(col) ? 'color:#000' : '';
  const facsRuta = r => S.pedidos.filter(p => p.ruta_id === r.id && alc.has(p.id)).map(mdEtq).filter(Boolean);
  // 9-dic (Miguel): al pie, solo cliente y factura, en 4 columnas, en el orden de entrega
  const seqDe = (r, p) => { const s = S.paradas.find(x => x.ruta_id === r.id && x.pedido_id === p.id); return s ? +s.secuencia : 9999; };
  const cliFacsRuta = r => S.pedidos.filter(p => p.ruta_id === r.id && alc.has(p.id)).sort((a, b) => seqDe(r, a) - seqDe(r, b))
    .map(p => ({ cli: (cli(p.cliente_id) || {}).nombre || '—', fac: p.numero_factura || mdFac(p) || p.numero_so || '' }));
  // 11-dic (Miguel): todo el encabezado en la franja de color (con ruta y armador), sin montos ni bloque aparte
  const rutasTxt = c.rutas.map(r => `${esc(r.codigo)} ${esc(r.color_nombre || zona(r.zona_codigo).nombre || '')} (${facsRuta(r).length} paq.)`).join(' · ');
  return `<div class="pp md cam"><div class="band" style="background:${col};${txt}"><div><div class="big">${esc(c.v.placa || '—')}</div>${adic ? `MANIFIESTO ADICIONAL #${a.numero}` : hayAdic ? 'Manifiesto principal' : 'Manifiesto por camión'} · Entrega <b>${esc(mdFechaTxt(MD.fecha))}</b> · ${esc(c.v.nombre || '')}<br>${varios ? 'Rutas' : 'Ruta'}: <b>${rutasTxt}</b></div><div style="text-align:right"><div class="big">${mdN(K.total)}</div>${K.filas.length} SKUs · ${K.paquetes} paquetes · ${K.facturas} facturas · ${c.rutas.length} ${varios ? 'viajes' : 'viaje'}<br>Conductor: <b>${esc(mdConductores(c) || 'sin conductor')}</b> · Armador: <b>${esc((arm || {}).armador || '—')}</b></div></div>
   <table>${mdColgroup([...(U ? [6] : []), null, ...(varios ? c.rutas.map(() => Math.min(8, 30 / c.rutas.length)) : []), 8, 7])}<thead><tr>${U ? '<th>Ubic.</th>' : ''}<th>Artículo</th>${varios ? c.rutas.map(r => `<th class="n">${esc(r.codigo)}</th>`).join('') : ''}<th class="n">Total</th><th>Sacado</th></tr></thead>
   <tbody>${K.filas.map(x => `<tr>${U ? `<td>${esc(x.a.ubicacion || '')}</td>` : ''}<td>${esc(x.a.nombre || x.sku || '')}</td>${varios ? c.rutas.map(r => `<td class="n">${x.por[r.id] ? mdN(x.por[r.id]) : ''}</td>`).join('') : ''}<td class="n"><b>${mdN(x.total)}</b></td><td class="ck"><span class="chk"></span></td></tr>`).join('')}</tbody>
   <tfoot><tr><td colspan="${U ? 2 : 1}">Total</td>${varios ? c.rutas.map(r => `<td class="n">${mdN(K.porCol[r.id] || 0)}</td>`).join('') : ''}<td class="n">${mdN(K.total)}</td><td></td></tr></tfoot></table>
   <div class="facs"><b>Paquetes (factura):</b>${c.rutas.map(r => `${varios ? `<div class="facs-r">${esc(r.codigo)}</div>` : ''}<div class="facs-g">${cliFacsRuta(r).map(x => `<div><b>${esc(x.cli)}</b><br>${esc(x.fac)}</div>`).join('')}</div>`).join('')}</div>
   <div class="firmas"><div>Preparó (bodega)</div><div>Conductor</div><div>Verificador</div></div></div>`;
}
function mdImprimir(cams, conTotal) {
  cams = (cams || []).filter(Boolean); if (!cams.length) return toast('Marca al menos un camión');
  mdPrint((conTotal ? mdHtmlTotal(cams) : '') + cams.map(c => mdHtmlCamion(c) + mdAdics(c).map(a => mdHtmlCamion(c, a)).join('')).join(''));
  DB.audit('manifiestos', 'impresion', `Manifiesto del día ${fmtFecha(MD.fecha)}: ${conTotal ? 'total + ' : ''}${cams.map(c => c.v.placa).join(', ')}`, ACTOR, false);
}
// ===================== DETALLE POR CLIENTE Y FACTURA (impresión) =====================
/* Filas de entrega de una ruta, agrupadas por cliente en orden de entrega (igual que la pantalla «Detalle por cliente y factura»). */
function mdDetalleFilas(r) {
  const stops = S.paradas.filter(p => p.ruta_id === r.id && p.tipo === 'entrega').sort((a, b) => a.secuencia - b.secuencia); const byC = {};
  stops.forEach(s => { const p = S.pedidos.find(x => x.id === s.pedido_id); if (!p) return; const c = cli(s.cliente_id) || {}; const k = c.id || s.cliente_id;
    const o = byC[k] = byC[k] || { c, seq: s.secuencia, eta: s.eta, dir: (dst(p).direccion || c.direccion || ''), facs: [], cant: 0, valor: 0 };
    o.facs.push({ n: mdEtq(p), v: +p.valor || 0 }); o.cant += +p.cajas || 0; o.valor += +p.valor || 0; if (s.secuencia < o.seq) { o.seq = s.secuencia; o.eta = s.eta; } });
  return Object.values(byC).sort((a, b) => a.seq - b.seq);
}
function mdHtmlDetalleTabla(r) {
  const det = mdDetalleFilas(r); const tot = det.reduce((t, d) => ({ cant: t.cant + d.cant, valor: t.valor + d.valor, f: t.f + d.facs.length }), { cant: 0, valor: 0, f: 0 });
  return `<table>${mdColgroup([5, 5, 16, null, 19, 6, 8, 10, 12])}<thead><tr><th class="n">Carg.</th><th class="n">Entr.</th><th>Cliente</th><th>Dirección de entrega</th><th>Paquete · factura</th><th class="n">Cant.</th><th class="n">Valor B/.</th><th>Observaciones</th><th>Recibido</th></tr></thead>
   <tbody>${det.map((d, i) => `<tr><td class="n">${det.length - i}</td><td class="n"><b>${i + 1}</b>${d.eta ? `<br><span style="font-size:8pt">${esc(d.eta)}</span>` : ''}</td><td><b>${esc(d.c.nombre || '')}</b>${d.c.telefono ? `<br><span style="font-size:8.5pt">${esc(d.c.telefono)}</span>` : ''}</td><td style="font-size:9pt">${esc(String(d.dir).slice(0, 160))}</td><td class="nw">${d.facs.map(f => `${esc(f.n)}${d.facs.length > 1 ? ` <span style="font-size:8pt">(${fmt(f.v)})</span>` : ''}`).join('<br>')}</td><td class="n">${mdN(d.cant)}</td><td class="n">${fmt(d.valor)}</td><td style="font-size:9pt">${d.facs.length > 1 ? d.facs.length + ' facturas · ' : ''}${d.c.ventana_inicio ? 'ventana ' + esc(d.c.ventana_inicio) + '–' + esc(d.c.ventana_fin) : ''}</td><td></td></tr>`).join('') || '<tr><td colspan="9">Sin entregas.</td></tr>'}</tbody>
   <tfoot><tr><td colspan="4">Total · ${det.length} clientes · ${tot.f} paquetes</td><td></td><td class="n">${mdN(tot.cant)}</td><td class="n">${fmt(tot.valor)}</td><td colspan="2"></td></tr></tfoot></table>`;
}
/* Una hoja por camión (todos sus viajes de la fecha) o por ruta suelta. */
function mdHtmlDetalle(rutas, titulo, sub) {
  const r0 = rutas[0]; const v = veh(r0.vehiculo_id) || {}; const varios = rutas.length > 1; const col = varios ? '#0F172A' : rutaColor(r0); const txt = !varios && claro(col) ? 'color:#000' : '';
  const nf = rutas.reduce((t, r) => t + S.pedidos.filter(p => p.ruta_id === r.id).length, 0);
  return `<div class="pp md"><div class="band" style="background:${col};${txt}"><div><div class="big">${esc(titulo)}</div>${esc(sub)}</div><div style="text-align:right"><div class="big">${nf}</div>paquetes · cargar en orden inverso</div></div>
   <div class="meta"><b>Camión</b><span>${esc(v.placa || '—')} ${esc(v.nombre || '')}</span><b>Conductor</b><span>${esc([...new Set(rutas.map(r => r.conductor).filter(Boolean))].join(', ') || '—')}${rutas.some(r => r.ayudante) ? ' · ayudante ' + esc([...new Set(rutas.map(r => r.ayudante).filter(Boolean))].join(', ')) : ''}</span></div>
   ${rutas.map(r => `${varios ? `<h3 style="margin:12px 0 2px">${esc(r.codigo)} · ${esc(r.color_nombre || zona(r.zona_codigo).nombre || '')}</h3>` : ''}${mdHtmlDetalleTabla(r)}`).join('')}
   <div class="firmas"><div>Despachó (bodega)</div><div>Conductor</div><div>Hora de salida</div></div></div>`;
}
function mdImprimirDetalleRuta() {
  const r = S.rutas.find(x => x.id === $('m-ruta').value); if (!r || !S.manifiestos.some(m => m.ruta_id === r.id)) return toast('Elige una ruta publicada');
  mdPrint(mdHtmlDetalle([r], `Entregas ${r.codigo}`, `Detalle por cliente y factura · ${fmtFecha(r.fecha || '')} · ${zona(r.zona_codigo).nombre || ''}`));
  DB.audit('manifiestos', 'impresion', `Detalle por cliente y factura: ${r.codigo}`, ACTOR, false, r.id);
}
function mdImprimirDetalleCamiones() {
  const cams = mdMarcados(); if (!cams.length) return toast('Marca al menos un camión');
  mdPrint(cams.map(c => mdHtmlDetalle(c.rutas, c.v.placa || '—', `Detalle por cliente y factura · ${fmtFecha(MD.fecha)} · ${c.rutas.length} ${c.rutas.length > 1 ? 'viajes' : 'viaje'}`)).join(''));
  DB.audit('manifiestos', 'impresion', `Detalle por cliente y factura ${fmtFecha(MD.fecha)}: ${cams.map(c => c.v.placa).join(', ')}`, ACTOR, false);
}
$('md-print-det').onclick = mdImprimirDetalleCamiones;
// ===================== MANIFIESTO DE UNA FACTURA SUELTA (20-nov) =====================
/* Para la factura que se anexa tarde a una ruta: se cuenta aparte sin reimprimir el manifiesto del camión. */
function mdHtmlFactura(p) {
  const r = S.rutas.find(x => x.id === p.ruta_id) || {}; const v = veh(r.vehiculo_id) || {}; const c = cli(p.cliente_id) || {}; const d = dst(p);
  const col = r.id ? rutaColor(r) : '#0F172A'; const txt = claro(col) ? 'color:#000' : '';
  const ls = S.lineas.filter(l => l.pedido_id === p.id).map(l => ({ sku: mdSku(l.sku), q: +l.cantidad_cajas || 0, a: S.articulos.find(a => mdSku(a.sku) === mdSku(l.sku)) || {} }))
    .sort((x, y) => (x.a.nombre || x.sku || '').localeCompare(y.a.nombre || y.sku || '', 'es', { sensitivity: 'base' }) || x.sku.localeCompare(y.sku));   // 11-dic (Miguel): artículos en orden alfabético
  const tot = ls.reduce((s, x) => s + x.q, 0); const U = ls.some(x => x.a.ubicacion); const seq = (S.paradas.find(s => s.pedido_id === p.id) || {}).secuencia;
  return `<div class="pp md"><div class="band" style="background:${col};${txt}"><div><div class="big">${esc(p.numero_factura || p.numero_so || '')}</div>Manifiesto de factura · ${esc(r.codigo || 'sin ruta')} ${esc(r.color_nombre || '')} · ${esc(fmtFecha(r.fecha || MD.fecha || ''))}</div><div style="text-align:right"><div class="big">${mdN(tot)}</div>${ls.length} SKUs · camión ${esc(v.placa || '—')}</div></div>
   <div class="meta"><b>Cliente</b><span>${esc(c.nombre || '')} ${c.codigo ? '(' + esc(c.codigo) + ')' : ''}</span><b>Orden</b><span>${esc(String(p.numero_so || '').split(' · ')[0])}</span><b>Paquete</b><span>${esc(mdPaq(p) || '—')}</span><b>Entrega</b><span style="grid-column:2/-1">${esc(String(d.direccion || c.direccion || '').slice(0, 200))}${seq ? ` · parada ${seq}` : ''}</span>
   <b>Conductor</b><span>${esc(r.conductor || '—')}${r.ayudante ? ' · ayudante ' + esc(r.ayudante) : ''}</span><b>Valor</b><span>B/. ${fmt(p.valor)}</span></div>
   <table>${mdColgroup([...(U ? [7] : []), 15, null, 9, 8])}<thead><tr>${U ? '<th>Ubic.</th>' : ''}<th>SKU</th><th>Artículo</th><th class="n">Cantidad</th><th>Sacado</th></tr></thead>
   <tbody>${ls.map(x => `<tr>${U ? `<td>${esc(x.a.ubicacion || '')}</td>` : ''}<td class="nw">${esc(x.sku)}</td><td>${esc(x.a.nombre || '')}</td><td class="n"><b>${mdN(x.q)}</b></td><td class="ck"><span class="chk"></span></td></tr>`).join('') || '<tr><td colspan="5">La factura no tiene líneas sincronizadas.</td></tr>'}</tbody>
   <tfoot><tr><td colspan="${U ? 3 : 2}">Total</td><td class="n">${mdN(tot)}</td><td></td></tr></tfoot></table>
   <div class="facs"><b>Nota:</b> factura contada aparte; no aparece en el manifiesto del camión impreso antes de anexarla.</div>
   <div class="firmas"><div>Preparó (bodega)</div><div>Conductor</div><div>Verificador</div></div></div>`;
}
function mdElegirFactura() {
  const rids = new Set(mdRutas(MD.fecha).map(r => r.id)); const P = S.pedidos.filter(p => rids.has(p.ruta_id));
  if (!P.length) return toast('No hay facturas en rutas de esta fecha');
  const txt = p => { const r = S.rutas.find(x => x.id === p.ruta_id) || {}; const c = cli(p.cliente_id) || {}; return `${p.numero_factura || p.numero_so} · ${c.nombre || ''} · ${r.codigo || ''} ${(veh(r.vehiculo_id) || {}).placa || ''}`; };
  const orden = P.slice().sort((a, b) => (b.updated_at || b.created_at || '').localeCompare(a.updated_at || a.created_at || ''));
  modal(`<h2>Imprimir el manifiesto de una factura</h2><p class="mini" style="margin-top:0">Para la factura que se anexó tarde a una ruta: se imprime y se cuenta aparte, sin reimprimir el manifiesto del camión.</p>
    <label class="f">Buscar<input id="mdf-q" placeholder="Factura, orden, cliente, ruta o placa" autocomplete="off"></label>
    <label class="f" style="margin-top:8px">Factura<select id="mdf-sel" size="8" style="width:100%"></select></label><div class="form-err" id="mdf-err" hidden></div>
    <div class="row" style="justify-content:flex-end;margin-top:12px"><button class="btn sec" data-accion="cerrar">Cancelar</button><button class="btn" id="mdf-ok">Imprimir factura</button></div>`);
  const pintar = () => { const q = $('mdf-q').value.trim().toLowerCase(); const L = orden.filter(p => !q || txt(p).toLowerCase().includes(q) || String(p.numero_so || '').toLowerCase().includes(q));
    $('mdf-sel').innerHTML = L.slice(0, 300).map(p => `<option value="${p.id}">${esc(txt(p))}</option>`).join(''); if (L.length) $('mdf-sel').selectedIndex = 0; };
  $('mdf-q').oninput = pintar; pintar(); $('mdf-q').focus();
  const ir = () => { const p = S.pedidos.find(x => x.id === $('mdf-sel').value); if (!p) return formError('mdf-err', 'Elige la factura.', 'mdf-sel'); closeModal(); mdPrint(mdHtmlFactura(p)); DB.audit('manifiestos', 'impresion', `Manifiesto de factura ${p.numero_factura || p.numero_so} (${(S.rutas.find(x => x.id === p.ruta_id) || {}).codigo || ''})`, ACTOR, false, p.id); };
  $('mdf-ok').onclick = ir; $('mdf-sel').ondblclick = ir;
}
$('md-print-fac').onclick = mdElegirFactura;
// ===================== QUITAR UNA FACTURA DEL MANIFIESTO (27-nov) =====================
/* Caso de la reunión: la factura se montó hoy, pero era para entregar otro día (nadie puso la fecha en la orden de venta),
   o el cliente avisa que hoy no la recibe. Se elige la factura y el sistema la saca del viaje: rehace la ruta (paradas,
   manifiesto y paquetes), avisa al conductor y deja la factura programada para la fecha indicada (Planificación no la
   vuelve a usar antes) o sin fecha, de vuelta en pendientes. Solo viajes que no han salido: si ya salió, la devuelve el conductor. */
const MD_QUITAR = ['Va otro día (la fecha de entrega es otra)', 'El cliente no la recibe hoy', 'Pedido en revisión (crédito, precio o cantidades)', 'Otra (explicar en la nota)'];
function mdQuitarFactura() {
  if (!exige('planificar')) return;
  const rutas = mdRutas(MD.fecha); const rids = new Set(rutas.map(r => r.id)); const P = S.pedidos.filter(p => rids.has(p.ruta_id));
  if (!P.length) return toast('No hay facturas en rutas de esta fecha');
  const rOf = p => S.rutas.find(x => x.id === p.ruta_id) || {};
  // 3-dic-2026 (demo): con todas las facturas ya salidas, o buscando una que ya salió, el error era un genérico «Elige la factura»
  if (!P.some(p => editable(rOf(p)))) return toast(`Todas las facturas del ${fmtFecha(MD.fecha)} ya salieron de bodega: las devuelve el conductor como «no entregada».`);
  const txt = p => { const r = rOf(p); const c = cli(p.cliente_id) || {}; return `${p.numero_factura || p.numero_so} · ${c.nombre || ''} · ${r.codigo || ''} ${(veh(r.vehiculo_id) || {}).placa || ''}${editable(r) ? '' : ' · YA SALIÓ'}`; };
  const manana = sumarDias(MD.fecha || hoy(), 1);
  modal(`<h2>Quitar una factura del manifiesto</h2><p class="mini" style="margin-top:0">La factura sale del camión: se rehacen la ruta, el manifiesto y los paquetes, y se avisa al conductor para que retire la mercancía del área. Queda programada para el día que elijas.</p>
    <label class="f">Buscar<input id="mq-q" placeholder="Factura, orden, cliente, ruta o placa" autocomplete="off"></label>
    <label class="f" style="margin-top:8px">Factura *<select id="mq-sel" size="7" style="width:100%"></select></label><div id="mq-hint" class="mini" style="margin-top:4px"></div>
    <label class="f" style="margin-top:8px">Causa *<select id="mq-causa"><option value="">Elige la causa…</option>${MD_QUITAR.map((c, i) => `<option value="${i}">${esc(c)}</option>`).join('')}</select></label>
    <label class="f" style="margin-top:8px">Nota <span class="mini">(obligatoria en «Otra»; queda en la auditoría)</span><input id="mq-nota" maxlength="200" placeholder="Ej.: el vendedor confirma que es para el viernes"></label>
    <div id="mq-acc" style="margin-top:10px;padding:6px 8px;border-radius:10px"><b>¿Cuándo se entrega?</b>
      <label class="mini" style="display:block;margin-top:6px"><input type="radio" name="mq-a" value="fecha" checked> Programar para el <input type="date" id="mq-fecha" value="${manana}" min="${sumarDias(MD.fecha || hoy(), 1)}" style="margin-left:4px"></label>
      <label class="mini" style="display:block;margin-top:6px"><input type="radio" name="mq-a" value="sin"> Sin fecha: vuelve a pendientes y entra en la próxima planificación</label></div>
    <div class="form-err" id="mq-err" hidden></div>
    <div class="row" style="justify-content:flex-end;margin-top:12px"><button class="btn sec" data-accion="cerrar">Cancelar</button><button class="btn" id="mq-ok">Quitar del camión</button></div>`);
  const orden = P.slice().sort((a, b) => (editable(rOf(b)) - editable(rOf(a))) || String(a.numero_factura || a.numero_so).localeCompare(String(b.numero_factura || b.numero_so)));
  const pintar = () => { const q = $('mq-q').value.trim().toLowerCase(); const L = orden.filter(p => !q || txt(p).toLowerCase().includes(q) || String(p.numero_so || '').toLowerCase().includes(q));
    $('mq-sel').innerHTML = L.slice(0, 300).map(p => `<option value="${p.id}" ${editable(rOf(p)) ? '' : 'disabled'}>${esc(txt(p))}</option>`).join(''); const i = L.findIndex(p => editable(rOf(p))); if (i >= 0) $('mq-sel').selectedIndex = i;
    $('mq-hint').innerHTML = mqAviso(L, q); };
  // Por qué no hay nada que elegir: sin coincidencias, o las que coinciden ya salieron (las devuelve el conductor)
  const mqAviso = (L, q) => { if (!L.length) return q ? `Ninguna factura de este día coincide con «${esc(q)}».` : '';
    const sal = L.filter(p => !editable(rOf(p))); if (sal.length && sal.length === L.length) return `<b style="color:#B45309">${sal.length === 1 ? esc(p0(sal[0])) + ' ya salió de bodega' : sal.length + ' facturas que coinciden ya salieron de bodega'}</b>: no se puede quitar del camión; si no se entrega, la devuelve el conductor como «no entregada».`;
    return sal.length ? `<span class="mini">${sal.length} de las que coinciden ya salieron (aparecen en gris).</span>` : ''; };
  const p0 = p => `${p.numero_factura || p.numero_so} (${rOf(p).codigo || ''} ${(veh(rOf(p).vehiculo_id) || {}).placa || ''})`;
  $('mq-q').oninput = pintar; pintar(); $('mq-q').focus();
  $('mq-fecha').onfocus = () => { document.querySelector('input[name="mq-a"][value="fecha"]').checked = true; };
  $('mq-ok').onclick = async () => {
    const p = S.pedidos.find(x => x.id === $('mq-sel').value);
    if (!p) { const q = $('mq-q').value.trim().toLowerCase(); const L = orden.filter(x => !q || txt(x).toLowerCase().includes(q) || String(x.numero_so || '').toLowerCase().includes(q));
      const sal = L.filter(x => !editable(rOf(x)));
      return formError('mq-err', !L.length ? `Ninguna factura de este día coincide con «${q}». Revisa el número o busca por cliente.` : sal.length === L.length ? `${sal.length === 1 ? p0(sal[0]) + ' ya salió' : 'Las facturas que coinciden ya salieron'} de bodega: no se puede quitar del camión. Si no se entrega, la devuelve el conductor como «no entregada».` : 'Elige la factura en la lista (toca una de las que no están en gris).', 'mq-sel'); }
    const r = rOf(p); if (!editable(r)) return formError('mq-err', `${r.codigo} ya salió de bodega: la factura la devuelve el conductor como «no entregada».`, 'mq-sel');
    const ci = $('mq-causa').value; if (ci === '') return formError('mq-err', 'Elige la causa.', 'mq-causa');
    const nota = $('mq-nota').value.trim(); if (+ci === MD_QUITAR.length - 1 && nota.length < 3) return formError('mq-err', 'Explica la causa en la nota.', 'mq-nota');
    const modo = (document.querySelector('input[name="mq-a"]:checked') || {}).value; const f = modo === 'fecha' ? $('mq-fecha').value : null;
    if (modo === 'fecha' && (!f || f <= (MD.fecha || hoy()))) return formError('mq-err', 'Elige una fecha posterior al día del manifiesto.', 'mq-fecha');
    const causa = MD_QUITAR[+ci].replace(/ \(explicar en la nota\)$/, '') + (nota ? ` · ${nota}` : '');
    const fac = p.numero_factura || p.numero_so; const v = veh(r.vehiculo_id) || {}; const arm = MD.arm[r.vehiculo_id];
    $('mq-ok').disabled = true;
    try {
      await DB.update('pedidos', { id: p.id }, { ruta_id: null, estado: 'diferido', fecha_programada: f, causa: `Quitada de ${r.codigo} (${fmtFecha(MD.fecha)}) por ${ACTOR}: ${causa}${f ? ' · se entrega el ' + fmtFecha(f) : ' · sin fecha'}`, updated_at: new Date().toISOString() });
      await loadAll(); const rr = S.rutas.find(x => x.id === r.id); if (rr) await rehacerRuta(rr, `factura ${fac} quitada del manifiesto`);
      if (r.conductor) await DB.notificar('telegram', r.conductor, 'conductor', `${r.codigo}: sale ${fac}`, `${fac} (${(cli(p.cliente_id) || {}).nombre || ''}) ya no va en tu viaje ${r.codigo}${f ? ': se entrega el ' + fmtFecha(f) : ''}. Retira su mercancía del área ${r.color_nombre || ''} y devuélvela a bodega.`, 'factura quitada del manifiesto', r.id);
      if (arm && arm.estado !== 'asignado') await DB.alerta('cambios', 'media', `${v.placa || r.codigo}: ${fac} salió del manifiesto con el armado en curso`, `Avisar a ${arm.armador}: devolver a su ubicación lo que ya sacó de ${fac}.`, 'ruta', arm.armador);
      await DB.audit('pedidos', 'quitada_manifiesto', `${fac} (${p.numero_so}) sale de ${r.codigo} ${v.placa || ''} · ${fmtFecha(MD.fecha)} · causa: ${causa} · ${f ? 'programada para ' + fmtFecha(f) : 'vuelve a pendientes sin fecha'}`, ACTOR, false, p.id);
    } catch (e) { $('mq-ok').disabled = false; return formError('mq-err', 'No se pudo quitar: ' + (e.message || e)); }
    closeModal(); toast(`${fac} salió de ${r.codigo}${f ? ' · programada para el ' + fmtFecha(f) : ''}`); MD.armFecha = null; await loadAll(); render();
  };
}
$('md-quitar-fac').onclick = mdQuitarFactura;
$('b-print-det').onclick = mdImprimirDetalleRuta;
$('md-fecha').onchange = e => { MD.fecha = e.target.value; MD.excl.clear(); renderManifDia(); };
$('md-print-total').onclick = () => { const c = mdMarcados(); if (!c.length) return toast('Marca al menos un camión'); mdPrint(mdHtmlTotal(c)); DB.audit('manifiestos', 'impresion', `Manifiesto total ${fmtFecha(MD.fecha)}: ${c.map(x => x.v.placa).join(', ')}`, ACTOR, false); };
$('md-print-cam').onclick = () => mdImprimir(mdMarcados(), false);
$('md-print-todo').onclick = () => mdImprimir(mdMarcados(), true);
renderManifDia();
