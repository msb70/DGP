/* encaje.js v1.4 · 10-dic-2026 (Miguel) · v1.4: también son candidatos los paquetes de una ruta que no está marcada en «Rutas de
   este día» si esa ruta ya tiene un camión ese día que se puede cambiar (caso real del 10-dic: marcadas R3 y R6, camiones de R1 y R2).
   v1.3 · v1.3: validación automática de los paquetes nuevos de Zoho (ver encValidarNuevos).
   v1.2 · v1.1: con el plan cerrado o con paquetes tardíos (hora de corte, plancierre.js) pide causa.
   v1.2: el aviso también reacciona a la sincronización ligera (sync_log «zoho_delta», cada 15 min) cuando trae cambios. · Planificación continua, fase 1.
   La planificación del día siguiente arranca hacia las 10:00 y durante el día siguen llegando paquetes de Zoho (cada hora).
   Antes había dos caminos: anexarlos uno a uno o rehacer la propuesta (que volvía a repartir todo lo del motor).
   F1 · Fijar: candado en cada viaje y en cada paquete de la propuesta. Lo fijado no lo toca «Generar propuesta» (app.js).
   F2 · Encajar nuevos: mete los paquetes elegibles sin camión en los viajes del día de SU ruta que tienen espacio (el que queda
        más justo, para no fragmentar), sin mover nada de lo ya asignado. Si no caben, propone un viaje nuevo con un vehículo
        libre. Lo que tampoco así entra queda en «No cabe» con acceso a «Asignar camión…». Siempre con vista previa.
        Al aplicar se recargan los datos y se recalcula sobre lo que hay en la base en ese momento: si otro usuario liberó un
        viaje o ya asignó un paquete, ese paquete no se aplica y se avisa.
   F3 · Aviso: cuando la sincronización con Zoho (botón o cada hora) trae datos nuevos, se recargan sin tocar la pantalla si
        hay una ventana abierta, y aparece un aviso con los paquetes sin camión de los días que ya tienen propuesta.
        No hace consultas propias: lee la última sincronización que ya conoce zohoboton.js (ZB.ult). */
const ENC = { vistoUlt: null, vistoDelta: null, cerradoClave: null, t: null };

// ===================== F1 · FIJAR =====================
async function fijarViaje(id) {
  if (!exige('planificar')) return;
  const r = S.rutas.find(x => x.id === id); if (!r || r.estado !== 'simulada') return;
  const v = !viajeFijado(r);
  try {
    await DB.update('rutas', { id: r.id }, { fijado: v }); r.fijado = v;
    await DB.audit('rutas', v ? 'fijar' : 'soltar', `${r.codigo}: ${v ? 'viaje fijado (rehacer la propuesta lo conserva con su camión)' : 'viaje soltado (rehacer la propuesta puede repartirlo)'}`, ACTOR, false, r.id);
    toast(v ? `${r.codigo} fijado: rehacer la propuesta no lo toca` : `${r.codigo} soltado`); render();
  } catch (e) { toast('No se pudo cambiar el candado del viaje: ' + (e.message || e)); }
}
async function fijarPaquete(id) {
  if (!exige('planificar')) return;
  const p = S.pedidos.find(x => x.id === id); if (!p || !p.ruta_id) return;
  const r = S.rutas.find(x => x.id === p.ruta_id) || {}; const v = !pedFijado(p);
  const patch = v ? { fijado: true, fijado_por: ACTOR, fijado_en: new Date().toISOString() } : { fijado: false, fijado_por: null, fijado_en: null };
  try {
    await DB.update('pedidos', { id: p.id }, patch); Object.assign(p, patch);
    await DB.audit('pedidos', v ? 'fijar' : 'soltar', `${p.numero_factura || p.numero_so} ${v ? 'fijado en' : 'soltado de'} ${r.codigo || 'su viaje'}`, ACTOR, false, p.id);
    toast(v ? `${p.numero_factura || p.numero_so} fijado en ${r.codigo || 'su camión'}` : `${p.numero_factura || p.numero_so} soltado`); render();
  } catch (e) { toast('No se pudo cambiar el candado del paquete: ' + (e.message || e)); }
}

// ===================== F2 · ENCAJAR NUEVOS =====================
/* Candidatos del día F: elegibles, sin camión, cuya fecha de entrega no es posterior a F y cuya ruta sale F (no retiro).
   «Sale F» = marcada en Rutas de este día (o por su día), o con algún camión de esa ruta el día F que aún se puede cambiar. */
/* 11-dic-2026 (Miguel) · otras = true: «Encajar de otras fechas»: paquetes sin camión de OTROS días que podrían ir en los
   viajes de F: elegibles con fecha de entrega posterior (se adelantan) y diferidos programados a otro día. */
function encCandidatos(F, otras = false) {
  const conCamion = new Set(encDestinos(F).map(r => r.zona_codigo));
  return S.pedidos.filter(p => {
    if (p.ruta_id) return false;
    const fe = fechaEntregaPed(p);
    if (otras) { if (!((p.estado === 'elegible' && fe && fe > F) || (p.estado === 'diferido' && (p.fecha_programada || '') !== F))) return false; }
    else { if (p.estado !== 'elegible') return false; if (fe && fe > F) return false; }
    const zc = zonaPed(p); if (!zc) return !otras;   // sin ruta: se lista en «No cabe» para resolverlo a mano
    const z = zona(zc); return !!z && z.tipo !== 'retiro' && (saleDia(z, F) || conCamion.has(zc));
  });
}
/* Destinos: viajes del día F que aún se pueden cambiar (no liberados ni en ruta). */
const encDestinos = F => S.rutas.filter(r => r.fecha === F && editable(r) && !CERRADAS.includes(r.estado));
/* Hora en que se creó la propuesta del día: los paquetes importados después son «nuevos». */
const encInicioPlan = F => { const t = encDestinos(F).map(r => r.created_at).filter(Boolean).sort()[0]; return t || null; };
const encEsNuevo = (p, F) => { const t0 = encInicioPlan(F); return !!(t0 && p.created_at && p.created_at > t0); };

/* Calcula dónde va cada paquete. soloIds: limita los candidatos (al aplicar, los que marcó el usuario). */
function encCalcular(F, soloIds, otras = false) {
  let cands = encCandidatos(F, otras); if (soloIds) cands = cands.filter(p => soloIds.has(p.id));
  cands.sort((a, b) => (+a.prioridad || 3) - (+b.prioridad || 3) || monto(b) - monto(a));   // urgentes y grandes primero
  const viajes = encDestinos(F).map(r => { const base = S.pedidos.filter(p => p.ruta_id === r.id); return { r, v: veh(r.vehiculo_id) || {}, zona: r.zona_codigo || '', base, nuevos: [], t: totalesDe(base) }; });
  const ocup = new Set(S.rutas.filter(r => (r.fecha === F && !CERRADAS.includes(r.estado)) || ocupaVehiculo(r, F)).map(r => r.vehiculo_id));
  const libres = S.vehiculos.filter(v => usarEnPlan(v) && maximoDe(v) > 0 && !ocup.has(v.id)).sort((a, b) => maximoDe(a) - maximoDe(b));
  const flota = S.vehiculos.filter(v => usarEnPlan(v) && maximoDe(v) > 0);
  const noCabe = [], pend = cands.slice();
  for (const p of cands) {
    pend.splice(pend.indexOf(p), 1);
    const zc = zonaPed(p);
    if (!zc) { noCabe.push({ p, motivo: 'no tiene ruta de Zoho' }); continue; }
    // 15-dic-2026 (Miguel): retorno = volvió sin entregar y sigue en ese camión → al viaje de ese camión (aunque sea de otra ruta)
    // o, si el camión está libre, en un viaje nuevo con él. Si no se puede, sigue el reparto normal (ya va primero por prioridad).
    if (p.vehiculo_preferido) {
      const xr = viajes.find(x => x.v && x.v.id === p.vehiculo_preferido && cabe(x.t, x.v, p).valor && aptoVeh(x.v, p));
      if (xr) { xr.nuevos.push(p); xr.t = totalesDe(xr.base.concat(xr.nuevos)); continue; }
      const wr = libres.find(w => w.id === p.vehiculo_preferido && aptoVeh(w, p));
      if (wr) { libres.splice(libres.indexOf(wr), 1); viajes.push({ r: null, v: wr, zona: zc, base: [], nuevos: [p], t: totalesDe([p]) }); continue; }
    }
    const opts = viajes.filter(x => x.zona === zc && cabe(x.t, x.v, p).valor && aptoVeh(x.v, p));   // 11-dic: capota baja solo en panel de capota baja
    if (opts.length) {   // el que queda más justo (best fit): no se fragmenta el espacio libre
      const x = opts.sort((a, b) => (maximoDe(a.v) - monto(a.t)) - (maximoDe(b.v) - monto(b.t)))[0];
      x.nuevos.push(p); x.t = totalesDe(x.base.concat(x.nuevos)); continue;
    }
    if (!flota.some(v => cts(monto(p)) <= cts(maximoDe(v)))) { noCabe.push({ p, motivo: `la orden suma B/. ${fmt(monto(p))} y supera el máximo de cualquier camión seleccionado` }); continue; }
    // viaje nuevo: el vehículo libre más pequeño que lleve lo que falta de esa ruta; si ninguno, el más pequeño que lleve este paquete
    const resto = totalesDe([p, ...pend.filter(q => zonaPed(q) === zc)]);
    const v = libres.find(w => aptoVeh(w, p) && cts(monto(resto)) <= cts(maximoDe(w))) || libres.find(w => aptoVeh(w, p) && cts(monto(p)) <= cts(maximoDe(w)));
    if (!v) { noCabe.push({ p, motivo: p.capota_baja ? 'capota baja: no queda un vehículo de capota baja con espacio' : 'sus camiones del día van llenos y no queda un vehículo libre seleccionado' }); continue; }
    libres.splice(libres.indexOf(v), 1);
    viajes.push({ r: null, v, zona: zc, base: [], nuevos: [p], t: totalesDe([p]) });
  }
  return { viajes: viajes.filter(x => x.nuevos.length), noCabe, total: cands.length };
}

function encAbrir(otras = false) {
  if (otras !== true) otras = false;   // como onclick llega el evento
  if (!exige('planificar')) return;
  const F = planFecha(); if (F < hoy()) return toast('No se encaja en un día pasado.');
  if (!encDestinos(F).length) return toast('Ese día aún no tiene propuesta: usa «Generar propuesta».');
  const plan = encCalcular(F, null, otras);
  if (!plan.total) return toast(otras ? 'No hay paquetes de otras fechas que puedan ir ese día.' : 'No hay paquetes elegibles sin camión para ese día.');
  const nomZ = zc => ((zona(zc) || {}).nombre || zc || '').split(' ·')[0];
  const tardio = p => typeof pdTardio === 'function' && pdTardio(p, F), cerrado = typeof pdCerrado === 'function' && pdCerrado(F);
  const todos = plan.viajes.flatMap(x => x.nuevos), nTard = todos.filter(tardio).length, pideCausa = cerrado || nTard > 0;
  const lleno = (t, v) => `B/. ${fmt(monto(t))} de ${fmt(maximoDe(v))}`;
  const rutaP = p => zonaPed(p) || '';   // 11-dic-2026 (Miguel): la ruta visible en cada fila, filtro y orden por ruta
  const pillR = p => rutaP(p) ? `<span class="pill nodot" title="${esc(nomZ(rutaP(p)))}">${esc(rutaP(p))}</span> ` : '<span class="pill p-crit nodot">sin ruta</span> ';
  const fila = (p, extra = '') => `<tr><td><input type="checkbox" data-encsel="${p.id}"></td><td>${pillR(p)}<b>${esc((cli(p.cliente_id) || {}).nombre || '')}</b> <span class="mini">${esc([paqDe(p), facDe(p)].filter(Boolean).join(' · '))}</span>${otras ? ` <span class="pill p-warn nodot">${p.estado === 'diferido' ? 'diferido' : 'entrega'} ${esc(fmtFecha(p.fecha_programada || fechaEntregaPed(p) || ''))}</span>` : ''}${+p.prioridad === 1 ? ' <span class="pill p-crit nodot">urgente</span>' : ''}${encEsNuevo(p, F) ? ' <span class="pill p-info nodot">nuevo</span>' : ''}${tardio(p) ? ' <span class="pill p-warn nodot" title="Entró después de la hora de corte">tardío</span>' : ''}</td><td class="num">B/. ${fmt(monto(p))}</td>${extra}</tr>`;
  const bloque = x => { const antes = x.r ? totalesDe(x.base) : { valor: 0 };
    const tit = x.r ? `${esc(x.r.codigo)} · ${esc(x.v.placa || '')} · ${esc(nomZ(x.zona))}${x.r.estado !== 'simulada' ? ` <span class="pill p-warn nodot">${esc(x.r.estado)}: se avisa al conductor</span>` : ''}` : `Viaje nuevo · ${esc(nomZ(x.zona))} · ${esc(x.v.placa || '')} ${esc(x.v.nombre || tipoVeh(x.v.tipo))}`;
    return `<div style="margin-top:10px" data-encz="${esc(x.zona || '')}"><div><b>${tit}</b> <span class="mini">${x.r ? lleno(antes, x.v) + ' → ' : ''}<b>${lleno(x.t, x.v)}</b></span></div>
      <div class="tw"><table><tbody>${x.nuevos.map(p => fila(p)).join('')}</tbody></table></div></div>`; };
  const ordZ = (a, b) => String(a.zona || 'ZZ').localeCompare(String(b.zona || 'ZZ'), 'es', { numeric: true }) || String((a.r || {}).codigo || '').localeCompare(String((b.r || {}).codigo || ''));
  const exist = plan.viajes.filter(x => x.r).sort(ordZ), nuevos = plan.viajes.filter(x => !x.r).sort(ordZ);
  const noCabe = plan.noCabe.slice().sort((a, b) => String(rutaP(a.p) || 'ZZ').localeCompare(String(rutaP(b.p) || 'ZZ'), 'es', { numeric: true }));
  const zonasL = [...new Set([...plan.viajes.map(x => x.zona || ''), ...noCabe.map(x => rutaP(x.p))])].sort((a, b) => String(a || 'ZZ').localeCompare(String(b || 'ZZ'), 'es', { numeric: true }));
  const nEnc = exist.reduce((s, x) => s + x.nuevos.length, 0), nNue = nuevos.reduce((s, x) => s + x.nuevos.length, 0);
  modal(`<h2 style="margin-bottom:2px">${otras ? 'Encajar de otras fechas' : 'Encajar paquetes nuevos'} · ${esc(fechaLarga(F))}</h2>
    <div class="mini">${otras ? 'Paquetes sin camión de otros días (con entrega posterior o diferidos) que caben en los viajes de su ruta de este día. <b>Marca los que quieras adelantar</b>: pasan a este día, sin mover nada de lo ya asignado.' : 'Se meten en los viajes de su ruta que tienen espacio, sin mover nada de lo que ya está asignado. <b>Marca los paquetes que quieras aplicar</b>.'}</div>
    ${zonasL.length > 1 ? `<div class="row" style="gap:8px;margin-top:10px;align-items:center"><b class="mini">Ruta</b><select id="enc-ruta"><option value="">Todas (${zonasL.length})</option>${zonasL.map(z => `<option value="${esc(z)}">${esc(z ? z + ' · ' + nomZ(z) : 'Sin ruta')}</option>`).join('')}</select></div>` : ''}
    ${exist.length ? `<h3 style="margin:14px 0 0">Se encajan en viajes existentes (${nEnc})</h3>${exist.map(bloque).join('')}` : ''}
    ${nuevos.length ? `<h3 style="margin:14px 0 0">Viajes nuevos (${nNue} ${nNue === 1 ? 'paquete' : 'paquetes'} en ${nuevos.length} ${nuevos.length === 1 ? 'viaje' : 'viajes'})</h3>${nuevos.map(bloque).join('')}` : ''}
    ${noCabe.length ? `<h3 style="margin:14px 0 0">No cabe (${noCabe.length})</h3><div class="mini">Resuélvelos a mano: «Asignar camión…» permite cualquier camión del día, también de otra ruta.</div>
      <div class="tw"><table><tbody>${noCabe.map(({ p, motivo }) => `<tr data-encz="${esc(rutaP(p))}"><td>${pillR(p)}<b>${esc((cli(p.cliente_id) || {}).nombre || '')}</b> <span class="mini">${esc([paqDe(p), facDe(p)].filter(Boolean).join(' · '))}</span></td><td class="mini">${esc(motivo)}</td><td><button class="btn sec xs" data-encres="${p.id}">Asignar camión…</button></td></tr>`).join('')}</tbody></table></div>` : ''}
    ${pideCausa && plan.viajes.length ? `<div class="alert warn" style="margin-top:12px"><span class="dot"></span><div><b>${cerrado ? 'El plan de este día está cerrado' : `${nTard} ${nTard === 1 ? 'paquete llegó' : 'paquetes llegaron'} después de la hora de corte`}</b><div class="mini">Indica la causa: queda en cada paquete y en la auditoría.</div></div></div>
      <label class="f" style="margin-top:6px">Causa *<input id="enc-causa" maxlength="200" placeholder="Ej.: pedido urgente del cliente, autorizado por ventas"></label>` : ''}
    <div class="form-err" id="enc-err" hidden></div>
    <div class="row" style="justify-content:flex-end;margin-top:14px"><button class="btn sec" data-accion="cerrar">Cancelar</button>${plan.viajes.length ? `<button class="btn sec" id="enc-todos">Marcar todos</button>` : ''}${plan.viajes.length ? `<button class="btn" id="enc-go">Aplicar</button>` : ''}</div>`);
  document.querySelectorAll('[data-encres]').forEach(b => b.onclick = () => { closeModal(); resolverExcepcion(b.dataset.encres); });
  // 11-dic-2026 (Miguel): nada viene marcado; «Marcar todos» alterna
  const visibles = () => [...document.querySelectorAll('[data-encsel]')].filter(c => !c.closest('[data-encz]') || !c.closest('[data-encz]').hidden);
  const cuenta = () => { const g = $('enc-go'); if (g) { const n = document.querySelectorAll('[data-encsel]:checked').length; g.textContent = n ? `Aplicar (${n})` : 'Aplicar'; } };
  document.querySelectorAll('[data-encsel]').forEach(c => c.onchange = cuenta);
  const bt = $('enc-todos'); if (bt) bt.onclick = () => { const cs = visibles(); const on = cs.some(c => !c.checked); cs.forEach(c => c.checked = on); bt.textContent = on ? 'Desmarcar todos' : 'Marcar todos'; cuenta(); };
  const fr = $('enc-ruta'); if (fr) fr.onchange = () => { const z = fr.value; document.querySelectorAll('[data-encz]').forEach(el => el.hidden = !!z && el.dataset.encz !== z); if (bt) bt.textContent = visibles().some(c => !c.checked) ? 'Marcar todos' : 'Desmarcar todos'; };   // lo marcado en otra ruta se conserva: «Aplicar (n)» lo cuenta
  const go = $('enc-go'); if (go) go.onclick = async () => {
    const sel = new Set([...document.querySelectorAll('[data-encsel]')].filter(c => c.checked).map(c => c.dataset.encsel));
    if (!sel.size) return formError('enc-err', 'Marca al menos un paquete.');
    const causa = $('enc-causa') ? $('enc-causa').value.trim() : '';
    if ((cerrado || todos.some(p => sel.has(p.id) && tardio(p))) && causa.length < 3) return formError('enc-err', 'Escribe la causa.', 'enc-causa');
    go.disabled = true; closeModal(); await encAplicar(F, sel, causa, otras);
  };
}

async function encAplicar(F, sel, causa, otras = false) {
  const cz = (otras ? ' de otras fechas' : '') + (causa ? ` · ${causa}` : '');
  if (!exige('planificar')) return;
  const msg = $('plan-msg'); if (msg) msg.innerHTML = '<div class="note">Encajando paquetes y recalculando las secuencias…</div>';
  try {
    await loadAll();                                   // datos frescos: otro usuario pudo liberar un viaje o asignar un paquete
    const plan = encCalcular(F, sel, otras); const fp = otras ? { fecha_programada: F } : {};   // adelantados: su fecha pasa a F
    const aplicados = new Set(plan.viajes.flatMap(x => x.nuevos.map(p => p.id)));
    const rechazados = [...sel].filter(id => !aplicados.has(id));
    const publicar = S.rutas.some(r => r.fecha === F && r.estado !== 'simulada' && !CERRADAS.includes(r.estado));
    const creadas = [], tocadas = [];
    for (const x of plan.viajes) {
      if (x.r) {
        await actualizarEnLote('pedidos', x.nuevos.map(p => ({ id: p.id, ruta_id: x.r.id, estado: 'planificado', causa: `Encajado en ${x.r.codigo} (encajar nuevos${cz})`, fijado: false, ...fp })));
        tocadas.push(x.r.id); continue;
      }
      // viaje nuevo: misma forma que los del motor (origen motor, sin fijar)
      const z = x.zona, zz = zona(z) || {}, v = x.v, preest = /^R\d+$/.test(z);
      const r = { id: DB.uuid(), codigo: codigoViaje(z, F, S.rutas, creadas), fecha: F, vehiculo_id: v.id, conductor: v.conductor, ayudante: v.ayudante, zona_codigo: z, bodega_codigo: (S.bodega || {}).codigo || 'VA', estado: publicar ? 'publicada' : 'simulada', origen: 'motor', fijado: false, version: 1, cambios: 0, posiciones: 0, limite: null, hora_salida: R('hora_salida').valor || '07:00', color: preest && zz.color ? zz.color : v.color, color_nombre: preest ? (zz.nombre || '').split(' ·')[0] + ' · viaje adicional' : (v.color_nombre || ''), minimo: minimoDe(v) };
      Object.assign(r, totalesDe(x.nuevos)); r._ped = x.nuevos; r.bajo_minimo = cts(r.valor) < cts(r.minimo);
      await secuenciar(r); const paradas = r._stops; const { _ped, _stops, _serv, _km0, _km1, ...row } = r;
      await DB.insert('rutas', [row]); await DB.insert('paradas', paradas.map(s => Object.assign({ ruta_id: r.id }, s)));
      await actualizarEnLote('pedidos', x.nuevos.map(p => ({ id: p.id, ruta_id: r.id, estado: 'planificado', causa: `Encajado en el viaje nuevo ${r.codigo} con ${v.placa} (encajar nuevos${cz})`, fijado: false, ...fp })));
      creadas.push(r);
    }
    await loadAll();
    for (const id of tocadas) {                        // totales, secuencia y, si ya se publicó, versión y documentos
      const r = S.rutas.find(x => x.id === id); if (!r) continue;
      await rehacerRuta(r, 'encajar nuevos');
      if (r.estado !== 'simulada') {
        const nums = plan.viajes.find(x => x.r && x.r.id === id).nuevos.map(p => p.numero_factura || p.numero_so).join(', ');
        if (r.conductor) await DB.notificar('telegram', r.conductor, 'conductor', `${r.codigo} cambió (v${r.version})`, `${r.codigo} v${r.version}: entran ${nums}. Reimprimir sus paquetes con color ${r.color_nombre || ''}.`, 'encajar nuevos', r.id);
        if (typeof mdAvisarAdicional === 'function') await mdAvisarAdicional(r.id, nums);
      }
    }
    if (publicar) { await loadAll(); for (const c of creadas) { const rr = S.rutas.find(x => x.id === c.id); if (!rr) continue; await generarDocsRuta(rr); if (typeof mdAvisarAdicional === 'function') await mdAvisarAdicional(rr.id, c._ped.map(p => p.numero_factura || p.numero_so).join(', ')); } }
    const nA = aplicados.size;
    await DB.audit('rutas', 'encajar_nuevos', `${fmtFecha(F)}${otras ? ' (de otras fechas)' : ''}: ${nA} paquete(s) encajados · ${plan.viajes.filter(x => x.r).map(x => `${x.r.codigo} +${x.nuevos.length}`).join(', ') || 'ninguno en viajes existentes'}${creadas.length ? ` · viajes nuevos: ${creadas.map(r => r.codigo).join(', ')}` : ''}${rechazados.length ? ` · ${rechazados.length} no aplicados (cambió el estado o ya no cabían)` : ''}${causa ? ` · causa: ${causa}` : ''}`, ACTOR, false);
    if (msg) msg.innerHTML = `<div class="note">Encajados ${nA} paquete(s)${creadas.length ? ` · ${creadas.length} viaje(s) nuevo(s): ${esc(creadas.map(r => r.codigo).join(', '))}` : ''}${rechazados.length ? ` · <b>${rechazados.length} no se aplicaron</b>: alguien los asignó o liberó su viaje mientras tanto, o ya no cabían. Revisa «Elegibles sin camión».` : ''}</div>`;
    toast(`Encajados ${nA} paquete(s)`);
  } catch (e) { if (msg) msg.innerHTML = ''; toast('No se pudo encajar: ' + (e.message || e)); }
  await loadAll(); render();
}

// ===================== VALIDACIÓN AUTOMÁTICA (v1.3) =====================
/* 10-dic-2026 (Miguel): «que el sistema valide solo». Los paquetes que llegan de Zoho entran «Por validar» y, sin validar, no
   cuentan para «Encajar nuevos» ni para el aviso. Se validan solos con la MISMA regla que el botón «Validar elegibilidad»
   (evaluarCliente: crédito, dirección, ruta y monto mínimo con complemento de facturas del cliente):
   - solo paquetes de Zoho «Por validar», sin camión y creados en los últimos 3 días (no toca diferidos ni excepciones resueltas);
   - el cliente se evalúa con sus elegibles sin camión (para sumar complementarios), y solo se escriben las filas que cambian;
   - lo hace el navegador de cualquier usuario con permiso pedidos.validar que tenga la aplicación abierta: al abrirla y tras
     cada sincronización (cada 15 min). Si nadie la tiene abierta, se validan en cuanto alguien la abre. */
const encPendValidar = () => { const t0 = new Date(Date.now() - 3 * 864e5).toISOString(); return (S.pedidos || []).filter(p => p.estado === 'pendiente_validar' && !p.ruta_id && p.zoho_salesorder_id && (!p.created_at || p.created_at >= t0)); };
async function encValidarNuevos() {
  if (ENC.validando || typeof puede !== 'function' || !puede('pedidos.validar') || typeof evaluarCliente !== 'function') return 0;
  const pend = encPendValidar(); if (!pend.length) return 0;
  ENC.validando = true;
  try {
    const min = +R('monto_minimo').valor || 40, nuevos = new Set(pend.map(p => p.id)), upd = [], alertas = [];
    for (const cid of new Set(pend.map(p => p.cliente_id))) {
      const ps = S.pedidos.filter(p => p.cliente_id === cid && !p.ruta_id && (nuevos.has(p.id) || p.estado === 'elegible'));
      const antes = new Map(ps.map(p => [p.id, JSON.stringify([p.estado, p.causa || null, p.grupo || null])]));
      const r = evaluarCliente(cli(cid) || {}, ps, min);
      r.upd.forEach(u => { if (antes.get(u.id) !== JSON.stringify([u.estado, u.causa || null, u.grupo || null])) upd.push(u); });
      const nums = new Set(ps.filter(p => nuevos.has(p.id)).map(p => p.numero_so));
      alertas.push(...r.alertas.filter(a => [...nums].some(n => String(a[2]).startsWith(n + ' · '))));   // solo las de los paquetes nuevos
    }
    if (upd.length) await actualizarEnLote('pedidos', upd);
    for (const a of alertas) await DB.alerta(a[0], a[1], a[2], a[3], 'pedido', a[4]);
    const ex = pend.filter(p => p.estado === 'en_excepcion').length;
    await DB.audit('pedidos', 'validacion', `Validación automática de ${pend.length} paquete(s) nuevo(s) de Zoho: ${pend.length - ex} elegibles, ${ex} a bandeja de excepciones`, 'motor de reglas', true);
    return pend.length;
  } catch (e) { console.warn('validación automática', e); return 0; }
  finally { ENC.validando = false; }
}

// ===================== F3 · AVISO =====================
/* Días que ya tienen propuesta (hoy o después) con paquetes elegibles sin camión. */
function encPendientes() {
  const dias = [...new Set(S.rutas.filter(r => r.fecha >= hoy() && editable(r) && !CERRADAS.includes(r.estado)).map(r => r.fecha))].sort();
  return dias.map(F => { const L = encCandidatos(F); return { F, n: L.length, nuevos: L.filter(p => encEsNuevo(p, F)).length }; }).filter(x => x.n);
}
function encRender() {
  const F = planFecha(), b = $('b-encajar'), av = $('enc-aviso');
  const hay = F >= hoy() && encDestinos(F).length > 0, n = hay ? encCandidatos(F).length : 0;
  if (b) { b.hidden = !(hay && n && puede('planificar')); b.textContent = `Encajar nuevos (${n})`; if (!b.dataset.ok) { b.dataset.ok = 1; b.onclick = () => encAbrir(false); } }
  const bo = $('b-encajar-otras'), no = hay ? encCandidatos(F, true).length : 0;   // 11-dic-2026: de otras fechas
  if (bo) { bo.hidden = !(hay && no && puede('planificar')); bo.textContent = `Encajar de otras fechas (${no})`; if (!bo.dataset.ok) { bo.dataset.ok = 1; bo.onclick = () => encAbrir(true); } }
  if (av) {
    const nN = hay ? encCandidatos(F).filter(p => encEsNuevo(p, F)).length : 0;
    av.innerHTML = hay && n && puede('planificar') ? `<div class="alert info" style="margin-top:8px"><span class="dot"></span><div><b>${n} ${n === 1 ? 'paquete elegible' : 'paquetes elegibles'} sin camión para el ${esc(fmtFecha(F))}</b>${nN ? ` · ${nN} llegaron después de crear la propuesta` : ''}<div class="mini">«Encajar nuevos» los mete en los viajes de su ruta con espacio sin mover lo ya asignado. ${typeof pdCerrado === 'function' && pdCerrado(F) ? 'El plan está cerrado: encajar pide causa.' : '«Generar propuesta» reparte de nuevo todo lo que no esté fijado.'}</div></div></div>` : '';
  }
  encFlotante();
}
/* Aviso flotante (cualquier pantalla) tras una sincronización que dejó paquetes sin camión en días ya planificados. */
function encFlotante(forzar) {
  let el = $('enc-flot'); const P = puede('planificar') ? encPendientes() : [];
  const clave = P.map(x => x.F + ':' + x.n).join('|'), visible = !!(el && !el.hidden);
  if (!P.length || ENC.cerradoClave === clave) { if (el) el.hidden = true; return; }   // nada pendiente o ya lo cerró el usuario
  if (!forzar && !visible) return;                     // en cada render solo se actualiza si ya se ve; aparece tras sincronizar
  if (!el) { el = document.createElement('div'); el.id = 'enc-flot'; el.setAttribute('role', 'status'); el.style.cssText = 'position:fixed;right:18px;bottom:18px;z-index:1500;max-width:360px;background:#0F172A;color:#fff;border-radius:12px;padding:12px 14px;box-shadow:0 12px 30px -10px rgba(0,0,0,.5);font-size:14px'; document.body.appendChild(el); }
  const tot = P.reduce((s, x) => s + x.n, 0);
  el.innerHTML = `<div style="display:flex;justify-content:space-between;gap:10px"><b>Zoho trajo paquetes sin camión</b><button class="btn sec xs" id="enc-flot-x" title="Cerrar">×</button></div>
    <div class="mini" style="color:#CBD5E1;margin:4px 0 8px">${P.map(x => `${esc(fmtFecha(x.F))}: ${x.n}${x.nuevos ? ` (${x.nuevos} nuevos)` : ''}`).join(' · ')}</div>
    <button class="btn xs" id="enc-flot-go">Encajar ${tot === 1 ? 'el paquete' : `los ${tot}`} del ${esc(fmtFecha(P[0].F))}</button>`;
  el.hidden = false;
  $('enc-flot-x').onclick = () => { ENC.cerradoClave = clave; el.hidden = true; };
  $('enc-flot-go').onclick = () => { ENC.cerradoClave = clave; el.hidden = true; S.planFecha = P[0].F; nav('plan'); encAbrir(); };
}
/* Vigila la última sincronización que lee zohoboton.js (sin consultas propias). Al cambiar: recarga (si no hay una ventana
   abierta: se espera a que se cierre) y muestra el aviso. */
async function encVigilar() {
  try {
    if (document.visibilityState !== 'visible') return;
    let cambio = false;
    if (typeof ZB !== 'undefined') {                    // sincronización completa (botón o programada)
      if (ENC.vistoUlt === null) { if (ZB.ult) ENC.vistoUlt = ZB.ult; }   // la primera lectura no avisa (en demo no hay sincronización)
      else if (ZB.ult && ZB.ult !== ENC.vistoUlt && !ZB.corriendo) cambio = 'completa';
    }
    const d = await encUltimaDelta();                   // sincronización ligera: solo si trajo paquetes nuevos o cambiados
    if (d) { if (ENC.vistoDelta === null) ENC.vistoDelta = d.fin; else if (d.fin !== ENC.vistoDelta && (+d.creados || +d.actualizados)) cambio = cambio || 'ligera'; else if (d.fin !== ENC.vistoDelta && !$('modal').classList.contains('on')) ENC.vistoDelta = d.fin; }
    if ($('modal').classList.contains('on')) return;   // no pisar lo que el usuario está haciendo: se reintenta en 30 s
    if (!cambio) { if (await encValidarNuevos()) { await loadAll(); render(); encFlotante(true); } return; }   // al abrir: paquetes que ya esperaban
    if (typeof ZB !== 'undefined' && ZB.ult) ENC.vistoUlt = ZB.ult; if (d) ENC.vistoDelta = d.fin;
    await loadAll(); if (await encValidarNuevos()) await loadAll(); render(); encFlotante(true);
  } catch (e) { console.warn('encaje aviso', e); }
  finally { clearTimeout(ENC.t); ENC.t = setTimeout(encVigilar, 30000); }
}
/* Última pasada de la sincronización ligera (una fila; solo en conexión a la base y como mucho cada 60 s). */
async function encUltimaDelta() {
  const sb = DB.getMode && DB.getMode() === 'supabase' && DB.client ? DB.client() : null; if (!sb) return null;
  if (ENC.deltaT && Date.now() - ENC.deltaT < 55000) return ENC.deltaUlt || null; ENC.deltaT = Date.now();
  try { const { data } = await sb.from('sync_log').select('fin,creados,actualizados').eq('sistema', 'zoho_delta').not('fin', 'is', null).order('fin', { ascending: false }).limit(1); ENC.deltaUlt = (data || [])[0] || null; } catch (e) { ENC.deltaUlt = null; }
  return ENC.deltaUlt;
}
setTimeout(encVigilar, 5000);
