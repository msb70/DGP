/* DGP · Asignación de camiones en bloque (10-dic-2026, Miguel).
   · Pedidos: casillas en cada paquete + «Asignar camión a los marcados…»: se elige el DÍA (cualquiera desde hoy) y el camión de
     ese día (de cualquier ruta) o un camión sin viaje ese día (se crea un viaje nuevo). La fecha de entrega del paquete pasa a ser
     la del camión. Los paquetes en excepción se resuelven uno a uno («Resolver»), porque piden causa.
   · Planificación: «Quitar del camión» (uno o los marcados): el paquete vuelve a «elegible» sin camión y suelto (no fijado).
   Todo queda en la auditoría; cada camión afectado se rehace una sola vez y, si ya estaba publicado, se avisa al conductor. */
const ASG_OK = ['elegible', 'diferido', 'planificado'];
const asgRuta = p => S.rutas.find(x => x.id === p.ruta_id) || null;
const asgPuede = p => p && ASG_OK.includes(p.estado) && (!p.ruta_id || editable(asgRuta(p)));
if (!S.pedSel) S.pedSel = new Set();

/* Barra de Pedidos con los marcados */
function asgBarra() {
  const b = $('ped-selbar'); if (!b) return;
  const n = [...S.pedSel].filter(id => asgPuede(S.pedidos.find(p => p.id === id))).length;
  b.style.display = n ? '' : 'none';
  b.innerHTML = n ? `<b>${n} ${n === 1 ? 'paquete marcado' : 'paquetes marcados'}</b> <button class="btn sm" id="asg-go">Asignar camión a los marcados…</button> <button class="btn sec sm" id="asg-clr">Desmarcar</button>` : '';
  if (n) { $('asg-go').onclick = () => asignarVarios([...S.pedSel]); $('asg-clr').onclick = () => { S.pedSel.clear(); render(); }; }
}
function asgEventos() {
  document.querySelectorAll('[data-pedsel]').forEach(x => x.onchange = () => { x.checked ? S.pedSel.add(x.dataset.pedsel) : S.pedSel.delete(x.dataset.pedsel); asgBarra(); });
  const all = $('ped-selall'); if (all) all.onchange = () => { document.querySelectorAll('[data-pedsel]').forEach(c => { c.checked = all.checked; all.checked ? S.pedSel.add(c.dataset.pedsel) : S.pedSel.delete(c.dataset.pedsel); }); asgBarra(); };
  asgBarra();
}

async function asignarVarios(ids, fecha) {
  if (!exige('planificar')) return;
  const P = ids.map(id => S.pedidos.find(p => p.id === id)).filter(Boolean);
  const ok = P.filter(asgPuede), fuera = P.filter(p => !asgPuede(p));
  if (!ok.length) { toast('Ninguno de los marcados se puede asignar: los que están en excepción se resuelven con «Resolver», y los que ya salieron no se mueven.'); return; }
  const F = fecha || (ok.map(p => p.fecha_programada).filter(f => f && f >= hoy()).sort()[0]) || planFecha();
  const suma = L => L.reduce((t, p) => t + monto(p), 0);
  const zonasSel = new Set(ok.map(p => zonaPed(p) || ''));
  const dests = S.rutas.filter(r => editable(r) && r.fecha === F).sort((a, b) => (zonasSel.has(b.zona_codigo || '') - zonasSel.has(a.zona_codigo || '')) || a.codigo.localeCompare(b.codigo, 'es', { numeric: true }));
  const libres = S.vehiculos.filter(v => v.activo !== false && maximoDe(v) > 0 && !S.rutas.some(r => r.vehiculo_id === v.id && ((r.fecha === F && !CERRADAS.includes(r.estado)) || ocupaVehiculo(r, F)))).sort((a, b) => maximoDe(b) - maximoDe(a));
  const zonaDef = [...zonasSel].filter(Boolean)[0] || '';
  const nCap = ok.filter(p => p.capota_baja).length, capMal = w => nCap && !aptoVeh(w, { capota_baja: true }) ? ` · <b style="color:#B91C1C">no es capota baja (${nCap} de capota baja)</b>` : '';   // 11-dic (DGP)
  const fila = d => { const w = veh(d.vehiculo_id) || {}; const entran = ok.filter(p => p.ruta_id !== d.id); const tot = monto(d) + suma(entran), max = maximoDe(w); const pasa = max && cts(tot) > cts(max);
    return `<label style="display:flex;gap:10px;align-items:center;padding:8px 10px;border:1px solid var(--line);border-radius:10px;margin-bottom:6px;cursor:pointer"><input type="radio" name="asg-dest" value="${d.id}" ${entran.length ? '' : 'disabled'}>
      <div style="flex:1"><b>${esc(d.codigo)}</b> · ${esc(w.nombre || w.placa || '')}${d.conductor ? ' · ' + esc(d.conductor) : ''} ${rpill(d.estado)}
      <div class="mini">${zonasSel.has(d.zona_codigo || '') ? '' : `<b>Otra ruta: ${esc(((zona(d.zona_codigo) || {}).nombre || d.zona_codigo || '').split(' ·')[0])}</b> · `}${entran.length ? `Recibe ${entran.length} · queda en B/. ${fmt(tot)} de B/. ${fmt(max)}` : 'Ya lleva todos los marcados'}${pasa ? ' · <b style="color:#B91C1C">supera el máximo</b>' : ''}${capMal(w)}</div></div></label>`; };
  const filaLibre = v => { const tot = suma(ok), max = maximoDe(v); return `<label style="display:flex;gap:10px;align-items:center;padding:8px 10px;border:1px dashed var(--line);border-radius:10px;margin-bottom:6px;cursor:pointer"><input type="radio" name="asg-dest" value="v:${v.id}">
      <div style="flex:1"><b>${esc(v.nombre || v.placa)}</b> · ${esc(v.placa || '')}${v.conductor ? ' · ' + esc(v.conductor) : ''} <span class="pill p-mut">Viaje nuevo</span><div class="mini">Recibe ${ok.length} · queda en B/. ${fmt(tot)} de B/. ${fmt(max)}${max && cts(tot) > cts(max) ? ' · <b style="color:#B91C1C">supera el máximo</b>' : ''}${capMal(v)}</div></div></label>`; };
  modal(`<h2>Asignar camión a ${ok.length} ${ok.length === 1 ? 'paquete' : 'paquetes'}</h2>
    <ul class="mini" style="max-height:130px;overflow:auto;margin:4px 0 8px">${ok.map(p => `<li>${p.capota_baja ? '<span class="pill p-warn nodot">capota baja</span> ' : ''}${esc(p.numero_factura || p.numero_so)} · ${esc((cli(p.cliente_id) || {}).nombre || '')} · B/. ${fmt(monto(p))}${p.ruta_id ? ' · hoy en ' + esc(asgRuta(p).codigo) : ''}</li>`).join('')}</ul>
    ${fuera.length ? `<div class="mini" style="color:#B45309;margin-bottom:6px">${fuera.length} marcado(s) no se asignan aquí (en excepción: «Resolver» uno a uno; o ya salieron de bodega).</div>` : ''}
    <label class="f">Día del viaje <input type="date" id="asg-dia" value="${esc(F)}" min="${esc(hoy())}"></label>
    <div style="max-height:300px;overflow:auto;margin-top:8px">${dests.length ? dests.map(fila).join('') : `<div class="mini" style="margin-bottom:6px">No hay camiones planificados el ${esc(fechaLarga(F))}.</div>`}
      ${libres.length ? `<div class="mini" style="margin:8px 0 4px"><b>Camiones sin viaje ese día</b> · se crea un viaje nuevo de la ruta <select id="asg-zona" class="xs">${S.zonas.filter(z => z.activa !== false).sort((a, b) => (+a.orden || 99) - (+b.orden || 99)).map(z => `<option value="${esc(z.codigo)}" ${z.codigo === zonaDef ? 'selected' : ''}>${esc(z.nombre.split(' ·')[0])}</option>`).join('')}</select></div>` + libres.map(filaLibre).join('') : ''}</div>
    <label class="f" style="margin-top:8px">Motivo <span class="mini" id="asg-nota-req">(queda en la auditoría)</span><input id="asg-nota" maxlength="200" placeholder="Ej.: el cliente pidió para el jueves"></label>
    <div class="form-err" id="asg-err" hidden></div>
    <div class="row" style="justify-content:flex-end;margin-top:12px"><button class="btn sec" data-accion="cerrar">Cancelar</button><button class="btn" id="asg-ok" disabled>Asignar ${ok.length}</button></div>`);
  $('asg-dia').onchange = e => { const v = e.target.value; if (v && v >= hoy()) asignarVarios(ok.map(p => p.id), v); };
  const sel = () => { const x = document.querySelector('input[name="asg-dest"]:checked'); if (!x) return null; if (x.value.startsWith('v:')) { const v = S.vehiculos.find(y => y.id === x.value.slice(2)); return v ? { nuevo: true, v, id: '__nuevo', vehiculo_id: v.id, valor: 0 } : null; } return S.rutas.find(r => r.id === x.value); };
  const excede = d => { const max = maximoDe(veh(d.vehiculo_id) || {}); return max && cts(monto(d) + suma(ok.filter(p => p.ruta_id !== d.id))) > cts(max); };
  document.querySelectorAll('input[name="asg-dest"]').forEach(x => x.onchange = () => { const d = sel(); $('asg-ok').disabled = !d; $('asg-nota-req').innerHTML = d && excede(d) ? '<b style="color:#B91C1C">obligatorio: supera el máximo del camión, confirma que la carga física cabe</b>' : '(queda en la auditoría)'; });
  $('asg-ok').onclick = async () => {
    let d = sel(); if (!d) return; const nota = $('asg-nota').value.trim(); const forzado = excede(d);
    if (forzado && nota.length < 3) return formError('asg-err', 'El camión supera su máximo en dinero: escribe el motivo (p. ej. la carga física cabe).', 'asg-nota');
    let mov = ok.filter(p => p.ruta_id !== d.id); if (!mov.length) return; $('asg-ok').disabled = true;
    const motivo = `asignación en bloque desde Pedidos (${mov.length})${forzado ? ` · por encima del máximo con consentimiento de ${ACTOR}` : ''}${nota ? ': ' + nota : ''}`;
    const origs = {}; const addOrig = p => { const o = asgRuta(p); if (o) (origs[o.id] = origs[o.id] || { r: o, facs: [] }).facs.push(p.numero_factura || p.numero_so); };
    try {
      if (d.nuevo) {
        const z = ($('asg-zona') || {}).value || zonaDef; if (!z) return formError('asg-err', 'Elige la ruta del viaje nuevo.', 'asg-zona');
        const p0 = mov[0]; addOrig(p0); const F0 = S.planFecha; S.planFecha = F;
        try { await crearViajeManual(p0, d.v, z, motivo); } finally { S.planFecha = F0; }
        const nuevo = S.rutas.find(r => S.pedidos.some(x => x.id === p0.id && x.ruta_id === r.id)); if (!nuevo) throw new Error('no se creó el viaje nuevo');
        await DB.update('pedidos', { id: p0.id }, { fecha_programada: F });
        await DB.audit('pedidos', 'asignacion', `${p0.numero_so} → ${nuevo.codigo} (viaje nuevo, ${fmtFecha(F)}) · motivo: ${motivo}`, ACTOR, false, p0.id);
        S.pedSel.delete(p0.id); d = nuevo; mov = mov.slice(1).map(p => S.pedidos.find(x => x.id === p.id) || p);
      }
      const fij = { fijado: true, fijado_por: ACTOR, fijado_en: new Date().toISOString() };
      await Promise.all(mov.map(async p => { addOrig(p); const o = asgRuta(p);
        await DB.update('pedidos', { id: p.id }, { ruta_id: d.id, estado: 'planificado', fecha_programada: d.fecha, causa: `Asignado a ${d.codigo} del ${fmtFecha(d.fecha)} (${motivo})`, ...fij, updated_at: new Date().toISOString() });
        await DB.audit('pedidos', 'asignacion', `${p.numero_so} ${o ? o.codigo + ' → ' : '→ '}${d.codigo} (${fmtFecha(d.fecha)}) · motivo: ${motivo}`, ACTOR, false, p.id);
        S.pedSel.delete(p.id); Object.assign(p, { ruta_id: d.id, estado: 'planificado', fecha_programada: d.fecha }, fij); }));
      for (const { r } of Object.values(origs)) { const rr = S.rutas.find(x => x.id === r.id); if (rr && rr.id !== d.id) await rehacerRuta(rr, motivo); }
      const dd = S.rutas.find(x => x.id === d.id); if (dd && mov.length) await rehacerRuta(dd, motivo);
      for (const { r, facs } of Object.values(origs)) if (r.id !== d.id && r.estado !== 'simulada' && r.conductor) await DB.notificar('telegram', r.conductor, 'conductor', `${r.codigo}: salen ${facs.length} factura(s)`, `${facs.join(', ')} ya no van en tu viaje ${r.codigo}: pasan a ${d.codigo} (${fmtFecha(d.fecha)}). Retira su mercancía del área ${r.color_nombre || ''}.`, 'cambio de ruta (B8)', r.id);
      const facs = mov.map(p => p.numero_factura || p.numero_so);
      if (mov.length && d.estado !== 'simulada') { if (d.conductor) await DB.notificar('telegram', d.conductor, 'conductor', `${d.codigo}: entran ${facs.length} factura(s)`, `${facs.join(', ')} entran a tu viaje ${d.codigo}: imprimir sus paquetes con color ${d.color_nombre || ''}.`, 'cambio de ruta (B8)', d.id);
        if (typeof mdAvisarAdicional === 'function') await mdAvisarAdicional(d.id, facs.join(', ')); }
    } catch (e) { $('asg-ok').disabled = false; return formError('asg-err', 'No se pudo asignar: ' + (e.message || e)); }
    closeModal(); toast(`${ok.length} paquete(s) → ${d.codigo} (${fmtFecha(d.fecha)})`); await loadAll(); render();
  };
}

/* Planificación: quitar del camión → elegible sin camión (uno o los marcados) */
async function quitarDelCamion(ids) {
  if (!exige('planificar')) return;
  const P = ids.map(id => S.pedidos.find(p => p.id === id)).filter(p => p && p.ruta_id);
  const ok = P.filter(p => editable(asgRuta(p))), sal = P.filter(p => !editable(asgRuta(p)));
  if (!ok.length) { toast('Los paquetes marcados ya salieron de bodega: los devuelve el conductor como «no entregada».'); return; }
  modal(`<h2>Quitar ${ok.length} ${ok.length === 1 ? 'paquete' : 'paquetes'} del camión</h2>
    <p class="mini" style="margin-top:0">Vuelven a <b>Elegible</b> sin camión: aparecen en Pedidos para asignarlos después, con «Encajar nuevos» o al rehacer la propuesta.</p>
    <ul class="mini" style="max-height:180px;overflow:auto;margin:4px 0 8px">${ok.map(p => `<li>${esc(p.numero_factura || p.numero_so)} · ${esc((cli(p.cliente_id) || {}).nombre || '')} · ${esc(asgRuta(p).codigo)} · B/. ${fmt(monto(p))}</li>`).join('')}</ul>
    ${sal.length ? `<div class="mini" style="color:#B45309">${sal.length} marcado(s) ya salieron de bodega y no se quitan.</div>` : ''}
    <label class="f">Motivo <span class="mini">(queda en la auditoría)</span><input id="qc-nota" maxlength="200" placeholder="Ej.: el cliente aún no confirma"></label>
    <div class="form-err" id="qc-err" hidden></div>
    <div class="row" style="justify-content:flex-end;margin-top:12px"><button class="btn sec" data-accion="cerrar">Cancelar</button><button class="btn" id="qc-ok">Quitar ${ok.length}</button></div>`);
  $('qc-ok').onclick = async () => {
    const nota = $('qc-nota').value.trim(); $('qc-ok').disabled = true; const porRuta = {};
    try {
      await Promise.all(ok.map(async p => { const r = asgRuta(p); const fac = p.numero_factura || p.numero_so;
        const causa = `Quitado de ${r.codigo} por ${ACTOR}${nota ? ' · ' + nota : ''}: elegible sin camión`;
        await DB.update('pedidos', { id: p.id }, { ruta_id: null, estado: 'elegible', causa, fijado: false, fijado_por: null, fijado_en: null, updated_at: new Date().toISOString() });
        await DB.audit('pedidos', 'quitado_camion', `${fac} (${p.numero_so}) sale de ${r.codigo} y queda elegible sin camión${nota ? ' · motivo: ' + nota : ''}`, ACTOR, false, p.id);
        (porRuta[r.id] = porRuta[r.id] || { r, facs: [] }).facs.push(fac); S.difSel.delete(p.id); Object.assign(p, { ruta_id: null, estado: 'elegible', causa, fijado: false }); }));
      for (const { r, facs } of Object.values(porRuta)) { const rr = S.rutas.find(x => x.id === r.id); if (rr) await rehacerRuta(rr, `${facs.length} factura(s) quitadas del camión`);
        if (r.estado !== 'simulada' && r.conductor) await DB.notificar('telegram', r.conductor, 'conductor', `${r.codigo}: salen ${facs.length} factura(s)`, `${facs.join(', ')} ya no van en tu viaje ${r.codigo}. Retira su mercancía del área ${r.color_nombre || ''} y devuélvela a bodega.`, 'factura quitada', r.id); }
    } catch (e) { $('qc-ok').disabled = false; return formError('qc-err', 'No se pudo quitar: ' + (e.message || e)); }
    closeModal(); toast(`${ok.length} paquete(s) quitados: quedan elegibles sin camión`); await loadAll(); render();
  };
}
