/* DGP · Flota para la planificación y simulación animada del llenado y del recorrido.
   - Cada vehículo tiene estado activo / inactivo (vehiculos.activo, se guarda en la base y se audita).
   - De los activos, el planificador marca cuáles se usan hoy (por defecto todos). La selección se recuerda en este navegador.
   - El motor de rutas (planificar en app.js) solo usa los vehículos activos y seleccionados.
   - Simulación: por ruta de Zoho, cada camión se llena pedido por pedido (orden de carga = inverso de la entrega)
     mostrando lo que queda libre; después recorre la ruta y descarga en cada parada. */
const FLOTA = {
  excl: (() => { try { return new Set(JSON.parse(localStorage.getItem('dgp_plan_excluir') || '[]')); } catch (e) { return new Set(); } })(),
  sim: { abierta: false, grupo: '__todas', vel: 1, token: 0, fase: 'lista' }
};
const usarEnPlan = v => v && v.activo !== false && !FLOTA.excl.has(v.id);
function guardarExcl() { try { localStorage.setItem('dgp_plan_excluir', JSON.stringify([...FLOTA.excl])); } catch (e) { /* sin almacenamiento: solo esta sesión */ } }
const SIM_REDUCIR = () => window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches;
const simEspera = ms => new Promise(r => setTimeout(r, SIM_REDUCIR() ? 0 : ms / FLOTA.sim.vel));
const rutaViva = r => !['cerrada', 'conciliada'].includes(r.estado);
// Rutas que cuentan para el día de planificación elegido: la propuesta de ese día y lo publicado que ocupa el vehículo ese día.
const rutaDelPlan = r => { const F = typeof planFecha === 'function' ? planFecha() : hoy(); return r.estado === 'simulada' ? (r.fecha || F) === F : (typeof ocupaVehiculo === 'function' ? ocupaVehiculo(r, F) : rutaViva(r)); };
const n0 = x => (+x || 0).toLocaleString('es-PA', { maximumFractionDigits: 0 });
const n2 = x => (+x || 0).toLocaleString('es-PA', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

/* ---------- Panel de flota ---------- */
function renderFlotaPlan() {
  const box = $('plan-flota-card'); if (!box) return;
  const vs = S.vehiculos.slice().sort((a, b) => (a.activo === false) - (b.activo === false) || maximoDe(b) - maximoDe(a) || String(a.placa).localeCompare(b.placa));
  const act = vs.filter(v => v.activo !== false), sel = act.filter(usarEnPlan);
  const tot = sel.reduce((t, v) => ({ max: t.max + maximoDe(v), min: t.min + minimoDe(v) }), { max: 0, min: 0 });
  const edita = puede('catalogo.editar');
  const uso = v => S.rutas.filter(r => r.vehiculo_id === v.id && rutaDelPlan(r));
  const tile = v => {
    const on = v.activo !== false, us = usarEnPlan(v), rs = uso(v);
    const pub = rs.find(r => r.estado !== 'simulada'), prop = rs.find(r => r.estado === 'simulada');
    const fill = r => Math.round(llenadoDe(r, v) * 100);
    const estado = !on ? '<span class="pill p-mut nodot">Inactivo</span>' : pub ? `<span class="pill p-info nodot" title="Ya publicado: no entra en una nueva propuesta">${esc(pub.codigo)} · ${rpillTxt(pub.estado)}</span>` : prop ? `<span class="pill ${fill(prop) > 100 ? 'p-crit' : 'p-ok'} nodot">${esc(prop.codigo)} · ${fill(prop)} % lleno</span>` : us ? '<span class="pill p-ok nodot">Disponible</span>' : '<span class="pill p-warn nodot">No se usa hoy</span>';
    return `<div class="ft ${on ? '' : 'off'} ${on && !us ? 'nouse' : ''}" style="--vc:${v.color || '#64748B'}">
      <div class="ft-hd"><span class="swatch" style="background:${v.color || '#64748B'}"></span><div style="min-width:0"><b>${esc(v.placa)}</b> <span class="mini">${esc(tipoVeh(v.tipo))}</span><div class="mini ell">${esc(v.nombre || '')}${v.conductor ? ' · ' + esc(v.conductor) : ''}</div></div>${estado}</div>
      <div class="ft-cap"><span title="Monto máximo de órdenes que lleva (límite de llenado)"><b>B/. ${n0(maximoDe(v))}</b> máx.</span><span title="Venta mínima de la ruta (aviso, no bloquea)"><b>B/. ${n0(minimoDe(v))}</b> mín.</span><span class="mini" title="Referencia física (no limita la carga)">${n0(v.cap_cajas)} cj · ${n0(v.cap_peso_kg)} kg</span></div>
      <div class="ft-ft">
        <label class="sw" title="${edita ? 'Activo / inactivo en la flota (se guarda para todos)' : 'Solo quien edita catálogos cambia el estado'}"><input type="checkbox" data-fact="${v.id}" ${on ? 'checked' : ''} ${edita ? '' : 'disabled'}><i></i><span>${on ? 'Activo' : 'Inactivo'}</span></label>
        <label class="chk ${on ? '' : 'dis'}"><input type="checkbox" data-fuse="${v.id}" ${us ? 'checked' : ''} ${on ? '' : 'disabled'}> Usar en la propuesta</label>
        ${edita ? `<button class="btn xs sec" data-fcap="${v.id}">Capacidad</button>` : ''}
      </div></div>`;
  };
  box.innerHTML = `<div class="hd"><div><h2>Flota para esta planificación</h2><div class="sub">Todos los vehículos con su capacidad. Solo los <b>activos</b> pueden usarse; de ellos, marca cuáles entran en la propuesta (por defecto, todos). El estado activo se guarda en la base; la selección de hoy, en este navegador.</div></div>
    <div class="row"><button class="btn xs sec" id="fl-todos">Usar todos los activos</button><button class="btn xs sec" id="fl-ninguno">Ninguno</button></div></div>
    <div class="ft-sum"><span><b>${act.length}</b> activos de ${vs.length}</span><span><b>${sel.length}</b> en la propuesta</span><span>Capacidad seleccionada: <b>B/. ${fmt(tot.max)}</b> en órdenes (mínimo para justificar las rutas: B/. ${fmt(tot.min)})</span></div>
    <div class="ft-grid">${vs.map(tile).join('') || '<div class="empty">No hay vehículos en el catálogo.</div>'}</div>`;
  box.querySelectorAll('[data-fuse]').forEach(c => c.onchange = () => { if (c.checked) FLOTA.excl.delete(c.dataset.fuse); else FLOTA.excl.add(c.dataset.fuse); guardarExcl(); renderFlotaPlan(); notaFlota(); });
  box.querySelectorAll('[data-fact]').forEach(c => c.onchange = () => cambiarActivo(c.dataset.fact, c.checked, c));
  box.querySelectorAll('[data-fcap]').forEach(b => b.onclick = () => editarCapacidad(b.dataset.fcap));
  $('fl-todos').onclick = () => { act.forEach(v => FLOTA.excl.delete(v.id)); guardarExcl(); renderFlotaPlan(); notaFlota(); };
  $('fl-ninguno').onclick = () => { act.forEach(v => FLOTA.excl.add(v.id)); guardarExcl(); renderFlotaPlan(); notaFlota(); };
  notaFlota();
  const bs = $('b-sim'); if (bs) bs.disabled = !S.rutas.some(r => rutaViva(r) && rutaDelPlan(r) && S.pedidos.some(p => p.ruta_id === r.id));
  renderFueraPlan(); renderResumenPlan(); if (typeof renderComprasPlan === 'function') renderComprasPlan();
  if (FLOTA.sim.abierta && FLOTA.sim.fase !== 'corriendo') simPintar(false);
}
const rpillTxt = e => ({ simulada: 'propuesta', pendiente_autorizacion: 'por autorizar', autorizada: 'autorizada', publicada: 'publicada', liberada: 'liberada', en_ruta: 'en ruta' }[e] || e);
function notaFlota() {
  const el = $('plan-flota'); if (!el) return;
  const pub = new Set(S.rutas.filter(r => r.estado !== 'simulada' && rutaDelPlan(r)).map(r => r.vehiculo_id));
  const act = S.vehiculos.filter(v => v.activo !== false), sel = act.filter(usarEnPlan);
  el.textContent = `Flota activa ${act.length} · en la propuesta ${sel.length} · libres para planificar ${sel.filter(v => !pub.has(v.id)).length} · capacidad por monto: panel B/. ${fmt(R('minimo_ruta').panel || 2500)}–${fmt(R('maximo_ruta').panel || 3500)}, camión B/. ${fmt(R('minimo_ruta').camion || 5000)}–${fmt(R('maximo_ruta').camion || 8000)} (mínimo–máximo)`;
}
async function cambiarActivo(id, activo, input) {
  if (!exige('catalogo.editar')) { input.checked = !activo; return; }
  const v = veh(id); if (!v) return;
  const prop = S.rutas.filter(r => r.vehiculo_id === id && r.estado === 'simulada');
  const pub = S.rutas.filter(r => r.vehiculo_id === id && r.estado !== 'simulada' && rutaViva(r));
  if (!activo && pub.length && !confirm(`${v.placa} tiene rutas ya publicadas (${pub.map(r => r.codigo).join(', ')}). Esas rutas no cambian; solo deja de usarse en propuestas nuevas. ¿Desactivar?`)) { input.checked = true; return; }
  await DB.update('vehiculos', { id }, { activo });
  await DB.audit('vehiculos', activo ? 'activado' : 'desactivado', `${v.placa} ${v.nombre || ''}: ${activo ? 'activo' : 'inactivo'} para planificar`, ACTOR, false, id);
  if (activo) FLOTA.excl.delete(id); guardarExcl();
  toast(`${v.placa} ${activo ? 'activo' : 'inactivo'}${!activo && prop.length ? ' · está en la propuesta actual: vuelve a generarla' : ''}`);
  await loadAll(); render();
}
function editarCapacidad(id) {
  const v = veh(id); if (!v || !exige('catalogo.editar')) return;
  const f = (k, l, step) => `<label class="mini" style="display:block">${l}<input id="fc-${k}" type="number" min="0" step="${step}" value="${v[k] ?? ''}" style="width:100%"></label>`;
  modal(`<h2 style="margin-bottom:4px">Capacidad de ${esc(v.placa)}</h2><p class="mini" style="margin-top:0">${esc(v.nombre || '')} · ${esc(tipoVeh(v.tipo))}. La capacidad se mide en <b>monto de las órdenes (B/.)</b>: el motor llena el vehículo hasta el máximo; el mínimo es la venta que justifica la ruta (solo avisa). Cajas, peso y volumen son referencia y no limitan.</p>
    <div class="grid g2" style="gap:10px">${f('cap_valor', 'Monto máximo de órdenes (B/.) · vacío = regla general', 1)}${f('min_valor', 'Venta mínima de la ruta (B/.) · vacío = regla general', 1)}${f('cap_cajas', 'Cajas (referencia)', 1)}${f('cap_peso_kg', 'Peso (kg, referencia)', 1)}${f('cap_volumen_m3', 'Volumen (m³, referencia)', 0.1)}</div>
    <div class="row" style="justify-content:flex-end;margin-top:14px"><button class="btn sec" data-accion="cerrar">Cancelar</button><button class="btn" id="fc-ok">Guardar</button></div>`);
  $('fc-ok').onclick = async () => {
    const val = k => { const x = $('fc-' + k).value; return x === '' ? null : +x; };
    const nv = { cap_valor: val('cap_valor'), min_valor: val('min_valor'), cap_cajas: val('cap_cajas'), cap_peso_kg: val('cap_peso_kg'), cap_volumen_m3: val('cap_volumen_m3') };
    if (Object.values(nv).some(x => x != null && x < 0)) { toast('Ningún valor puede ser negativo'); return; }
    if (nv.cap_valor != null && nv.cap_valor <= 0) { toast('El monto máximo debe ser mayor que cero (déjalo vacío para usar la regla general)'); return; }
    const mx = nv.cap_valor ?? maximoDe(Object.assign({}, v, { cap_valor: null })), mn = nv.min_valor ?? minimoDe(Object.assign({}, v, { min_valor: null }));
    if (mn > mx) { toast(`El mínimo (B/. ${fmt(mn)}) no puede ser mayor que el máximo (B/. ${fmt(mx)})`); return; }
    if (nv.cap_cajas != null) nv.cap_cajas = Math.round(nv.cap_cajas);
    const antes = `máx ${v.cap_valor ?? 'regla'}/mín ${v.min_valor ?? 'regla'}/${v.cap_cajas} cajas/${v.cap_peso_kg} kg/${v.cap_volumen_m3} m³`;
    await DB.update('vehiculos', { id }, nv);
    await DB.audit('vehiculos', 'capacidad', `${v.placa}: ${antes} → máx ${nv.cap_valor ?? 'regla'}/mín ${nv.min_valor ?? 'regla'}/${nv.cap_cajas} cajas/${nv.cap_peso_kg} kg/${nv.cap_volumen_m3} m³`, ACTOR, false, id);
    closeModal(); toast('Capacidad guardada. Vuelve a generar la propuesta para aplicarla.'); await loadAll(); render();
  };
}

/* ---------- Lo que no entra en la propuesta y por qué ---------- */
const FUERA = {
  no_cabe: ['No cabe en ningún vehículo', 'p-crit', 'La orden sola supera el monto máximo (B/.) del vehículo de mayor capacidad seleccionado: hay que dividirla.'],
  sin_vehiculo: ['Sin vehículo libre', 'p-warn', 'Cabría en un vehículo, pero los seleccionados ya llegaron a su monto máximo o están reservados para otras rutas de hoy.'],
  excepcion: ['Bloqueado en validación', 'p-crit', 'No pasó la validación (monto mínimo, crédito, dirección); no entra en la planificación.'],
  otro_dia: ['Sale otro día', 'p-info', 'Su ruta de Zoho no sale hoy (regla «rutas_por_dia»).'],
  retiro: ['Retiro en bodega', 'p-mut', 'Ruta 9: el cliente lo retira; no va en camión.'],
  otro: ['Diferido', 'p-mut', 'Diferido manualmente o por otra causa.'],
  sin_plan: ['Elegible sin camión', 'p-info', 'Elegible, pero quedó fuera de la propuesta (se validó después o se quitó de un camión): vuelve a generar la propuesta o anéxalo a un camión de su ruta.']
};
function motivoFuera(p) {
  const c = p.causa || '';
  if (p.estado === 'en_excepcion') return 'excepcion';
  if (/^(No cabe|Excede la capacidad)/.test(c)) return 'no_cabe';
  if (/^Sin vehículo/.test(c)) return 'sin_vehiculo';
  if (/se planifica ese día/.test(c)) return 'otro_dia';
  if (/^Retiro en bodega/.test(c)) return 'retiro';
  if (p.estado === 'diferido') return 'otro';
  if (p.estado === 'elegible') return 'sin_plan';
  return null;
}
/* 4-dic-2026: totales de la propuesta del día: lo planificado (pedidos y B/.) y lo que no entra (pedidos y B/., por motivo). */
function renderResumenPlan() {
  const box = $('plan-resumen'); if (!box) return; const F = planFecha();
  const viajes = S.rutas.filter(r => r.fecha === F); if (!viajes.length) { box.innerHTML = ''; return; }
  const ids = new Set(viajes.map(r => r.id)); const plan = S.pedidos.filter(p => ids.has(p.ruta_id));
  const fuera = S.pedidos.filter(p => !p.ruta_id && ['elegible', 'diferido', 'en_excepcion', 'pendiente_validar'].includes(p.estado) && zona(zonaPed(p)).tipo !== 'retiro' && pedDelDia(p, F));
  const B = L => fmt(L.reduce((s, p) => s + +p.valor, 0));
  const por = {}; fuera.forEach(p => { const k = p.estado === 'pendiente_validar' ? 'sin_validar' : (motivoFuera(p) || 'otro'); (por[k] = por[k] || []).push(p); });
  const nom = k => k === 'sin_validar' ? ['Sin validar', 'p-warn'] : (FUERA[k] || ['Otro', 'p-mut']);
  const sobre = viajes.filter(r => cts(monto(r)) > cts(maximoDe(veh(r.vehiculo_id) || {}))).length;
  box.innerHTML = `<div class="grid g4" style="margin-top:12px">
    <div class="tile"><div class="l">Pedidos planificados</div><div class="v">${plan.length}</div><div class="s">B/. ${B(plan)} · ${viajes.length} ${viajes.length === 1 ? 'viaje' : 'viajes'}${sobre ? ` · ${sobre} sobre el máximo (con consentimiento)` : ''}</div></div>
    <div class="tile"><div class="l">No entran en la propuesta</div><div class="v" style="color:${fuera.length ? '#B91C1C' : 'inherit'}">${fuera.length}</div><div class="s">B/. ${B(fuera)}</div></div>
    <div class="tile" style="grid-column:span 2"><div class="l">Por qué no entran</div><div class="s" style="display:flex;flex-wrap:wrap;gap:6px;margin-top:6px">${Object.keys(por).length ? Object.entries(por).sort((a, b) => b[1].length - a[1].length).map(([k, L]) => `<span class="pill ${nom(k)[1]} nodot">${esc(nom(k)[0])}: ${L.length} · B/. ${B(L)}</span>`).join('') : '<span class="pill p-ok nodot">Todo lo del día está planificado</span>'}</div></div></div>`;
}
function renderFueraPlan() {
  const box = $('plan-fuera'); if (!box) return;
  const hayProp = S.rutas.some(r => r.estado === 'simulada' && rutaDelPlan(r));
  // 5-dic-2026: solo pedidos del día elegido (rutas que salen ese día); antes salían todas las rutas
  const F = planFecha(); const fuera = S.pedidos.filter(p => !p.ruta_id && ['diferido', 'en_excepcion', 'elegible'].includes(p.estado) && pedDelDia(p, F)).map(p => ({ p, k: motivoFuera(p) })).filter(x => x.k);
  if (!hayProp && !fuera.some(x => ['no_cabe', 'sin_vehiculo'].includes(x.k))) { box.style.display = 'none'; box.innerHTML = ''; return; }
  box.style.display = '';
  const grupos = Object.keys(FUERA).map(k => ({ k, items: fuera.filter(x => x.k === k).map(x => x.p) })).filter(g => g.items.length);
  const cap = grupos.filter(g => ['no_cabe', 'sin_vehiculo'].includes(g.k)); const tc = totalesDe(cap.flatMap(g => g.items));
  const destinos = S.rutas.filter(editable);
  const fila = (p, k) => { const c = cli(p.cliente_id) || {}; const z = zona(zonaPed(p)); const dz = destinos.filter(r => r.fecha === planFecha() && (!zonaPed(p) || r.zona_codigo === zonaPed(p)));   // 4-dic-2026: solo camiones de su ruta
    // 4-dic-2026: también los que no caben o no tienen espacio, con consentimiento (se pide al elegir un camión lleno)
    const accion = !['no_cabe', 'sin_vehiculo', 'otro', 'sin_plan'].includes(k) || !puede('planificar') ? '' : dz.length ? `<select class="xs" data-fanexar="${p.id}"><option value="">Anexar a un camión de su ruta…</option>${dz.map(r => { const v = veh(r.vehiculo_id) || {}; const lleno = !cabe(r, v, p).valor; return `<option value="${r.id}">${esc(r.codigo)} · ${esc(v.placa || '')} · ${lleno ? 'sin espacio · con consentimiento' : `libre B/. ${fmt(maximoDe(v) - monto(r))}`}</option>`; }).join('')}</select>` : `<button class="btn xs sec" data-fviaje="${p.id}" title="Su ruta no tiene camión este día: crear un viaje (con consentimiento si supera el máximo)">Asignar camión…</button>`;
    return `<tr><td class="code"><b>${esc(p.numero_factura || p.numero_so)}</b><br><span class="mini">${esc(p.numero_so)}</span></td><td>${esc(c.nombre || '')}</td><td><span class="pill nodot" style="background:${z.color};color:${claroHex(z.color) ? '#0F172A' : '#fff'}">${esc((z.nombre || '').split(' ·')[0])}</span></td><td class="num">${n0(p.cajas)}</td><td class="num">${f1(p.peso_kg)}</td><td class="num">${fmt(monto(p))}</td><td class="note">${esc(p.causa || FUERA[k][2])}</td><td>${accion}</td></tr>`; };
  const tabla = g => `<div class="tw"><table><thead><tr><th>Factura</th><th>Cliente</th><th>Ruta</th><th class="num">Cajas</th><th class="num">Kg</th><th class="num">B/.</th><th>Por qué</th><th></th></tr></thead><tbody>${g.items.sort((a, b) => +b.valor - +a.valor).map(p => fila(p, g.k)).join('')}</tbody></table></div>`;
  box.innerHTML = `<div class="hd"><div><h2>Lo que no entra en la propuesta del ${esc(fechaLarga(F))}</h2><div class="sub">Cada pedido que se queda en bodega, con el motivo concreto. Los de capacidad se resuelven activando o marcando más vehículos (arriba), anexándolos a una ruta con espacio o corrigiendo el pedido en Zoho.</div></div>
    ${cap.length ? `<span class="pill p-crit nodot">${(n => n === 1 ? '1 pedido no cabe' : n + ' pedidos no caben')(cap.reduce((s, g) => s + g.items.length, 0))} · ${n0(tc.cajas)} cajas · ${n0(tc.peso_kg)} kg · B/. ${fmt(tc.valor)}</span>` : '<span class="pill p-ok nodot">Todo lo que sale hoy cabe en los camiones</span>'}</div>
    ${grupos.map(g => { const t = totalesDe(g.items); const abierto = ['no_cabe', 'sin_vehiculo'].includes(g.k); return `<details class="fuera" ${abierto ? 'open' : ''}><summary><span class="pill ${FUERA[g.k][1]} nodot">${FUERA[g.k][0]}</span> <b>${g.items.length}</b> ${g.items.length === 1 ? 'pedido' : 'pedidos'} · ${n0(t.cajas)} cajas · ${n0(t.peso_kg)} kg · B/. ${fmt(t.valor)} <span class="mini">— ${FUERA[g.k][2]}</span></summary>${tabla(g)}</details>`; }).join('') || '<div class="empty">Todos los pedidos elegibles están en la propuesta.</div>'}`;
  box.querySelectorAll('[data-fanexar]').forEach(x => x.onchange = () => x.value && anexarConsentido(x.dataset.fanexar, x.value, 'anexo de pedido que no entraba en la propuesta'));
  box.querySelectorAll('[data-fviaje]').forEach(b => b.onclick = () => resolverExcepcion(b.dataset.fviaje));
}

/* ---------- Datos de la simulación ---------- */
function capDe(v) { return { valor: maximoDe(v) }; }                // 3-dic-2026: capacidad por monto de las órdenes
function fraccion(t, cap) { return cap.valor ? monto(t) / cap.valor : 0; }      //
function llenadoDe(r, v) { return fraccion(totalesDe(S.pedidos.filter(p => p.ruta_id === r.id)), capDe(v || veh(r.vehiculo_id) || {})); }
function viajeSim(r) {
  const v = veh(r.vehiculo_id) || {}; const cap = capDe(v);
  const st = S.paradas.filter(p => p.ruta_id === r.id && p.tipo === 'entrega').sort((a, b) => a.secuencia - b.secuencia);
  let entrega = st.map(s => ({ s, p: S.pedidos.find(x => x.id === s.pedido_id) })).filter(x => x.p);
  S.pedidos.filter(p => p.ruta_id === r.id && !entrega.some(x => x.p.id === p.id)).forEach(p => entrega.push({ s: null, p }));
  const carga = entrega.slice().reverse();                       // se carga primero lo que se entrega último (sale por la puerta al final)
  let acc = { valor: 0, valor_neto: 0, peso_kg: 0, volumen_m3: 0, cajas: 0 }, prev = 0;
  const pasos = carga.map((x, i) => {
    acc = { valor: acc.valor + +x.p.valor, valor_neto: cts(acc.valor_neto + neto(x.p)) / 100, peso_kg: acc.peso_kg + +x.p.peso_kg, volumen_m3: acc.volumen_m3 + +x.p.volumen_m3, cajas: acc.cajas + +x.p.cajas };
    const f = fraccion(acc, cap); const paso = { i, p: x.p, s: x.s, c: cli(x.p.cliente_id) || {}, acc: Object.assign({}, acc), f, ancho: Math.max(0, f - prev) }; prev = f; return paso;
  });
  const lim = pasos.length ? 'el monto máximo' : '';
  return { r, v, cap, pasos, final: prev, lim, entrega };
}
function gruposSim() {
  const rs = S.rutas.filter(r => rutaViva(r) && rutaDelPlan(r) && S.pedidos.some(p => p.ruta_id === r.id));   // 5-dic-2026: solo el día elegido
  return gruposRuta(rs);
}

/* ---------- Pintado ---------- */
function simAbrir(auto) {
  const c = $('plan-sim'); if (!c) return;
  if (!gruposSim().length) { toast('Genera la propuesta primero'); return; }
  FLOTA.sim.abierta = true; c.style.display = '';
  simPintar(false);
  c.scrollIntoView({ behavior: SIM_REDUCIR() ? 'auto' : 'smooth', block: 'start' });
  if (auto) simCargar();
}
function simPintar(vacio) {
  const c = $('plan-sim'); if (!c) return;
  const gs = gruposSim(); if (!gs.length) { c.style.display = 'none'; FLOTA.sim.abierta = false; return; }
  if (FLOTA.sim.grupo !== '__todas' && !gs.some(g => g.z === FLOTA.sim.grupo)) FLOTA.sim.grupo = '__todas';
  const vis = FLOTA.sim.grupo === '__todas' ? gs : gs.filter(g => g.z === FLOTA.sim.grupo);
  const usados = new Set(S.rutas.filter(rutaViva).map(r => r.vehiculo_id));
  const sinCarga = S.vehiculos.filter(v => usarEnPlan(v) && !usados.has(v.id));
  const vel = FLOTA.sim.vel;
  c.innerHTML = `<div class="hd"><div><h2>Simulación: llenado de camiones y recorrido</h2><div class="sub">Cada camión se llena pedido por pedido en el orden de carga (primero lo que se entrega de último). La barra muestra el monto cargado (B/.) frente al máximo del vehículo y lo que queda libre. Después el camión recorre la ruta y descarga en cada parada.</div></div>
    <div class="row"><button class="btn sm" id="sim-cargar">▶ Cargar camiones</button><button class="btn sm info" id="sim-rec">🚚 Recorrer ruta</button><button class="btn sm sec" id="sim-fin">Ver resultado</button>
    <label class="mini">Velocidad <select class="xs" id="sim-vel">${[0.5, 1, 2, 4].map(x => `<option value="${x}" ${x === vel ? 'selected' : ''}>${x}×</option>`).join('')}</select></label><button class="btn sm sec" id="sim-x" title="Cerrar simulación">✕</button></div></div>
    <div class="tabs" id="sim-tabs"><button data-g="__todas" class="${FLOTA.sim.grupo === '__todas' ? 'on' : ''}">Todas las rutas</button>${gs.map(g => `<button data-g="${esc(g.z)}" class="${FLOTA.sim.grupo === g.z ? 'on' : ''}"><span class="swatch" style="background:${g.zona.color || '#64748B'}"></span>${esc((g.zona.nombre || g.z).split(' ·')[0])}</button>`).join('')}</div>
    ${vis.map(g => `<div class="sim-grupo">${cabeceraRuta(g)}<div class="sim-trips">${g.rutas.map(r => tarjetaSim(viajeSim(r), g, vacio)).join('')}</div>${quedanEnBodega(g)}</div>`).join('')}
    ${sinCarga.length ? `<div class="sim-grupo"><div class="grupo-ruta" style="display:flex;gap:10px;align-items:center;margin:14px 0 2px;padding:8px 12px;border-left:6px solid #94A3B8;background:#94A3B814;border-radius:8px"><b>Vehículos seleccionados sin carga</b><span class="mini">quedan libres hoy</span></div><div class="sim-trips">${sinCarga.map(v => `<div class="sim-trip libre" style="--vc:${v.color || '#94A3B8'}"><div class="sim-th"><b>${esc(v.placa)}</b> <span class="mini">${esc(tipoVeh(v.tipo))} · ${esc(v.conductor || '')}</span></div>${camion({ v, cap: capDe(v), pasos: [], final: 0 }, true)}<div class="sim-left">Libre: <b>B/. ${fmt(maximoDe(v))}</b> en órdenes</div></div>`).join('')}</div></div>` : ''}`;
  $('sim-cargar').onclick = () => simCargar(); $('sim-rec').onclick = () => simRecorrer(); $('sim-fin').onclick = () => { FLOTA.sim.token++; FLOTA.sim.fase = 'lista'; simPintar(false); };
  $('sim-vel').onchange = e => { FLOTA.sim.vel = +e.target.value; };
  $('sim-x').onclick = () => { FLOTA.sim.token++; FLOTA.sim.fase = 'lista'; FLOTA.sim.abierta = false; c.style.display = 'none'; c.innerHTML = ''; };
  c.querySelectorAll('#sim-tabs [data-g]').forEach(b => b.onclick = () => { FLOTA.sim.token++; FLOTA.sim.fase = 'lista'; FLOTA.sim.grupo = b.dataset.g; simPintar(false); });
}
function quedanEnBodega(g) {
  const ps = S.pedidos.filter(p => !p.ruta_id && zonaPed(p) === g.z && ['no_cabe', 'sin_vehiculo'].includes(motivoFuera(p))); if (!ps.length) return '';
  const t = totalesDe(ps);
  return `<div class="sim-fuera"><b>Se ${ps.length === 1 ? 'queda' : 'quedan'} en bodega: ${ps.length} ${ps.length === 1 ? 'pedido' : 'pedidos'} · B/. ${fmt(t.valor)}</b><ul>${ps.sort((a, b) => +b.valor - +a.valor).map(p => `<li><span class="code">${esc(p.numero_factura || p.numero_so)}</span> ${esc(((cli(p.cliente_id) || {}).nombre || '').slice(0, 28))} · ${n0(p.cajas)} cj — <span class="mini">${esc(p.causa || '')}</span></li>`).join('')}</ul></div>`;
}
function camion(t, vacio) {
  const esc100 = Math.max(1, t.final);                          // si se pasa del 100 %, el contenedor se encoge para que se vea el exceso
  const anchoCaja = 100 / esc100;
  const bloques = t.pasos.map(x => {
    const ini = x.f - x.ancho, sobre = x.f > 1 + 1e-9;
    return `<i class="blk ${sobre ? 'over' : ''} ${vacio ? 'pend' : ''}" data-blk="${x.p.id}" style="right:${(ini / esc100) * 100}%;width:${Math.max(0.6, (x.ancho / esc100) * 100)}%;--h:${(x.i * 47) % 360}" title="${esc(x.p.numero_factura || x.p.numero_so)} · ${esc(x.c.nombre || '')} · B/. ${fmt(monto(x.p))} · ${x.p.cajas} cajas"><span>${x.ancho / esc100 > 0.07 ? esc((x.p.numero_factura || x.p.numero_so || '').slice(-6)) : ''}</span></i>`;
  }).join('');
  const pct = Math.round((vacio ? 0 : t.final) * 100);
  return `<div class="truck ${pct > 100 ? 'excede' : ''}"><div class="t-body"><div class="t-box"><div class="t-lim" style="width:${anchoCaja}%"></div>${bloques}<b class="t-pct">${pct} %</b></div><div class="t-cab"><i></i></div></div><div class="t-wheels"><i></i><i></i><i></i></div></div>`;
}
function medidores(t, acc) {
  const b = (l, x, m, u, dec) => { const pc = m ? Math.min(100, x / m * 100) : 0; const q = m - x; return `<div><div class="cap"><span>${l} <span class="code">${dec ? n2(x) : n0(x)}/${dec ? n2(m) : n0(m)}${u ? ' ' + u : ''}</span></span><b class="code ${q < 0 ? 'neg' : ''}">${q < 0 ? 'excede ' + (dec ? n2(-q) : n0(-q)) : 'queda ' + (dec ? n2(q) : n0(q))}</b></div><div class="bar ${pc >= 100 ? 'c' : pc >= 85 ? 'w' : ''}"><i style="width:${pc}%"></i></div></div>`; };
  const m = t.cap.valor, x = monto(acc), pc = m ? Math.min(100, x / m * 100) : 0, q = m - x;
  return `<div><div class="cap"><span>B/. <span class="code">${fmt(x)}/${fmt(m)}</span></span><b class="code ${q < -0.005 ? 'neg' : ''}">${q < -0.005 ? 'excede ' + fmt(-q) : 'queda ' + fmt(q)}</b></div><div class="bar ${pc >= 100 ? 'c' : pc >= 85 ? 'w' : ''}"><i style="width:${pc}%"></i></div></div><div class="mini">Referencia: ${n0(acc.cajas)} cajas · ${n0(acc.peso_kg)} kg · ${n2(acc.volumen_m3)} m³</div>`;
}
function tarjetaSim(t, g, vacio) {
  const r = t.r, v = t.v; const fin = t.pasos.length ? t.pasos[t.pasos.length - 1].acc : { cajas: 0, peso_kg: 0, volumen_m3: 0, valor: 0, valor_neto: 0 };
  const acc = vacio ? { cajas: 0, peso_kg: 0, volumen_m3: 0, valor: 0, valor_neto: 0 } : fin;
  const min = +r.minimo || minimoDe(v);
  return `<div class="sim-trip" id="st-${r.id}" style="--vc:${r.color || v.color || '#64748B'}">
    <div class="sim-th"><span class="swatch" style="background:${r.color || v.color}"></span><b>${esc(r.codigo)}</b> <span class="mini">${esc(viajeDe(g, r))} · ${esc(v.placa || '')} ${esc(tipoVeh(v.tipo))} · ${esc(r.conductor || '')}</span><span class="sim-st" data-st>${vacio ? 'en bodega' : t.final > 1 ? 'excede capacidad' : 'cargado'}</span></div>
    <div class="sim-stage">${camion(t, vacio)}<div class="sim-meters" data-met>${medidores(t, acc)}</div></div>
    <div class="sim-left" data-left>${resumenQueda(t, acc, min, vacio)}</div>
    <div class="sim-cols"><div class="sim-list"><div class="mini sim-cap">Orden de carga (pedido por pedido)</div><ol>${t.pasos.map(x => `<li class="${vacio ? '' : 'on'}" data-row="${x.p.id}"><span class="k">${x.i + 1}</span><span class="nm"><b>${esc(x.p.numero_factura || x.p.numero_so)}</b> ${esc((x.c.nombre || '').slice(0, 30))}${x.s ? ` <span class="mini">· entrega #${x.s.secuencia}${x.s.eta ? ' ' + x.s.eta : ''}</span>` : ''}</span><span class="code">B/. ${fmt(monto(x.p))}</span><span class="code fl ${x.f > 1 ? 'neg' : ''}">${Math.round(x.f * 100)} %</span></li>`).join('')}</ol></div>
    <div class="sim-map" data-map>${mapaSim(t)}</div></div></div>`;
}
function resumenQueda(t, acc, min, vacio, hechos) {
  const q = t.cap.valor - monto(acc);
  const pct = Math.round(fraccion(acc, t.cap) * 100);
  const vn = monto(acc), venta = vacio ? '' : cts(vn) >= cts(min) ? `<span class="pill p-ok nodot">venta B/. ${fmt(vn)} ≥ mínimo</span>` : `<span class="pill p-warn nodot">venta B/. ${fmt(vn)} · faltan B/. ${fmt(min - vn)} para el mínimo</span>`;
  const cnt = vacio ? 0 : hechos ?? t.pasos.length;
  return `<span>${cnt} de ${t.pasos.length} pedidos · <b>${pct} %</b> ocupado${t.lim && !vacio ? ` (lo limita ${t.lim})` : ''}</span><span>${q < -0.005 ? 'Excede' : 'Queda libre'}: <b class="${q < -0.005 ? 'neg' : ''}">B/. ${fmt(Math.abs(q))}</b> de B/. ${fmt(t.cap.valor)}</span>${venta}`;
}
/* Mini mapa SVG del recorrido: calle (OSRM) si existe, paradas numeradas y bodega */
function proyeccion(t) {
  const B = S.bodega || {}; const st = t.entrega.filter(x => x.s && x.s.lat != null && !isNaN(+x.s.lat)).map(x => x.s);
  const geo = (t.r.geometria || []).filter(p => p && p[0] != null);
  const pts = [[+B.lat, +B.lng], ...st.map(s => [+s.lat, +s.lng]), ...geo.map(p => [+p[0], +p[1]])].filter(p => !isNaN(p[0]) && !isNaN(p[1]));
  if (pts.length < 2 || isNaN(+B.lat)) return null;
  const W = 320, H = 200, pad = 16; const lat0 = pts.reduce((s, p) => s + p[0], 0) / pts.length; const kx = Math.cos(lat0 * Math.PI / 180);
  const xs = pts.map(p => p[1] * kx), ys = pts.map(p => p[0]); const minX = Math.min(...xs), maxX = Math.max(...xs), minY = Math.min(...ys), maxY = Math.max(...ys);
  const k = Math.min((W - 2 * pad) / Math.max(maxX - minX, 1e-6), (H - 2 * pad) / Math.max(maxY - minY, 1e-6));
  const ox = (W - (maxX - minX) * k) / 2, oy = (H - (maxY - minY) * k) / 2;
  const P = (lat, lng) => [ox + (lng * kx - minX) * k, oy + (maxY - lat) * k];
  const b = P(+B.lat, +B.lng); const sp = st.map(s => ({ s, xy: P(+s.lat, +s.lng) }));
  // camino del camión: la geometría de calle si hay; si no, líneas rectas bodega → paradas → bodega
  let camino, idx;
  if (geo.length > 1) {
    camino = geo.map(p => P(+p[0], +p[1])); let desde = 0;
    idx = sp.map(x => { let best = desde, bd = Infinity; for (let i = desde; i < camino.length; i++) { const d = (camino[i][0] - x.xy[0]) ** 2 + (camino[i][1] - x.xy[1]) ** 2; if (d < bd) { bd = d; best = i; } } desde = best; return best; });
  } else { camino = [b, ...sp.map(x => x.xy), b]; idx = sp.map((_, i) => i + 1); }
  return { W, H, b, sp, camino, idx };
}
function mapaSim(t) {
  const m = proyeccion(t); if (!m) return '<div class="mini sim-nomap">Sin coordenadas suficientes para dibujar el recorrido.</div>';
  const col = t.r.color || t.v.color || '#2563EB'; const d = m.camino.map((p, i) => (i ? 'L' : 'M') + p[0].toFixed(1) + ' ' + p[1].toFixed(1)).join(' ');
  return `<svg viewBox="0 0 ${m.W} ${m.H}" class="sim-svg" role="img" aria-label="Recorrido de ${esc(t.r.codigo)}"><rect width="${m.W}" height="${m.H}" rx="10" fill="#F1F5F9"/>
    <path d="${d}" fill="none" stroke="${col}" stroke-opacity=".28" stroke-width="5" stroke-linecap="round" stroke-linejoin="round"/><path data-trail d="M${m.b[0]} ${m.b[1]}" fill="none" stroke="${col}" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"/>
    ${m.sp.map((x, i) => `<g data-stop="${x.s.pedido_id || i}" class="stp"><circle cx="${x.xy[0].toFixed(1)}" cy="${x.xy[1].toFixed(1)}" r="7" fill="#fff" stroke="${col}" stroke-width="2"/><text x="${x.xy[0].toFixed(1)}" y="${(x.xy[1] + 3).toFixed(1)}" text-anchor="middle" font-size="8" font-weight="700" fill="#0F172A">${x.s.secuencia}</text></g>`).join('')}
    <rect x="${m.b[0] - 7}" y="${m.b[1] - 7}" width="14" height="14" rx="3" fill="#0F172A"/><text x="${m.b[0]}" y="${m.b[1] + 3}" text-anchor="middle" font-size="8" fill="#fff" font-weight="700">B</text>
    <g data-truck transform="translate(${m.b[0]} ${m.b[1]})" style="display:none"><circle r="9" fill="${col}" stroke="#fff" stroke-width="2.5"/><path d="M-4.5 -2.5h5v5h-5z M0.5 -1h2.5l1.5 1.8v1.7h-4z" fill="#fff"/></g>
    <text data-clock x="10" y="18" font-size="11" font-family="JetBrains Mono,monospace" font-weight="700" fill="#0F172A">${esc(t.r.hora_salida || '07:00')}</text></svg>`;
}

/* ---------- Animaciones ---------- */
async function simCargar() {
  const tok = ++FLOTA.sim.token; FLOTA.sim.fase = 'corriendo'; simPintar(true);
  const gs = gruposSim(); const vis = FLOTA.sim.grupo === '__todas' ? gs : gs.filter(g => g.z === FLOTA.sim.grupo);
  const trips = vis.flatMap(g => g.rutas.map(r => viajeSim(r)));
  await Promise.all(trips.map((t, k) => cargarUno(t, tok, k * 180)));
  if (tok === FLOTA.sim.token) { FLOTA.sim.fase = 'cargado'; toast('Camiones cargados. Pulsa «Recorrer ruta» para ver la entrega.'); }
}
async function cargarUno(t, tok, retardo) {
  const card = $('st-' + t.r.id); if (!card) return; await simEspera(retardo); if (tok !== FLOTA.sim.token) return;
  const min = +t.r.minimo || minimoDe(t.v); const st = card.querySelector('[data-st]'); st.textContent = 'cargando…'; card.classList.add('activo');
  const pausa = Math.max(120, Math.min(650, 5200 / Math.max(1, t.pasos.length)));
  for (const x of t.pasos) {
    if (tok !== FLOTA.sim.token) return;
    const blk = card.querySelector(`[data-blk="${x.p.id}"]`); if (blk) { blk.classList.remove('pend'); blk.classList.add('drop'); }
    const row = card.querySelector(`[data-row="${x.p.id}"]`); if (row) { row.classList.add('on', 'hit'); setTimeout(() => row.classList.remove('hit'), 700 / FLOTA.sim.vel); const ol = row.parentElement; ol.scrollTop = row.offsetTop - ol.offsetTop - 40; }
    card.querySelector('.t-pct').textContent = Math.round(x.f * 100) + ' %';
    if (x.f > 1) card.querySelector('.truck').classList.add('excede');
    card.querySelector('[data-met]').innerHTML = medidores(t, x.acc);
    card.querySelector('[data-left]').innerHTML = resumenQueda(t, x.acc, min, false, x.i + 1);
    card.querySelector('.truck').classList.remove('bump'); void card.offsetWidth; card.querySelector('.truck').classList.add('bump');
    await simEspera(pausa);
  }
  st.textContent = t.final > 1 ? 'excede capacidad' : `cargado · ${Math.round(t.final * 100)} %`; card.classList.remove('activo');
}
async function simRecorrer() {
  if (FLOTA.sim.fase !== 'cargado') { FLOTA.sim.token++; FLOTA.sim.fase = 'lista'; simPintar(false); }
  const tok = ++FLOTA.sim.token; FLOTA.sim.fase = 'corriendo';
  const gs = gruposSim(); const vis = FLOTA.sim.grupo === '__todas' ? gs : gs.filter(g => g.z === FLOTA.sim.grupo);
  await Promise.all(vis.flatMap(g => g.rutas.map(r => viajeSim(r))).map((t, k) => recorrerUno(t, tok, k * 250)));
  if (tok === FLOTA.sim.token) { FLOTA.sim.fase = 'lista'; toast('Recorrido simulado completo'); }
}
function animarCamino(svgTruck, trail, camino, a, b, ms, tok) {
  return new Promise(res => {
    if (b <= a || SIM_REDUCIR()) { const p = camino[b] || camino[a]; svgTruck.setAttribute('transform', `translate(${p[0]} ${p[1]})`); trail.setAttribute('d', trail.getAttribute('d') + camino.slice(a + 1, b + 1).map(q => ` L${q[0].toFixed(1)} ${q[1].toFixed(1)}`).join('')); return res(); }
    const seg = []; let L = 0; for (let i = a; i < b; i++) { const d = Math.hypot(camino[i + 1][0] - camino[i][0], camino[i + 1][1] - camino[i][1]); seg.push(d); L += d; }
    const base = trail.getAttribute('d'); const t0 = performance.now(); const dur = ms / FLOTA.sim.vel;
    const paso = now => {
      if (tok !== FLOTA.sim.token) return res();
      const k = Math.min(1, (now - t0) / dur); let objetivo = L * k, i = 0; while (i < seg.length - 1 && objetivo > seg[i]) { objetivo -= seg[i]; i++; }
      const p0 = camino[a + i], p1 = camino[a + i + 1], u = seg[i] ? Math.min(1, objetivo / seg[i]) : 1;
      const x = p0[0] + (p1[0] - p0[0]) * u, y = p0[1] + (p1[1] - p0[1]) * u;
      svgTruck.setAttribute('transform', `translate(${x.toFixed(1)} ${y.toFixed(1)})`);
      trail.setAttribute('d', base + camino.slice(a + 1, a + i + 1).map(q => ` L${q[0].toFixed(1)} ${q[1].toFixed(1)}`).join('') + ` L${x.toFixed(1)} ${y.toFixed(1)}`);
      if (k < 1) requestAnimationFrame(paso); else { trail.setAttribute('d', base + camino.slice(a + 1, b + 1).map(q => ` L${q[0].toFixed(1)} ${q[1].toFixed(1)}`).join('')); res(); }
    };
    requestAnimationFrame(paso);
  });
}
async function recorrerUno(t, tok, retardo) {
  const card = $('st-' + t.r.id); if (!card) return; await simEspera(retardo); if (tok !== FLOTA.sim.token) return;
  const m = proyeccion(t); const svg = card.querySelector('.sim-svg'); const st = card.querySelector('[data-st]'); card.classList.add('activo');
  const min = +t.r.minimo || minimoDe(t.v);
  let abordo = t.pasos.length ? Object.assign({}, t.pasos[t.pasos.length - 1].acc) : { cajas: 0, peso_kg: 0, volumen_m3: 0, valor: 0, valor_neto: 0 };
  const truck = svg && svg.querySelector('[data-truck]'), trail = svg && svg.querySelector('[data-trail]'), clock = svg && svg.querySelector('[data-clock]');
  if (truck) truck.style.display = '';
  card.querySelector('.truck').classList.add('rueda');
  let pos = 0; const conCoord = m ? m.sp.map(x => x.s.pedido_id) : [];
  st.textContent = 'en ruta…';
  for (const x of t.entrega) {
    if (tok !== FLOTA.sim.token) return;
    const j = conCoord.indexOf(x.p.id);
    if (truck && j >= 0) { const dest = m.idx[j]; const km = +(x.s && x.s.km_tramo) || 3; await animarCamino(truck, trail, m.camino, pos, Math.max(pos, dest), Math.max(450, Math.min(1800, km * 120)), tok); pos = Math.max(pos, dest); const g = svg.querySelector(`[data-stop="${x.p.id}"]`); if (g) g.classList.add('ok'); }
    else await simEspera(350);
    if (tok !== FLOTA.sim.token) return;
    if (clock && x.s && x.s.eta) clock.textContent = x.s.eta;
    const blk = card.querySelector(`[data-blk="${x.p.id}"]`); if (blk) { blk.classList.remove('drop'); blk.classList.add('out'); }
    const row = card.querySelector(`[data-row="${x.p.id}"]`); if (row) { row.classList.add('entregado'); const ol = row.parentElement; ol.scrollTop = row.offsetTop - ol.offsetTop - 40; }
    abordo = { cajas: abordo.cajas - +x.p.cajas, peso_kg: abordo.peso_kg - +x.p.peso_kg, volumen_m3: abordo.volumen_m3 - +x.p.volumen_m3, valor: abordo.valor - +x.p.valor, valor_neto: cts(neto(abordo) - neto(x.p)) / 100 };
    card.querySelector('.t-pct').textContent = Math.round(Math.max(0, fraccion(abordo, t.cap)) * 100) + ' %';
    card.querySelector('[data-met]').innerHTML = medidores(t, abordo);
    const hechas = t.entrega.indexOf(x) + 1;
    card.querySelector('[data-left]').innerHTML = `<span>Entregados ${hechas} de ${t.entrega.length}${x.s && x.s.eta ? ' · ETA ' + x.s.eta : ''} · ${esc((cli(x.p.cliente_id) || {}).nombre || '')}</span><span>A bordo: <b>B/. ${fmt(monto(abordo))}</b> · ${n0(abordo.cajas)} cajas</span>`;
    await simEspera(260);
  }
  if (truck && m) await animarCamino(truck, trail, m.camino, pos, m.camino.length - 1, 900, tok);
  if (tok !== FLOTA.sim.token) return;
  if (clock && t.r.hora_fin_prevista) clock.textContent = t.r.hora_fin_prevista;
  card.querySelector('.truck').classList.remove('rueda'); card.classList.remove('activo');
  st.textContent = `de regreso ${t.r.hora_fin_prevista || ''} · ${f1(t.r.km_plan)} km`;
  card.querySelector('[data-left]').innerHTML = `<span>Ruta completa: ${t.entrega.length} entregas · ${f1(t.r.km_plan)} km · regreso ${esc(t.r.hora_fin_prevista || '—')}</span>${t.pasos.length ? (cts(monto(t.pasos[t.pasos.length - 1].acc)) >= cts(min) ? '<span class="pill p-ok nodot">cumple mínimo de venta</span>' : '<span class="pill p-warn nodot">bajo el mínimo de venta</span>') : ''}`;
}
if ($('b-sim')) $('b-sim').onclick = () => simAbrir(false);
window.usarEnPlan = usarEnPlan; window.renderFlotaPlan = renderFlotaPlan; window.simAbrir = simAbrir;

/* 11-dic-2026 (Miguel): editar (o crear) un vehículo completo desde el Catálogo. El conductor se cambia en «Cambio de conductor». */
function editarVehiculo(id) {
  if (!exige('catalogo.editar')) return;
  const v = id ? veh(id) : { activo: true, tipo: 'panel_baja' }; if (!v) return;
  const tx = (k, l, ph = '') => `<label class="mini" style="display:block">${l}<input id="ve-${k}" value="${esc(v[k] ?? '')}" placeholder="${esc(ph)}" style="width:100%"></label>`;
  const nu = (k, l, step = 1) => `<label class="mini" style="display:block">${l}<input id="ve-${k}" type="number" min="0" step="${step}" value="${v[k] ?? ''}" style="width:100%"></label>`;
  modal(`<h2 style="margin-bottom:4px">${id ? 'Editar vehículo ' + esc(v.placa) : 'Nuevo vehículo'}</h2>
    <p class="mini" style="margin-top:0">La capacidad se mide en monto de las órdenes (B/., con ITBMS). Vacío = regla general. El conductor se cambia en «Cambio de conductor».</p>
    <div class="grid g2" style="gap:10px">
      ${id ? `<label class="mini" style="display:block">Placa<input value="${esc(v.placa)}" disabled style="width:100%"></label>` : tx('placa', 'Placa *', 'DE1234')}
      ${tx('nombre', 'Nombre / modelo *', 'Nissan Urvan (1 t)')}
      <label class="mini" style="display:block">Tipo *<select id="ve-tipo" style="width:100%">${['camion', 'panel_alta', 'panel_baja', 'otro'].map(t => `<option value="${t}" ${v.tipo === t ? 'selected' : ''}>${esc(tipoVeh(t))}</option>`).join('')}</select></label>
      <label class="mini" style="display:block;padding-top:16px"><input type="checkbox" id="ve-activo" ${v.activo !== false ? 'checked' : ''}> Activo para planificar</label>
      ${nu('min_valor', 'Venta mínima del viaje (B/.)')}${nu('cap_valor', 'Monto máximo de órdenes (B/.)')}
      ${nu('cap_cajas', 'Cajas (referencia)')}${nu('cap_peso_kg', 'Peso kg (referencia)', 0.1)}
      ${nu('cap_volumen_m3', 'Volumen m³ (referencia)', 0.01)}${nu('cap_posiciones', 'Posiciones / pallets')}
      ${tx('ayudante', 'Ayudante')}${tx('color_nombre', 'Color (nombre)')}
      ${nu('anio', 'Año')}${tx('combustible', 'Combustible', 'diésel / gasolina')}
      ${nu('km_por_litro', 'Km por litro', 0.1)}${nu('costo_km', 'Costo por km (B/.)', 0.01)}
      ${nu('odometro_km', 'Odómetro (km)')}${tx('panapass_tag', 'Panapass')}
      ${tx('mes_placa', 'Mes de la placa')}${tx('municipio', 'Municipio')}
    </div>
    <h3 style="margin:14px 0 4px">Reglas de carga</h3>
    <div class="mini" style="margin-bottom:6px">Capota baja: los pedidos con «Capota Baja» en Zoho solo van en vehículos de tipo «Panel capota baja».</div>
    <label class="mini" style="display:block"><input type="checkbox" id="ve-prioriza_instalacion" ${v.prioriza_instalacion ? 'checked' : ''}> Toma primero los pedidos con «Instalación» (dispensadores)</label>
    <div class="mini" style="margin-top:8px"><b>Clientes fijos</b> · van primero en este vehículo (un viaje al día: el grupo de rutas donde más suman)</div>
    <div id="ve-fijos" class="row" style="gap:6px;flex-wrap:wrap;margin:4px 0"></div>
    <div class="row" style="gap:6px"><input id="ve-fijo-busca" list="ve-fijo-dl" placeholder="Escribe el nombre del cliente y pulsa Agregar" style="flex:1"><datalist id="ve-fijo-dl">${S.clientes.slice().sort((a, b) => (a.nombre || '').localeCompare(b.nombre || '', 'es')).map(c => `<option value="${esc(c.nombre || '')}">`).join('')}</datalist><button class="btn sec xs" id="ve-fijo-add">Agregar</button></div>
    <div class="grid g2" style="gap:10px;margin-top:8px">
      <label class="mini" style="display:block;padding-top:6px"><input type="checkbox" id="ve-fijos_sin_maximo" ${v.fijos_sin_maximo ? 'checked' : ''}> Los clientes fijos no respetan el monto máximo</label>
      ${tx('rutas_juntas', 'Rutas que puede juntar en un viaje', 'R1+R2 (varios grupos: R1+R2, R3+R4)')}
      ${nu('relleno_hasta', 'Completar con otros pedidos hasta (B/.) · vacío = su máximo')}
    </div>
    <div class="form-err" id="ve-err" hidden></div>
    <div class="row" style="justify-content:flex-end;margin-top:14px"><button class="btn sec" data-accion="cerrar">Cancelar</button><button class="btn" id="ve-ok">Guardar</button></div>`);
  let fijos = Array.isArray(v.clientes_fijos) ? v.clientes_fijos.slice() : [];
  const pintaFijos = () => { $('ve-fijos').innerHTML = fijos.map(id => `<span class="pill p-info nodot">${esc((cli(id) || {}).nombre || id)} <a href="#" data-vefq="${id}" title="Quitar">✕</a></span>`).join('') || '<span class="mini">Ninguno</span>';
    document.querySelectorAll('[data-vefq]').forEach(a => a.onclick = e => { e.preventDefault(); fijos = fijos.filter(x => x !== a.dataset.vefq); pintaFijos(); }); };
  pintaFijos();
  $('ve-fijo-add').onclick = () => { const n = $('ve-fijo-busca').value.trim(); const c = S.clientes.find(x => (x.nombre || '') === n) || S.clientes.find(x => (x.nombre || '').toLowerCase() === n.toLowerCase());
    if (!c) return toast('Elige un cliente de la lista'); if (!fijos.includes(c.id)) fijos.push(c.id); $('ve-fijo-busca').value = ''; pintaFijos(); };
  $('ve-ok').onclick = async () => {
    const t = k => { const x = ($('ve-' + k).value || '').trim(); return x || null; };
    const n = k => { const x = $('ve-' + k).value; return x === '' ? null : +x; };
    const nv = { nombre: t('nombre'), tipo: $('ve-tipo').value, activo: $('ve-activo').checked, ayudante: t('ayudante'), color_nombre: t('color_nombre'), combustible: t('combustible'),
      panapass_tag: t('panapass_tag'), mes_placa: t('mes_placa'), municipio: t('municipio'),
      min_valor: n('min_valor'), cap_valor: n('cap_valor'), cap_cajas: n('cap_cajas'), cap_peso_kg: n('cap_peso_kg'), cap_volumen_m3: n('cap_volumen_m3'), cap_posiciones: n('cap_posiciones'),
      anio: n('anio'), km_por_litro: n('km_por_litro'), costo_km: n('costo_km'), odometro_km: n('odometro_km'),
      relleno_hasta: n('relleno_hasta'), prioriza_instalacion: $('ve-prioriza_instalacion').checked, fijos_sin_maximo: $('ve-fijos_sin_maximo').checked, clientes_fijos: fijos,
      rutas_juntas: (t('rutas_juntas') || '').toUpperCase().replace(/\s+/g, '') || null };
    if (nv.rutas_juntas && !/^R\d+(\+R\d+)+(,R\d+(\+R\d+)+)*$/.test(nv.rutas_juntas)) return formError('ve-err', 'Rutas que puede juntar: usa el formato R1+R2 (varios grupos separados por coma).', 've-rutas_juntas');
    if (!nv.nombre) return formError('ve-err', 'Escribe el nombre o modelo.', 've-nombre');
    for (const k of ['relleno_hasta', 'min_valor', 'cap_valor', 'cap_cajas', 'cap_peso_kg', 'cap_volumen_m3', 'cap_posiciones', 'anio', 'km_por_litro', 'costo_km', 'odometro_km']) if (nv[k] != null && (isNaN(nv[k]) || nv[k] < 0)) return formError('ve-err', 'Ningún número puede ser negativo.', 've-' + k);
    if (nv.cap_valor != null && nv.cap_valor <= 0) return formError('ve-err', 'El monto máximo debe ser mayor que cero (vacío = regla general).', 've-cap_valor');
    const mx = nv.cap_valor ?? maximoDe(Object.assign({}, v, nv, { cap_valor: null })), mn = nv.min_valor ?? minimoDe(Object.assign({}, v, nv, { min_valor: null }));
    if (mx && mn > mx) return formError('ve-err', `El mínimo (B/. ${fmt(mn)}) no puede ser mayor que el máximo (B/. ${fmt(mx)}).`, 've-min_valor');
    ['cap_cajas', 'cap_posiciones', 'anio'].forEach(k => { if (nv[k] != null) nv[k] = Math.round(nv[k]); });
    try {
      if (id) {
        const txt = (k, x) => k === 'clientes_fijos' ? (x || []).map(id => (cli(id) || {}).nombre || id).join(', ') || '—' : x ?? '—';
        const cambios = Object.keys(nv).filter(k => JSON.stringify(v[k] ?? (k === 'clientes_fijos' ? [] : null)) !== JSON.stringify(nv[k] ?? (k === 'clientes_fijos' ? [] : null)) && String(v[k] ?? '') !== String(nv[k] ?? '')).map(k => `${k}: ${txt(k, v[k])} → ${txt(k, nv[k])}`);
        if (!cambios.length) { closeModal(); return; }
        const r = await DB.update('vehiculos', { id }, nv); if (DB.getMode() === 'supabase' && (!r || !r.length)) throw new Error('la base no aceptó el cambio');
        await DB.audit('vehiculos', 'edicion', `${v.placa}: ${cambios.join(' · ')}`, ACTOR, false, id);
      } else {
        const placa = (t('placa') || '').toUpperCase().replace(/\s+/g, '');
        if (placa.length < 3) return formError('ve-err', 'Escribe la placa.', 've-placa');
        if (S.vehiculos.some(x => (x.placa || '').toUpperCase() === placa)) return formError('ve-err', 'Ya existe un vehículo con esa placa.', 've-placa');
        const nid = DB.uuid(); await DB.insert('vehiculos', [Object.assign({ id: nid, placa }, nv)]);
        await DB.audit('vehiculos', 'creado', `${placa} ${nv.nombre} (${tipoVeh(nv.tipo)})`, ACTOR, false, nid);
      }
    } catch (e) { return formError('ve-err', 'No se pudo guardar: ' + (e.message || e)); }
    closeModal(); toast(id ? 'Vehículo guardado. Si cambiaste la capacidad o el tipo, vuelve a generar la propuesta.' : 'Vehículo creado'); await loadAll(); render();
  };
}
