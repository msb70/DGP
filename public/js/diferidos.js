/* diferidos.js v1.3 · 15-dic: + viajes cerrados fuera de la ventana (S.rutasRef) · 13-dic: + no entregados y sin gestionar de viajes cerrados · 9-dic-2026 (Miguel): «Reprogramar diferidos» en Pedidos → Diferidos.
   Lista TODOS los paquetes diferidos (de cualquier fecha), permite marcar varios y:
   - devolverlos a planificación: se quita la fecha diferida y vuelven a elegibles; entran en la planificación de su día
     (su fecha original, o hoy si ya pasó) y de ahí en adelante según los días de su ruta;
   - diferirlos a otra fecha.
   Solo toca paquetes sin camión (un diferido no lleva camión). Todo queda en la auditoría. */
const REPRO = { sel: new Set(), q: '', ruta: '', fecha: '' };

/* Día del que salió el paquete al diferirlo: viene en la causa («desde R-01 (08/12/2026)» o «Quitada de R-01 (08/12/2026)»). */
function reproFechaOrigen(p) {
  if (reproVuelto(p)) { const r = reproRutaDe(p); if (r && r.fecha) return r.fecha; }
  const m = String(p.causa || '').match(/(?:desde|Quitada de) \S+ \((\d{2})\/(\d{2})\/(\d{4})\)/);
  return m ? `${m[3]}-${m[2]}-${m[1]}` : null;
}
const reproNorm = s => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
/* 13-dic-2026 (Miguel): también entran los paquetes que volvieron sin entregar. Antes quedaban como «no_entregado» atados al
   camión ya cerrado y ninguna pantalla dejaba moverlos. Se listan:
   - no entregados (estado no_entregado) de un viaje cerrado o conciliado;
   - sin gestionar: siguen «planificado» en un viaje ya cerrado (el conductor no los cerró).
   Los rechazados con nota de crédito NO se reprograman (no vuelve a salir esa factura). */
const REPRO_CERR = ['cerrada', 'conciliada'];
// 15-dic: los viajes cerrados fuera de la ventana de operación (3 días) no están en S.rutas sino en S.rutasRef (14-dic).
// Sin buscar ahí, un «sin gestionar» de un viaje viejo (p. ej. CD-PQT-55997 en 2R-01 del 10-dic) no salía en esta lista.
const reproRutaDe = p => p.ruta_id ? (S.rutas.find(r => r.id === p.ruta_id) || (S.rutasRef || []).find(r => r.id === p.ruta_id)) : null;
const reproVuelto = p => { const r = reproRutaDe(p); if (!p.ruta_id) return false; if (!r) return p.estado === 'no_entregado'; return REPRO_CERR.includes(r.estado) && ['no_entregado', 'planificado'].includes(p.estado); };
const reproParada = p => S.paradas.filter(x => x.pedido_id === p.id && x.ruta_id === p.ruta_id).slice(-1)[0];
const reproNC = p => /nota de cr[eé]dito|rechaza el pedido completo/i.test((reproParada(p) || {}).resultado || '');
const reproTipo = p => !reproVuelto(p) ? 'diferido' : p.estado === 'no_entregado' ? 'no_entregado' : 'sin_gestionar';
const reproLista = () => S.pedidos.filter(p => (p.estado === 'diferido' && !p.ruta_id) || reproVuelto(p));
const reproMovible = p => p && ((p.estado === 'diferido' && !p.ruta_id) || (reproVuelto(p) && !reproNC(p)));
const reproEtiq = p => { const t = reproTipo(p); if (t === 'diferido') return ''; const r = reproRutaDe(p);
  return ` <span class="pill ${t === 'no_entregado' ? 'p-crit' : 'p-warn'} nodot" title="${esc((reproParada(p) || {}).resultado || '')}">${t === 'no_entregado' ? 'No entregada' : 'Sin gestionar'}${r ? ' en ' + esc(r.codigo) + ' (' + esc(fmtFecha(r.fecha)) + ')' : ''}</span>${reproNC(p) ? ' <span class="pill p-mut nodot" title="Rechazo con nota de crédito: no se vuelve a despachar">Nota de crédito</span>' : ''}`; };
const reproRutaNom = zc => (((zona(zc) || {}).nombre) || zc || 'Sin ruta').split(' ·')[0];

function renderReprogramar(activo) {
  const box = $('ped-dif'), tabla = $('ped-tabla'), filtro = $('ped-filtro');
  if (!box) return;
  box.hidden = !activo; if (tabla) tabla.hidden = !!activo; if (filtro && activo) filtro.innerHTML = '';
  if (!activo) return;
  const todos = reproLista();
  const ids = new Set(todos.map(p => p.id)); [...REPRO.sel].forEach(id => { if (!ids.has(id)) REPRO.sel.delete(id); });
  const rutas = [...new Set(todos.map(p => zonaPed(p) || ''))].sort();
  const fk = p => p.fecha_programada || '__sin';   // '' es «todas las fechas»
  const fechas = [...new Set(todos.map(fk))].sort();
  const q = reproNorm(REPRO.q);
  const vis = todos.filter(p => (!REPRO.ruta || (zonaPed(p) || '') === REPRO.ruta) && (!REPRO.fecha || fk(p) === REPRO.fecha)
    && (!q || [(cli(p.cliente_id) || {}).nombre, p.numero_so, p.numero_factura].some(x => reproNorm(x).includes(q))))
    .sort((a, b) => String(a.fecha_programada || '9999').localeCompare(String(b.fecha_programada || '9999')) || String(a.numero_so).localeCompare(String(b.numero_so)));
  const n = REPRO.sel.size, todosVis = vis.some(reproMovible) && vis.filter(reproMovible).every(p => REPRO.sel.has(p.id));
  const sumB = L => L.reduce((s, p) => s + +p.valor, 0);
  box.innerHTML = `<div class="hd"><div><h3 style="margin:0">Reprogramar diferidos</h3><div class="sub">Todos los paquetes diferidos y los que volvieron sin entregar (o sin gestionar) de un viaje cerrado, de cualquier fecha. Marca uno o varios y devuélvelos a planificación (vuelven a su día original, o a hoy si ya pasó) o difiérelos a otra fecha.</div></div></div>
    <div class="row" style="gap:10px;align-items:center;flex-wrap:wrap;margin:10px 0">
      <b class="mini">Buscar</b><input id="rp-q" type="search" placeholder="Cliente, OV, paquete o factura" value="${esc(REPRO.q)}" style="width:220px">
      <b class="mini">Ruta</b><select id="rp-ruta"><option value="">Todas</option>${rutas.map(z => `<option value="${esc(z)}" ${REPRO.ruta === z ? 'selected' : ''}>${esc(z ? z + ' · ' + reproRutaNom(z) : 'Sin ruta')} (${todos.filter(p => (zonaPed(p) || '') === z).length})</option>`).join('')}</select>
      <b class="mini">Diferido al</b><select id="rp-fecha"><option value="">Todas las fechas</option>${fechas.map(f => `<option value="${esc(f)}" ${REPRO.fecha === f ? 'selected' : ''}>${f !== '__sin' ? esc(fmtFecha(f)) : 'Su próxima salida (sin fecha)'} (${todos.filter(p => fk(p) === f).length})</option>`).join('')}</select>
      ${REPRO.q || REPRO.ruta || REPRO.fecha ? '<a href="#" id="rp-limpiar" class="mini">Quitar filtros</a>' : ''}
      <span class="note" style="margin-left:auto">${vis.length === todos.length ? `${todos.length} diferidos` : `Mostrando ${vis.length} de ${todos.length} diferidos`} · B/. ${fmt(sumB(vis))}</span>
    </div>
    <div id="rp-bar" class="row" style="gap:8px;align-items:center;margin-bottom:10px;padding:8px 10px;background:#EFF6FF;border-radius:8px;${n ? '' : 'display:none'}">
      <b>${n} ${n === 1 ? 'paquete marcado' : 'paquetes marcados'}</b> <span class="mini">B/. ${fmt(sumB(todos.filter(p => REPRO.sel.has(p.id))))}</span>
      <button class="btn sm" id="rp-devolver">Devolver a planificación</button><button class="btn sec sm" id="rp-diferir">Diferir a otra fecha…</button><button class="btn sec sm" id="rp-clr">Desmarcar</button>
    </div>
    <div class="tw"><table><thead><tr><th style="width:28px"><input type="checkbox" id="rp-all" title="Marcar todos los visibles" ${todosVis ? 'checked' : ''}></th><th>OV · paquete / factura</th><th>Cliente</th><th>Ruta</th><th>Fecha original</th><th>Diferido al</th><th class="num">Valor B/.</th><th>Causa</th><th></th></tr></thead>
    <tbody>${vis.map(p => { const c = cli(p.cliente_id) || {}; const zc = zonaPed(p); const z = zona(zc) || {}; const fo = reproFechaOrigen(p);
      return `<tr><td><input type="checkbox" data-rp="${p.id}" ${REPRO.sel.has(p.id) ? 'checked' : ''} ${reproMovible(p) ? '' : 'disabled title="Rechazo con nota de crédito: no se reprograma"'}></td><td class="code">${esc(p.numero_so)}<br><span class="mini">${esc(p.numero_factura || 'sin factura')}</span></td><td><b>${esc(c.nombre || '')}</b></td>
        <td><span class="pill nodot" style="background:${esc(z.color || '#64748B')};color:${claroHex(z.color || '#64748B') ? '#0F172A' : '#fff'}">${esc(zc ? reproRutaNom(zc) : 'Sin ruta')}</span></td>
        <td class="code">${fo ? esc(fmtFecha(fo)) : '<span class="note">—</span>'}</td><td class="code"><b>${p.fecha_programada ? esc(fmtFecha(p.fecha_programada)) : '<span class="note">próxima salida</span>'}</b></td>
        <td class="num">${fmt(p.valor)}</td><td class="note">${reproEtiq(p)} ${reproTipo(p) === 'diferido' ? esc(p.causa || '') : esc(((reproParada(p) || {}).resultado) || p.causa || '')}</td><td>${typeof resolverExcepcion === 'function' ? `<button class="btn xs" data-rpasig="${p.id}" title="Cualquier camión del día o un viaje nuevo con cualquier camión">Asignar camión…</button>` : ''}</td></tr>`; }).join('') || `<tr><td colspan="9" class="note">${todos.length ? 'Ningún diferido con estos filtros.' : 'No hay paquetes diferidos.'}</td></tr>`}</tbody></table></div>`;
  box.onclick = e => { const b = e.target.closest && e.target.closest('[data-rpasig]'); if (b) resolverExcepcion(b.dataset.rpasig); };   // 9-dic: asignar a cualquier camión
  // un solo manejador para todas las casillas (evita miles de manejadores al repintar)
  box.onchange = e => { const t = e.target;
    if (t.dataset.rp) { t.checked ? REPRO.sel.add(t.dataset.rp) : REPRO.sel.delete(t.dataset.rp); renderReprogramar(true); return; }
    if (t.id === 'rp-all') { vis.filter(reproMovible).forEach(p => t.checked ? REPRO.sel.add(p.id) : REPRO.sel.delete(p.id)); renderReprogramar(true); return; }
    if (t.id === 'rp-ruta') { REPRO.ruta = t.value; renderReprogramar(true); return; }
    if (t.id === 'rp-fecha') { REPRO.fecha = t.value; renderReprogramar(true); } };
  let tq; $('rp-q').oninput = e => { clearTimeout(tq); const v = e.target.value; tq = setTimeout(() => { REPRO.q = v; renderReprogramar(true); const i = $('rp-q'); if (i) { i.focus(); i.setSelectionRange(i.value.length, i.value.length); } }, 300); };
  const lf = $('rp-limpiar'); if (lf) lf.onclick = e => { e.preventDefault(); REPRO.q = ''; REPRO.ruta = ''; REPRO.fecha = ''; renderReprogramar(true); };
  if (n) { $('rp-devolver').onclick = () => reproDevolver([...REPRO.sel]); $('rp-diferir').onclick = () => reproDiferir([...REPRO.sel]); $('rp-clr').onclick = () => { REPRO.sel.clear(); renderReprogramar(true); }; }
}

const reproLi = L => `<ul class="mini" style="max-height:180px;overflow:auto;margin:4px 0 8px">${L.map(p => `<li>${esc(p.numero_factura || p.numero_so)} · ${esc((cli(p.cliente_id) || {}).nombre || '')} · ${esc(reproRutaNom(zonaPed(p)))}${p.fecha_programada ? ' · diferido al ' + esc(fmtFecha(p.fecha_programada)) : ''}</li>`).join('')}</ul>`;
const reproAuditar = (L, accion, det) => DB.insert('auditoria', L.map(p => ({ entidad: 'pedidos', entidad_id: p.id, accion, detalle: det(p), actor: ACTOR, automatico: false, created_at: new Date().toISOString() })));


/* Las paradas de viajes viejos pueden no estar cargadas: antes de mover, se leen para no reprogramar un rechazo con nota de crédito. */
async function reproSinNC(L) {
  const v = L.filter(reproVuelto); if (!v.length) return L;
  const ps = await porIds('paradas', 'pedido_id', v.map(p => p.id));
  const nc = new Set(ps.filter(x => /nota de cr[eé]dito|rechaza el pedido completo/i.test(x.resultado || '') && v.some(p => p.id === x.pedido_id && p.ruta_id === x.ruta_id)).map(x => x.pedido_id));
  if (nc.size) toast(`${nc.size} con nota de crédito no se reprograma(n).`);
  return L.filter(p => !nc.has(p.id));
}

/* Devolver a planificación: sin fecha diferida y elegibles. Entran el día que les toca (su fecha original, o hoy si ya pasó). */
async function reproDevolver(ids) {
  if (!exige('planificar')) return;
  const L = await reproSinNC(ids.map(id => S.pedidos.find(p => p.id === id)).filter(reproMovible));
  if (!L.length) { toast('Los paquetes marcados ya no se pueden reprogramar.'); return; }
  const H = hoy(); const dia = p => { const fo = reproFechaOrigen(p); return fo && fo > H ? fo : H; };
  modal(`<h2>Devolver ${L.length} ${L.length === 1 ? 'paquete' : 'paquetes'} a planificación</h2>${reproLi(L)}
    <p class="mini">Se quita la fecha diferida y quedan <b>elegibles</b>. Entran en la planificación de su día original (o de hoy, si ya pasó) en cuanto su ruta salga. Si ese día ya tiene camiones planificados, anéxalos desde «Elegibles sin camión» o vuelve a generar la propuesta.</p>
    <label class="f" style="margin-top:8px">Motivo <span class="mini">(queda en la auditoría)</span><input id="rd-nota" maxlength="200" placeholder="Ej.: se difirió por error"></label>
    <div class="form-err" id="rd-err" hidden></div>
    <div class="row" style="justify-content:flex-end;margin-top:12px"><button class="btn sec" data-accion="cerrar">Cancelar</button><button class="btn" id="rd-ok">Devolver ${L.length}</button></div>`);
  $('rd-ok').onclick = async () => {
    const nota = $('rd-nota').value.trim(); $('rd-ok').disabled = true;
    const causa = p => `Devuelta a planificación por ${ACTOR}${reproVuelto(p) ? ` (${reproTipo(p) === 'no_entregado' ? 'no entregada' : 'sin gestionar'} en ${(reproRutaDe(p) || {}).codigo || 'su viaje'})` : ''}${!reproVuelto(p) && p.fecha_programada ? ` (estaba diferida al ${fmtFecha(p.fecha_programada)})` : ''}${nota ? ' · ' + nota : ''}`;
    try {
      await actualizarEnLote('pedidos', L.map(p => ({ id: p.id, estado: 'elegible', ruta_id: null, fecha_programada: null, causa: causa(p), updated_at: null })));
      await reproAuditar(L, 'diferido_deshecho', p => `${p.numero_factura || p.numero_so} (${p.numero_so}) devuelta a planificación${p.fecha_programada ? ' · estaba diferida al ' + fmtFecha(p.fecha_programada) : ''} · entra el ${fmtFecha(dia(p))}${L.length > 1 ? ` · en bloque (${L.length})` : ''}${nota ? ' · motivo: ' + nota : ''}`);
      L.forEach(p => { Object.assign(p, { estado: 'elegible', ruta_id: null, fecha_programada: null, causa: causa(p) }); REPRO.sel.delete(p.id); });
    } catch (e) { $('rd-ok').disabled = false; return formError('rd-err', 'No se pudo devolver: ' + (e.message || e)); }
    closeModal(); toast(`${L.length} paquete(s) devueltos a planificación: están en «Elegibles sin camión»`); render();
  };
}

/* Diferir a otra fecha (posterior a hoy). */
async function reproDiferir(ids) {
  if (!exige('planificar')) return;
  const L = await reproSinNC(ids.map(id => S.pedidos.find(p => p.id === id)).filter(reproMovible));
  if (!L.length) { toast('Los paquetes marcados ya no se pueden reprogramar.'); return; }
  const H = hoy(); const zonasM = [...new Set(L.map(zonaPed).filter(Boolean))];
  const maxActual = L.map(p => p.fecha_programada).filter(Boolean).sort().pop();
  const base = maxActual && maxActual > H ? maxActual : H;
  const prop = zonasM.length === 1 ? proximaSalida(zonasM[0], base) : sumarDias(base, 1);
  modal(`<h2>Diferir ${L.length} ${L.length === 1 ? 'paquete' : 'paquetes'} a otra fecha</h2>${reproLi(L)}
    <label class="f">Entregar el<input type="date" id="rf-fecha" value="${prop}" min="${sumarDias(H, 1)}"></label><div id="rf-hint" class="mini" style="margin-top:4px"></div>
    <label class="f" style="margin-top:8px">Motivo <span class="mini">(queda en la auditoría)</span><input id="rf-nota" maxlength="200" placeholder="Ej.: el cliente pidió recibir la próxima semana"></label>
    <div class="form-err" id="rf-err" hidden></div>
    <div class="row" style="justify-content:flex-end;margin-top:12px"><button class="btn sec" data-accion="cerrar">Cancelar</button><button class="btn" id="rf-ok">Diferir ${L.length}</button></div>`);
  const pista = () => { const f = $('rf-fecha').value; if (!f) { $('rf-hint').textContent = ''; return; }
    const no = zonasM.filter(zc => { const z = zona(zc) || {}; return !(R('rutas_por_dia').activo === false || !z.dias || !z.dias.length || z.dias.includes(diaIso(f))); });
    const antes = L.filter(p => p.fecha_programada && f < p.fecha_programada).length;
    $('rf-hint').innerHTML = (no.length ? `<b style="color:#B45309">${no.map(zc => esc(reproRutaNom(zc))).join(', ')} no ${no.length > 1 ? 'salen' : 'sale'} el ${esc(fechaLarga(f))}</b>: sus paquetes entran en su siguiente salida.` : `Entran en la planificación del ${esc(fechaLarga(f))}.`)
      + (antes ? ` <span style="color:#B45309">${antes} se adelanta(n) respecto a la fecha que tenía(n).</span>` : ''); };
  $('rf-fecha').oninput = pista; pista();
  $('rf-ok').onclick = async () => {
    const f = $('rf-fecha').value; if (!f || f <= H) return formError('rf-err', `Elige una fecha posterior a hoy (${fechaLarga(H)}).`, 'rf-fecha');
    const nota = $('rf-nota').value.trim(); $('rf-ok').disabled = true;
    const causa = p => `Diferida al ${fechaLarga(f)}${reproVuelto(p) ? ` (${reproTipo(p) === 'no_entregado' ? 'no entregada' : 'sin gestionar'} en ${(reproRutaDe(p) || {}).codigo || 'su viaje'})` : ''}${!reproVuelto(p) && p.fecha_programada ? ` (antes ${fmtFecha(p.fecha_programada)})` : ''} por ${ACTOR}${(p.causa || '').match(/(?:desde|Quitada de) \S+ \(\d{2}\/\d{2}\/\d{4}\)/) ? ' · ' + p.causa.match(/(?:desde|Quitada de) \S+ \(\d{2}\/\d{2}\/\d{4}\)/)[0] : ''}${nota ? ' · ' + nota : ''}`;
    try {
      await actualizarEnLote('pedidos', L.map(p => ({ id: p.id, estado: 'diferido', ruta_id: null, fecha_programada: f, causa: causa(p), updated_at: null })));
      await reproAuditar(L, 'diferido', p => `${p.numero_factura || p.numero_so} (${p.numero_so}) reprogramada al ${fmtFecha(f)}${p.fecha_programada ? ' · antes ' + fmtFecha(p.fecha_programada) : ''}${L.length > 1 ? ` · en bloque (${L.length})` : ''}${nota ? ' · motivo: ' + nota : ''}`);
      L.forEach(p => { Object.assign(p, { estado: 'diferido', ruta_id: null, fecha_programada: f, causa: causa(p) }); REPRO.sel.delete(p.id); });
    } catch (e) { $('rf-ok').disabled = false; return formError('rf-err', 'No se pudo diferir: ' + (e.message || e)); }
    closeModal(); toast(`${L.length} paquete(s) diferidos al ${fechaLarga(f)}`); render();
  };
}
