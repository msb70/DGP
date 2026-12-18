/* DGP · Mesa de despacho (15-dic-2026, Miguel).
   Una sola ventana para que administración haga cualquier cambio sobre los viajes del día, sin saltar entre Manifiesto del día,
   Cambio de conductor, Configuración de rutas, Pedidos, Diferidos y Seguimiento.
   · Izquierda: los viajes del día agrupados por estado (por salir, liberados, en ruta, cerrados). Derecha: el viaje elegido con
     sus paradas y paquetes. Pestaña «Sin camión»: lo que falta por asignar. Pestaña «Intervenciones»: reporte de lo que se cambió.
   · Filtros por factura, orden, paquete, cliente, dirección, ruta, camión, conductor, ejecutivo, estado de la entrega y alertas.
   · Acciones (uno o varios paquetes a la vez): agregar a un camión, pasar a otro camión o a un viaje nuevo, quitar, diferir,
     cerrar un cliente, cambiar el conductor y cambiar el orden. Cada una pide un motivo del catálogo «Motivos de intervención».
   · Fase 1: viajes que aún no salen (reutiliza rehacerRuta, crearViajeManual, ccEjecutar y el guardado de Configuración de rutas).
   · Fase 2: viajes ya LIBERADOS o EN RUTA (permiso «mesa.operar»): la mercancía se mueve físicamente, así que se pide quién lo
     confirma en sitio; solo se tocan paradas pendientes, no se rehace la ruta y se avisa a los conductores y a bodega.
   · Todo queda en auditoría con valor_nuevo = { mesa, lote, tipo, motivo, área, viaje y estado }: de ahí sale el reporte.
   · v1.2 (18-dic-2026, Miguel): los paquetes «sin gestionar» (el conductor no cerró al cliente y el viaje ya se cerró) se pueden
     marcar como entregados: en «Sin camión» (uno o varios, de cualquier fecha) y con «Cerrar cliente» en un viaje cerrado.
     Pide «mesa.operar» y «seguimiento.incidencias». Usa registrar_entrega con cierre_admin: sin firma, con quién recibió y cómo se comprobó. */
const MS_F0 = () => ({ q: '', zonas: [], grupos: [], veh: '', cond: '', ejec: '', pest: '', alerta: '', flags: [] });
const MS = { fecha: '', tab: 'viajes', rid: '', sel: new Set(), sinSel: new Set(), destino: '', reord: null, todos: false, sinFecha: 'dia', sinEst: '',
  f: (() => { try { return Object.assign(MS_F0(), JSON.parse(localStorage.getItem('dgp_mesa_f') || '{}')); } catch (e) { return MS_F0(); } })(),
  itv: { desde: '', hasta: '', rows: null, cargando: false, tipo: '', area: '', usuario: '', estado: '', error: '' } };
if (typeof PERM !== 'undefined' && !PERM['mesa.operar']) PERM['mesa.operar'] = ['admin', 'gerente_operaciones'];
const MS_GRUPOS = [['porsalir', 'Por salir', ['simulada', 'aprobada', 'publicada', 'en_cargue']], ['liberada', 'Liberados', ['liberada']], ['en_ruta', 'En ruta', ['en_ruta']], ['cerrada', 'Cerrados', ['cerrada', 'conciliada']]];
const MS_FIN = ['atendida', 'parcial', 'no_entregada', 'reprogramada'];
const MS_TIPOS = { agregar: 'Agregar a un camión', pasar: 'Pasar a otro camión', quitar: 'Quitar del camión', diferir: 'Diferir a otra fecha', cerrar: 'Cerrar cliente', reabrir: 'Deshacer o corregir un cierre', conductor: 'Cambiar conductor', orden: 'Cambiar el orden' };
const MS_ACC = ['reasignacion', 'quitado_camion', 'diferido', 'cierre_administracion', 'mesa_conductor', 'mesa_orden', 'mesa_reabrir'];   // acciones de auditoría que escribe la mesa
const MS_SIN = ['elegible', 'diferido', 'en_excepcion', 'pendiente_validar', 'pendiente_autorizacion'];
const msGrupo = r => (MS_GRUPOS.find(g => g[2].includes(r.estado)) || MS_GRUPOS[0])[0];
const msSalio = r => !!r && ['liberada', 'en_ruta'].includes(r.estado);
const msCerrado = r => !!r && ['cerrada', 'conciliada', 'cancelada'].includes(r.estado);
const msEstTxt = r => ({ liberada: 'liberado', en_ruta: 'en ruta' }[r.estado] || 'por salir');
const msNorm = s => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
const msGuardarF = () => { try { localStorage.setItem('dgp_mesa_f', JSON.stringify(MS.f)); } catch (e) { } };
const msRuta = id => S.rutas.find(r => r.id === id) || null;
const msPed = id => S.pedidos.find(p => p.id === id) || null;
const msVehNom = v => !v ? 'Sin camión' : [v.nombre, v.placa].filter(Boolean).filter((x, i, a) => a.indexOf(x) === i).join(' · ');
const msZonaNom = z => ((zona(z) || {}).nombre || z || 'Sin ruta').split(' ·')[0];
const msFac = p => (p && (p.numero_factura || String(p.numero_so || '').split(' · ')[0])) || '';
const msPaq = p => { const x = String((p && p.numero_so) || '').split(' · '); return x.length > 1 ? x[1] : ''; };
const msViajes = () => S.rutas.filter(r => (r.fecha || hoy()) === MS.fecha).sort((a, b) => a.codigo.localeCompare(b.codigo, 'es', { numeric: true }));
const msParadas = r => S.paradas.filter(x => x.ruta_id === r.id && x.tipo !== 'almuerzo').sort((a, b) => a.secuencia - b.secuencia);
/* Monto del viaje. Antes de salir, la suma de sus paquetes; ya liberado, en ruta o cerrado manda rutas.valor: los paquetes
   entregados de órdenes viejas pueden no estar cargados en memoria y la suma se quedaría corta. */
const msMonto = r => { const s = S.pedidos.filter(p => p.ruta_id === r.id).reduce((t, p) => t + (+p.valor || 0), 0); return msSalio(r) || msCerrado(r) ? (+r.valor || s) : (s || +r.valor || 0); };
const msOperar = () => puede('mesa.operar');
const msMotivos = () => typeof motivosIntervencion === 'function' ? motivosIntervencion(S.motivosIntervencion || []) : [];
const msAreaNom = a => ((typeof MI_AREAS !== 'undefined' ? MI_AREAS : []).find(x => x[0] === a) || [])[1] || a || '';
const msFiltroPaq = () => !!(MS.f.q || MS.f.ejec || MS.f.pest || MS.f.flags.length);
const msNFiltros = () => (MS.f.q ? 1 : 0) + MS.f.zonas.length + MS.f.grupos.length + ['veh', 'cond', 'ejec', 'pest', 'alerta'].filter(k => MS.f[k]).length + MS.f.flags.length;

/* ---------- lectura ---------- */
function msProg(r) {
  const E = msParadas(r).filter(x => x.tipo === 'entrega'); const n = k => E.filter(x => k.includes(x.estado)).length;
  return { total: E.length, ok: n(['atendida']), parcial: n(['parcial']), no: n(['no_entregada', 'reprogramada']), sitio: n(['en_sitio']), pend: n(['pendiente']) };
}
function msAlertas(r) {
  const v = veh(r.vehiculo_id), m = msMonto(r), max = maximoDe(v), min = minimoDe(v), out = [], g = msGrupo(r), pr = msProg(r);
  if (!r.conductor && g !== 'cerrada') out.push(['sin_conductor', 'Sin conductor', 'p-crit']);
  if (max && cts(m) > cts(max)) out.push(['sobre_max', 'Sobre el máximo', 'p-crit']);
  if (g === 'porsalir' && cts(m) < cts(min) && !r.minimo_aceptado_por) out.push(['bajo_min', 'Bajo el mínimo', 'p-warn']);
  if (pr.no) out.push(['no_entregadas', `${pr.no} no ${pr.no === 1 ? 'entregada' : 'entregadas'}`, 'p-crit']);
  if (g === 'cerrada' && pr.pend + pr.sitio) out.push(['sin_cerrar', `${pr.pend + pr.sitio} sin cerrar`, 'p-warn']);
  if (S.pedidos.some(p => p.ruta_id === r.id && /^Agregado a mano a /.test(p.causa || '')) && g !== 'cerrada') out.push(['agregados', 'Agregados tras liberar', 'p-vio']);
  if (+r.cambios >= (+R('cambios_ruta').maximo_dia || 7)) out.push(['cambios', `${r.cambios} cambios`, 'p-warn']);
  return out;
}
const msHay = (p, c, s, r) => msNorm([p && p.numero_factura, p && p.numero_so, c && c.nombre, c && c.codigo, p && p.direccion_entrega, c && c.direccion, c && c.ejecutivo, s && s.referencia, s && s.lugar, r && r.codigo, r && r.conductor, r && (veh(r.vehiculo_id) || {}).placa, r && (veh(r.vehiculo_id) || {}).nombre, p && p.encomienda_empresa].filter(Boolean).join(' '));
function msPasaPaq(p, c, s, r) {
  const f = MS.f;
  if (f.q) { const h = msHay(p, c, s, r); if (!msNorm(f.q).split(/\s+/).filter(Boolean).every(t => h.includes(t))) return false; }
  if (f.ejec && ((c && c.ejecutivo) || '') !== f.ejec) return false;
  if (f.pest && s) { const e = s.estado === 'reprogramada' ? 'no_entregada' : s.estado; if (e !== f.pest) return false; }
  for (const k of f.flags) {
    if (k === 'capota' && !(p && p.capota_baja)) return false;
    if (k === 'instalacion' && !(p && p.instalacion)) return false;
    if (k === 'urgente' && !(p && +p.prioridad === 1)) return false;
    if (k === 'agregado' && !(p && /^Agregado a mano a /.test(p.causa || ''))) return false;
    if (k === 'retorno' && !(p && p.retorno_de)) return false;
  }
  return true;
}
const msItems = r => msParadas(r).map(s => ({ s, p: s.pedido_id ? msPed(s.pedido_id) : null, c: cli(s.cliente_id) || {} }));
function msPasaViaje(r) {
  const f = MS.f, v = veh(r.vehiculo_id);
  if (f.zonas.length && !f.zonas.includes(r.zona_codigo || '')) return false;
  if (f.grupos.length && !f.grupos.includes(msGrupo(r))) return false;
  if (f.veh && r.vehiculo_id !== f.veh) return false;
  if (f.cond && (r.conductor || '—') !== f.cond) return false;
  if (f.alerta && !msAlertas(r).some(a => a[0] === f.alerta) && !(f.alerta === 'cualquiera' && msAlertas(r).length)) return false;
  if (!msFiltroPaq()) return true;
  const it = msItems(r); if (it.some(x => msPasaPaq(x.p, x.c, x.s, r))) return true;
  return !!f.q && !f.ejec && !f.pest && !f.flags.length && !it.length && msNorm(f.q).split(/\s+/).filter(Boolean).every(t => msHay(null, null, null, r).includes(t));
}
const msSinCamion = () => S.pedidos.filter(p => (!p.ruta_id && MS_SIN.includes(p.estado)) || (typeof reproVuelto === 'function' && reproVuelto(p)));
function msFechaPed(p) { return p.fecha_programada || (typeof fechaEntregaPed === 'function' ? fechaEntregaPed(p) : null) || null; }
function msSinFiltrados() {
  return msSinCamion().filter(p => {
    const c = cli(p.cliente_id) || {}, f = MS.f, fp = msFechaPed(p);
    if (MS.sinFecha === 'dia' && fp && fp > MS.fecha) return false;
    if (MS.sinFecha === 'futuras' && !(fp && fp > MS.fecha)) return false;
    if (MS.sinEst && msSinEstado(p) !== MS.sinEst) return false;
    if (f.zonas.length && !f.zonas.includes(zonaPed(p) || '')) return false;
    return msPasaPaq(p, c, null, null);
  }).sort((a, b) => (msFechaPed(a) || '').localeCompare(msFechaPed(b) || '') || (zonaPed(a) || '').localeCompare(zonaPed(b) || '', 'es', { numeric: true }) || msFac(a).localeCompare(msFac(b)));
}
const msSinEstado = p => (typeof reproVuelto === 'function' && reproVuelto(p)) ? (p.estado === 'no_entregado' ? 'no_entregado' : 'sin_gestionar') : p.estado;
const MS_SIN_EST = { elegible: ['Elegible', 'p-ok'], diferido: ['Diferido', 'p-warn'], en_excepcion: ['En excepción', 'p-crit'], pendiente_validar: ['Por validar', 'p-mut'], pendiente_autorizacion: ['Pend. autorización', 'p-warn'], no_entregado: ['No entregado', 'p-crit'], sin_gestionar: ['Sin gestionar', 'p-warn'] };
const msAsignable = p => p && ['elegible', 'diferido'].includes(p.estado) && !p.ruta_id;

/* ---------- pintar ---------- */
function renderMesa(nuevo) {
  const root = $('mesa-root'); if (!root) return;
  if (!MS.fecha) MS.fecha = hoy();
  if (!MS.itv.desde) { MS.itv.desde = hoy(); MS.itv.hasta = hoy(); }
  const act = document.activeElement, enQ = act && act.id === 'ms-q', pos = enQ ? act.selectionStart : 0;
  const sc = ['ms-lista', 'ms-det-sc', 'ms-sin-sc'].map(id => [id, $(id) ? $(id).scrollTop : 0]);
  const vs = msViajes(); const vis = vs.filter(msPasaViaje);
  if (!vis.some(r => r.id === MS.rid)) { MS.rid = (vis[0] || {}).id || ''; MS.sel.clear(); MS.reord = null; MS.todos = false; }
  const sin = msSinCamion(); const nSin = sin.filter(p => { const fp = msFechaPed(p); return !fp || fp <= MS.fecha; }).length;
  const nb = $('n-mesa'); if (nb) { nb.hidden = !nSin; nb.textContent = nSin; }
  root.innerHTML = `<div class="ms">
    ${msHtmlKpis(vs, nSin)}
    ${msHtmlFiltros(vs)}
    <div class="ms-tabs"><button data-ms-tab="viajes" class="${MS.tab === 'viajes' ? 'on' : ''}">Viajes del día <span>${vis.length}${vis.length !== vs.length ? ' de ' + vs.length : ''}</span></button><button data-ms-tab="sin" class="${MS.tab === 'sin' ? 'on' : ''}">Sin camión <span class="${nSin ? 'hot' : ''}">${nSin}</span></button><button data-ms-tab="itv" class="${MS.tab === 'itv' ? 'on' : ''}">Intervenciones</button>
      <div class="ms-tabs-r mini">${puede('planificar') ? (msOperar() ? 'Puedes cambiar viajes por salir, liberados y en ruta.' : 'Puedes cambiar viajes por salir. Los liberados y en ruta piden el permiso «Mesa de despacho».') : 'Tu rol puede ver la mesa, pero no hacer cambios.'}</div></div>
    <div id="ms-cuerpo">${MS.tab === 'viajes' ? msHtmlViajes(vis, vs) : MS.tab === 'sin' ? msHtmlSin() : msHtmlItv()}</div></div>`;
  msEventos();
  sc.forEach(([id, t]) => { if ($(id)) $(id).scrollTop = t; });
  if (enQ && $('ms-q')) { $('ms-q').focus(); try { $('ms-q').setSelectionRange(pos, pos); } catch (e) { } }
  if (MS.tab === 'itv' && MS.itv.rows === null && !MS.itv.cargando) msCargarItv();
}
function msHtmlKpis(vs, nSin) {
  const n = g => vs.filter(r => msGrupo(r) === g).length; const tot = vs.reduce((t, r) => { const p = msProg(r); t.e += p.total; t.ok += p.ok + p.parcial; t.no += p.no; return t; }, { e: 0, ok: 0, no: 0 });
  const monto = vs.reduce((t, r) => t + msMonto(r), 0); const al = vs.filter(r => msAlertas(r).length).length;
  const k = (g, t, v, cls) => `<button class="ms-kpi ${cls} ${MS.f.grupos.includes(g) ? 'on' : ''}" data-ms-grupo="${g}" title="Filtrar por este estado"><b>${v}</b><span>${t}</span></button>`;
  return `<div class="ms-cab">
    <div class="ms-dia"><button class="ms-nav" data-ms-dia="-1" title="Día anterior">‹</button><label><span>Día de despacho</span><input type="date" id="ms-fecha" value="${esc(MS.fecha)}"></label><button class="ms-nav" data-ms-dia="1" title="Día siguiente">›</button>${MS.fecha !== hoy() ? '<button class="btn sec sm" data-ms-dia="0">Hoy</button>' : '<span class="pill p-ok nodot">Hoy</span>'}<div class="ms-dia-t">${esc(fechaLarga(MS.fecha))}</div></div>
    <div class="ms-kpis">${k('porsalir', 'Por salir', n('porsalir'), 'k-azul')}${k('liberada', 'Liberados', n('liberada'), 'k-vio')}${k('en_ruta', 'En ruta', n('en_ruta'), 'k-amb')}${k('cerrada', 'Cerrados', n('cerrada'), 'k-ver')}
      <button class="ms-kpi k-roj ${MS.tab === 'sin' ? 'on' : ''}" data-ms-tab="sin" title="Paquetes sin camión para este día"><b>${nSin}</b><span>Sin camión</span></button>
      <div class="ms-kpi k-plano"><b>${tot.ok}<i>/${tot.e}</i></b><span>Entregas${tot.no ? ` · ${tot.no} no` : ''}</span></div>
      <div class="ms-kpi k-plano"><b title="B/. ${fmt(monto)}">${monto >= 10000 ? 'B/. ' + (monto / 1000).toLocaleString('es-PA', { maximumFractionDigits: 1 }) + ' mil' : 'B/. ' + Math.round(monto).toLocaleString('es-PA')}</b><span>Monto del día</span></div>
      <button class="ms-kpi k-plano ${MS.f.alerta === 'cualquiera' ? 'on' : ''}" data-ms-alerta="cualquiera" title="Ver solo los viajes con alguna alerta"><b>${al}</b><span>Con alertas</span></button></div></div>`;
}
function msHtmlFiltros(vs) {
  const f = MS.f, zs = [...new Set(vs.map(r => r.zona_codigo || '').concat(msSinCamion().map(p => zonaPed(p) || '')))].sort((a, b) => msZonaNom(a).localeCompare(msZonaNom(b), 'es', { numeric: true }));
  const vehs = [...new Map(vs.filter(r => r.vehiculo_id).map(r => [r.vehiculo_id, veh(r.vehiculo_id)])).entries()].filter(x => x[1]).sort((a, b) => msVehNom(a[1]).localeCompare(msVehNom(b[1])));
  const conds = [...new Set(vs.map(r => r.conductor || '—'))].sort((a, b) => a.localeCompare(b, 'es'));
  const ejs = [...new Set(S.pedidos.filter(p => vs.some(r => r.id === p.ruta_id) || !p.ruta_id).map(p => (cli(p.cliente_id) || {}).ejecutivo).filter(Boolean))].sort((a, b) => a.localeCompare(b, 'es'));
  const op = (v, t, sel) => `<option value="${esc(v)}" ${v === sel ? 'selected' : ''}>${esc(t)}</option>`; const n = msNFiltros();
  const fl = [['urgente', 'Urgente'], ['capota', 'Capota baja'], ['instalacion', 'Instalación'], ['agregado', 'Agregado tras liberar'], ['retorno', 'Retorno']];
  return `<div class="ms-filtros">
    <div class="ms-f1"><label class="ms-busca"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="11" cy="11" r="7"/><path d="M20 20l-3.5-3.5"/></svg><input id="ms-q" value="${esc(f.q)}" placeholder="Buscar factura, orden, paquete, cliente, dirección, placa o conductor" autocomplete="off"></label>
      <select id="ms-f-veh" title="Camión"><option value="">Camión: todos</option>${vehs.map(([id, v]) => op(id, msVehNom(v), f.veh)).join('')}</select>
      <select id="ms-f-cond" title="Conductor"><option value="">Conductor: todos</option>${conds.map(c => op(c, c === '—' ? 'Sin conductor' : c, f.cond)).join('')}</select>
      <select id="ms-f-ejec" title="Ejecutivo de la cuenta"><option value="">Ejecutivo: todos</option>${ejs.map(e => op(e, e, f.ejec)).join('')}</select>
      <select id="ms-f-pest" title="Estado de la entrega"><option value="">Entrega: todas</option>${[['pendiente', 'Pendiente'], ['en_sitio', 'En sitio'], ['atendida', 'Entregada'], ['parcial', 'Parcial'], ['no_entregada', 'No entregada']].map(([v, t]) => op(v, t, f.pest)).join('')}</select>
      <select id="ms-f-alerta" title="Alertas del viaje"><option value="">Alertas: todas</option>${[['cualquiera', 'Con alguna alerta'], ['sin_conductor', 'Sin conductor'], ['sobre_max', 'Sobre el máximo'], ['bajo_min', 'Bajo el mínimo'], ['no_entregadas', 'Con no entregadas'], ['sin_cerrar', 'Cerrado con paradas sin cerrar'], ['agregados', 'Con agregados tras liberar'], ['cambios', 'Muchos cambios']].map(([v, t]) => op(v, t, f.alerta)).join('')}</select>
      ${n ? `<button class="btn sec sm" id="ms-limpiar">Limpiar ${n} ${n === 1 ? 'filtro' : 'filtros'}</button>` : ''}</div>
    <div class="ms-f2"><span class="mini">Rutas</span>${zs.map(z => `<button class="ms-chip ${f.zonas.includes(z) ? 'on' : ''}" data-ms-zona="${esc(z)}"><i style="background:${esc((zona(z) || {}).color || '#64748B')}"></i>${esc(msZonaNom(z))}</button>`).join('') || '<span class="mini">sin viajes este día</span>'}
      <span class="ms-sep"></span><span class="mini">Marcas</span>${fl.map(([k, t]) => `<button class="ms-chip ${f.flags.includes(k) ? 'on' : ''}" data-ms-flag="${k}">${t}</button>`).join('')}</div></div>`;
}
function msHtmlCard(r) {
  const v = veh(r.vehiculo_id), m = msMonto(r), max = maximoDe(v), pr = msProg(r), z = zona(r.zona_codigo), al = msAlertas(r);
  const pct = max ? Math.min(100, m / max * 100) : 0, col = max && cts(m) > cts(max) ? 'var(--crit)' : cts(m) < cts(minimoDe(v)) ? 'var(--warn)' : 'var(--ok)';
  const w = k => pr.total ? (pr[k] / pr.total * 100) : 0; const np = msParadas(r).filter(x => x.pedido_id).length || S.pedidos.filter(p => p.ruta_id === r.id).length;
  const coincide = msFiltroPaq() ? msItems(r).filter(x => msPasaPaq(x.p, x.c, x.s, r)).length : 0;
  return `<button class="ms-card ${r.id === MS.rid ? 'on' : ''}" data-ms-rid="${r.id}" style="--c:${esc(z.color || '#64748B')}">
    <div class="ms-card-h"><b>${esc(r.codigo)}</b><span class="ms-zona">${esc(msZonaNom(r.zona_codigo))}</span>${rpill(r.estado)}</div>
    <div class="ms-card-v"><b>${esc(msVehNom(v))}</b><span>${r.conductor ? esc(r.conductor) : '<em>sin conductor</em>'}</span></div>
    <div class="ms-barra"><i style="width:${pct}%;background:${col}"></i></div>
    <div class="ms-card-m"><span>B/. ${fmt(m)}${max ? ' de ' + Math.round(max).toLocaleString('es-PA') : ''}</span><span>${np} paq · ${pr.total} ${pr.total === 1 ? 'parada' : 'paradas'}</span></div>
    ${msSalio(r) || msCerrado(r) ? `<div class="ms-prog" title="${pr.ok + pr.parcial} entregadas · ${pr.no} no entregadas · ${pr.pend + pr.sitio} pendientes"><i class="ok" style="width:${w('ok') + w('parcial')}%"></i><i class="no" style="width:${w('no')}%"></i><i class="si" style="width:${w('sitio')}%"></i></div><div class="ms-card-m"><span>${pr.ok + pr.parcial} de ${pr.total} entregadas</span><span>${pr.pend + pr.sitio ? (pr.pend + pr.sitio) + ' pendientes' : 'sin pendientes'}</span></div>` : ''}
    ${al.length || coincide ? `<div class="ms-al">${coincide ? `<span class="pill p-info nodot">${coincide} ${coincide === 1 ? 'coincide' : 'coinciden'}</span>` : ''}${al.map(a => `<span class="pill ${a[2]} nodot">${esc(a[1])}</span>`).join('')}</div>` : ''}</button>`;
}
function msHtmlViajes(vis, vs) {
  if (!vs.length) return `<div class="empty">No hay viajes del ${esc(fechaLarga(MS.fecha))}. Genera la propuesta en Planificación, o pasa a «Sin camión» para armar un viaje a mano.</div>`;
  const lista = MS_GRUPOS.map(([g, nom]) => { const L = vis.filter(r => msGrupo(r) === g); return L.length ? `<div class="ms-sec g-${g}"><span>${nom}</span><b>${L.length}</b></div>${L.map(msHtmlCard).join('')}` : ''; }).join('');
  return `<div class="ms-grid"><div class="ms-lista" id="ms-lista">${lista || `<div class="empty">Ningún viaje coincide con los filtros.<br><button class="btn sec sm" id="ms-limpiar2" style="margin-top:8px">Limpiar filtros</button></div>`}</div>
    <div class="ms-det" id="ms-det">${msRuta(MS.rid) ? msHtmlDetalle(msRuta(MS.rid)) : '<div class="empty">Elige un viaje de la lista.</div>'}</div></div>`;
}
/* Visitas del viaje (mismo cliente y dirección seguidos = una visita), en el orden guardado o en el que se está armando */
function msVisitas(r) {
  const V = typeof rcVisitas === 'function' ? rcVisitas(r) : msParadas(r).map((s, i) => ({ k: 'v' + i, base: 'v' + i, paradas: [s], fin: MS_FIN.includes(s.estado) }));
  if (!MS.reord) return V; const pos = new Map(MS.reord.map((k, i) => [k, i])); return V.slice().sort((a, b) => (pos.get(a.k) ?? 999) - (pos.get(b.k) ?? 999));
}
function msPuedeMover(r, s) { return !!s && !!s.pedido_id && s.estado === 'pendiente' && !msCerrado(r) && puede('planificar') && (!msSalio(r) || msOperar()); }
/* 15-dic-2026 (Miguel): «facilidad total». Una parada que el chofer cerró por error se puede deshacer o corregir, y un paquete
   ya cerrado en un viaje liberado o en ruta se puede mover: primero se deshace su cierre y después se mueve. */
const msPuedeReabrir = (r, s) => !!s && !!s.pedido_id && MS_FIN.includes(s.estado) && (msSalio(r) || msCerrado(r)) && msOperar() && puede('seguimiento.incidencias');
/* 18-dic-2026: parada que administración puede cerrar. En un viaje liberado o en ruta, como siempre. En un viaje ya cerrado solo
   si el paquete sigue en ese viaje y «planificado» (sin gestionar): si ya se devolvió a planificación o salió en otro camión,
   cerrar aquí la parada vieja marcaría como entregado un paquete que está en otro sitio. */
const MS_CERR_OK = ['cerrada', 'conciliada'];
const msCerrable = (r, s) => { if (!r || !s || !s.pedido_id || !['pendiente', 'en_sitio'].includes(s.estado) || !puede('seguimiento.incidencias')) return false;
  if (msSalio(r)) return true; const p = msPed(s.pedido_id); return MS_CERR_OK.includes(r.estado) && msOperar() && !!p && p.ruta_id === r.id && p.estado === 'planificado'; };
const msPuedeEntregarVuelto = p => !!p && msSinEstado(p) === 'sin_gestionar' && msOperar() && puede('seguimiento.incidencias');
const msMovibleCerrado = (r, s) => msPuedeReabrir(r, s) && msSalio(r) && puede('planificar');
function msHtmlDetalle(r) {
  const v = veh(r.vehiculo_id), z = zona(r.zona_codigo), m = msMonto(r), max = maximoDe(v), min = minimoDe(v), pr = msProg(r), al = msAlertas(r);
  const pct = max ? Math.min(100, m / max * 100) : 0, col = max && cts(m) > cts(max) ? '#FCA5A5' : cts(m) < cts(min) ? '#FDE68A' : '#BBF7D0';
  const salio = msSalio(r), cerr = msCerrado(r), plan = puede('planificar'), op = msOperar(), edita = plan && !cerr && (!salio || op);
  const porque = cerr ? 'El viaje ya está cerrado' : !plan ? 'Tu rol no puede modificar viajes' : salio && !op ? 'El viaje ya salió: pide el permiso «Mesa de despacho»' : '';
  const V = msVisitas(r); const hayF = msFiltroPaq() && !MS.todos;
  const filas = V.map((g, i) => ({ g, i, items: g.paradas.map(s => ({ s, p: s.pedido_id ? msPed(s.pedido_id) : null, c: cli(s.cliente_id) || {} })) }))
    .map(x => Object.assign(x, { pasan: x.items.filter(y => msPasaPaq(y.p, y.c, y.s, r)) })).filter(x => !hayF || x.pasan.length);
  const nPaq = V.reduce((t, g) => t + g.paradas.filter(s => s.pedido_id).length, 0), nVis = filas.reduce((t, x) => t + (hayF ? x.pasan : x.items).filter(y => y.s.pedido_id).length, 0);
  const selIds = [...MS.sel].filter(id => msParadas(r).some(s => s.pedido_id === id)); const selMonto = selIds.reduce((t, id) => t + (+(msPed(id) || {}).valor || 0), 0);
  const pDe = id => msParadas(r).find(s => s.pedido_id === id); const selPend = selIds.filter(id => msPuedeMover(r, pDe(id)) || msMovibleCerrado(r, pDe(id))); const selCerr = selIds.filter(id => msPuedeReabrir(r, pDe(id)));
  const b = (id, txt, ok, why, cls = 'sec') => `<button class="btn ${cls} sm" id="${id}" ${ok ? '' : 'disabled'} title="${esc(ok ? '' : why)}">${txt}</button>`;
  const condOk = !cerr && (r.estado === 'en_ruta' ? (op && puede('conductor.cambiar')) : (typeof ccPuedeAsignar === 'function' ? (r.conductor ? ccPuedeCambiar() : ccPuedeAsignar()) : plan));
  return `<div class="ms-banda" style="--c:${esc(z.color || '#334155')}">
      <div class="ms-b1"><div class="ms-b-top"><span class="ms-cod">${esc(r.codigo)}</span><b>${esc(msZonaNom(r.zona_codigo))}</b>${rpill(r.estado)}${r.orden_manual ? '<span class="pill p-vio nodot">Orden manual</span>' : ''}${r.origen === 'manual' ? '<span class="pill p-mut nodot">Viaje a mano</span>' : ''}</div><div><div class="ms-b-sub">${esc(msVehNom(v))} · ${r.conductor ? esc(r.conductor) : 'sin conductor'}${r.ayudante ? ' + ' + esc(r.ayudante) : ''}${r.hora_salida ? ' · sale ' + esc(r.hora_salida) : ''}${r.version > 1 ? ' · versión ' + r.version : ''}</div></div></div>
      <div class="ms-b2"><div class="ms-b-n"><b>B/. ${fmt(m)}</b><span>de ${Math.round(min).toLocaleString('es-PA')} – ${Math.round(max).toLocaleString('es-PA')}</span></div><div class="ms-barra cl"><i style="width:${pct}%;background:${col}"></i></div>
        <div class="ms-b-sub">${nPaq} ${nPaq === 1 ? 'paquete' : 'paquetes'} · ${V.length} ${V.length === 1 ? 'parada' : 'paradas'}${salio || cerr ? ` · ${pr.ok + pr.parcial} entregadas · ${pr.no} no · ${pr.pend + pr.sitio} pendientes` : ''}</div></div></div>
    ${al.length ? `<div class="ms-al det">${al.map(a => `<span class="pill ${a[2]}">${esc(a[1])}</span>`).join('')}</div>` : ''}
    <div class="ms-acc">${MS.reord ? `<b class="ms-modo">Cambiando el orden</b><span class="mini">Sube o baja las paradas pendientes con las flechas.</span><span class="ms-esp"></span><button class="btn sm" id="ms-ord-ok">Guardar orden…</button><button class="btn sec sm" id="ms-ord-no">Cancelar</button>` : `
      ${b('ms-a-agregar', '+ Agregar paquetes', edita, porque, '')}${b('ms-a-cond', 'Cambiar conductor', condOk, cerr ? porque : 'Requiere el permiso para cambiar conductores' + (r.estado === 'en_ruta' ? ' y «Mesa de despacho»' : ''))}${b('ms-a-orden', 'Cambiar orden', edita && V.filter(g => !g.fin).length > 1, porque || 'No hay paradas pendientes que ordenar')}${b('ms-a-serv', '+ Recogida o servicio', plan && !cerr && typeof agregarServicio === 'function', porque)}
      <span class="ms-esp"></span><button class="btn sec sm" id="ms-a-manif" title="Abre el manifiesto del día">Manifiesto</button><button class="btn sec sm" id="ms-a-seg" title="Abre el seguimiento en vivo">Seguimiento</button>`}</div>
    ${selIds.length && !MS.reord ? `<div class="ms-selbar"><b>${selIds.length} ${selIds.length === 1 ? 'paquete marcado' : 'paquetes marcados'}</b><span>B/. ${fmt(selMonto)}</span><span class="ms-esp"></span>
      ${b('ms-s-pasar', 'Pasar a otro camión', selPend.length > 0, cerr ? 'El viaje ya está cerrado: corrige el cierre y reprograma el paquete' : (porque || 'No hay paquetes que se puedan mover'), '')}${b('ms-s-quitar', 'Quitar', selPend.length > 0, porque || 'Solo paradas pendientes')}${b('ms-s-diferir', 'Diferir', selPend.length > 0, porque || 'Solo paradas pendientes')}${b('ms-s-cerrar', 'Cerrar cliente', selIds.some(id => msCerrable(r, pDe(id))), salio ? 'Sin permiso o sin paradas abiertas' : cerr ? 'Sin paradas abiertas de paquetes que sigan en este viaje, o falta el permiso «Mesa de despacho»' : 'El cierre es para viajes liberados, en ruta o cerrados')}${selCerr.length ? `<button class="btn sec sm" id="ms-s-reabrir" title="El chofer la cerró por error">${msSalio(r) ? 'Deshacer cierre' : 'Corregir cierre'}</button>` : ''}<button class="btn sec sm" id="ms-s-clr">Desmarcar</button></div>` : ''}
    ${msFiltroPaq() ? `<div class="ms-aviso">${MS.todos ? `Se muestran los ${nPaq} paquetes del viaje.` : `El filtro muestra <b>${nVis} de ${nPaq}</b> paquetes de este viaje.`} <a href="#" id="ms-todos">${MS.todos ? 'Ver solo los que coinciden' : 'Ver todos'}</a></div>` : ''}
    <div class="ms-paradas" id="ms-det-sc">${filas.length ? `<label class="ms-selall mini"><input type="checkbox" id="ms-selall" ${edita && !MS.reord ? '' : 'disabled'}> Marcar todos</label>` + filas.map(x => msHtmlVisita(r, x, V.length)).join('') : '<div class="empty">Este viaje no tiene paradas.</div>'}</div>`;
}
function msHtmlVisita(r, x, total) {
  const { g, i, items } = x, s0 = g.paradas[0], c = cli(s0.cliente_id) || {}, p0 = items[0].p || {};
  const esEnt = s0.tipo === 'entrega', monto = items.reduce((t, y) => t + (+(y.p || {}).valor || 0), 0);
  const dir = esEnt ? (p0.direccion_entrega || (p0.id ? dst(p0).direccion : '') || c.direccion || '') : (s0.lugar || (s0.detalle || {}).direccion || '');
  const tit = esEnt ? (p0.encomienda_empresa ? `Encomienda · ${p0.encomienda_empresa}` : (c.nombre || 'Cliente')) : `${s0.tipo === 'servicio' ? (typeof svEtiqueta === 'function' ? svEtiqueta(s0) : 'Servicio') : s0.tipo}${s0.cliente_id ? ' · ' + (c.nombre || '') : ''}`;
  const est = g.fin ? s0.estado : (g.paradas.find(y => y.estado !== 'pendiente') || s0).estado;
  const abiertas = g.paradas.filter(s => msCerrable(r, s));
  const puedeCerrar = abiertas.length && !MS.reord;
  const dudosa = esEnt && p0.entrega_geo_estado && !['validada', 'ok'].includes(p0.entrega_geo_estado) && s0.lat == null;
  return `<div class="ms-vis ${g.fin ? 'fin' : ''} e-${esc(est)}">
    <div class="ms-vis-h"><span class="ms-n">${i + 1}</span><div class="ms-vis-t"><b>${esc(tit)}</b> ${stpill(est)}${c.ejecutivo ? `<span class="ms-ej" title="Ejecutivo de la cuenta">${esc(c.ejecutivo)}</span>` : ''}<div class="ms-dir">${esc(String(dir).slice(0, 160)) || '<i>sin dirección</i>'}${dudosa ? ' <span class="pill p-warn nodot">ubicación sin confirmar</span>' : ''}</div></div>
      <div class="ms-vis-r"><div class="mini">${s0.eta ? 'Llega ' + esc(s0.eta) : ''}${monto ? `${s0.eta ? ' · ' : ''}<b>B/. ${fmt(monto)}</b>` : ''}</div>
        ${MS.reord ? (g.fin ? '' : `<div class="ms-fl"><button type="button" data-ms-up="${esc(g.k)}" ${i === 0 ? 'disabled' : ''} title="Subir">▲</button><button type="button" data-ms-dn="${esc(g.k)}" ${i === total - 1 ? 'disabled' : ''} title="Bajar">▼</button></div>`)
          : `<div class="ms-vis-b">${puedeCerrar ? `<button class="btn sec xs" data-ms-cerrar="${abiertas.map(s => s.pedido_id).join(',')}">Cerrar cliente</button>` : ''}${!MS.reord && g.paradas.some(s => msPuedeReabrir(r, s)) ? `<button class="btn sec xs" data-ms-reabrir="${g.paradas.filter(s => msPuedeReabrir(r, s)).map(s => s.pedido_id).join(',')}" title="El chofer la cerró por error">${msSalio(r) ? 'Deshacer cierre' : 'Corregir cierre'}</button>` : ''}${esEnt && p0.id && typeof corregirUbicacion === 'function' && !g.fin && puede('planificar') ? `<button class="btn sec xs" data-ms-ubic="${p0.id}" title="Corregir la ubicación de esta entrega">Ubicación</button>` : ''}</div>`}</div></div>
    ${items.filter(y => y.s.pedido_id).map(y => msHtmlPaq(r, y)).join('')}${!esEnt && s0.referencia ? `<div class="ms-paq"><span></span><div class="mini">${esc(s0.referencia)}${s0.notas ? ' · ' + esc(s0.notas) : ''}</div></div>` : ''}</div>`;
}
function msHtmlPaq(r, { s, p }) {
  const mov = msPuedeMover(r, s) || msPuedeReabrir(r, s) || (msSalio(r) && s.estado === 'en_sitio' && puede('seguimiento.incidencias')) || (msCerrado(r) && msCerrable(r, s)); const pasa = msPasaPaq(p, cli(s.cliente_id) || {}, s, r);
  const m = [];
  if (p) { if (+p.prioridad === 1) m.push('<span class="pill p-crit nodot">Urgente</span>'); if (p.capota_baja) m.push('<span class="pill p-warn nodot">Capota baja</span>'); if (p.instalacion) m.push('<span class="pill p-info nodot">Instalación</span>');
    if (/^Agregado a mano a /.test(p.causa || '')) m.push('<span class="pill p-vio nodot" title="' + esc(p.causa) + '">Agregado tras liberar</span>'); if (p.retorno_de) m.push('<span class="pill p-mut nodot">Retorno</span>'); if (p.fijado) m.push('<span class="ms-fij" title="Fijado a mano: el motor no lo mueve">fijado</span>'); }
  return `<label class="ms-paq ${msFiltroPaq() && MS.todos && !pasa ? 'tenue' : ''} ${MS.sel.has(s.pedido_id) ? 'sel' : ''}"><input type="checkbox" data-ms-sel="${esc(s.pedido_id)}" ${MS.sel.has(s.pedido_id) ? 'checked' : ''} ${mov && !MS.reord ? '' : 'disabled'}>
    <div class="ms-paq-t"><b>${esc(p ? msFac(p) : 'Paquete')}</b>${p && msPaq(p) ? `<span class="ms-cd">${esc(msPaq(p))}</span>` : ''}${m.join('')}${s.estado !== 'pendiente' && s.resultado ? `<div class="mini">${esc(String(s.resultado).slice(0, 170))}${s.receptor ? ' · recibió ' + esc(s.receptor) : ''}</div>` : ''}</div>
    <div class="ms-paq-r"><span class="num">${p ? 'B/. ' + fmt(p.valor) : ''}</span><span class="mini">${p ? (+p.cajas || 0) + ' cajas' : ''}</span>${s.estado !== 'pendiente' ? stpill(s.estado) : ''}</div></label>`;
}
function msHtmlSin() {
  const L = msSinFiltrados(), todos = msSinCamion(); const dest = msRuta(MS.destino); const destOk = dest && !msCerrado(dest) && dest.fecha === MS.fecha;
  if (!destOk) MS.destino = '';
  const sel = [...MS.sinSel].filter(id => L.some(p => p.id === id)); const selAsig = sel.filter(id => msAsignable(msPed(id))); const selMonto = sel.reduce((t, id) => t + (+(msPed(id) || {}).valor || 0), 0);
  const selRepro = sel.filter(id => typeof reproMovible === 'function' && reproMovible(msPed(id)) && !msAsignable(msPed(id)));
  const selEnt = sel.filter(id => msPuedeEntregarVuelto(msPed(id)));
  const ests = [...new Set(todos.map(msSinEstado))]; const plan = puede('planificar');
  const fila = p => { const c = cli(p.cliente_id) || {}, e = msSinEstado(p), fp = msFechaPed(p), ok = msAsignable(p), repro = typeof reproMovible === 'function' && reproMovible(p);
    return `<tr class="${MS.sinSel.has(p.id) ? 'sel' : ''}"><td><input type="checkbox" data-ms-sin="${p.id}" ${MS.sinSel.has(p.id) ? 'checked' : ''} ${((ok || repro) && plan) || msPuedeEntregarVuelto(p) ? '' : 'disabled'}></td>
      <td><b>${esc(msFac(p))}</b>${msPaq(p) ? `<div class="ms-cd">${esc(msPaq(p))}</div>` : ''}</td><td>${esc(c.nombre || '')}${c.ejecutivo ? `<div class="mini">${esc(c.ejecutivo)}</div>` : ''}</td>
      <td><span class="ms-zdot" style="background:${esc((zona(zonaPed(p)) || {}).color || '#64748B')}"></span>${esc(msZonaNom(zonaPed(p)))}</td>
      <td class="${fp && fp < MS.fecha ? 'ms-atras' : ''}">${fp ? esc(fmtFecha(fp)) : '<span class="mini">sin fecha</span>'}</td><td class="num">B/. ${fmt(p.valor)}</td>
      <td><span class="pill ${(MS_SIN_EST[e] || [])[1] || 'p-mut'}">${esc((MS_SIN_EST[e] || [e])[0])}</span>${p.capota_baja ? ' <span class="pill p-warn nodot">Capota baja</span>' : ''}${+p.prioridad === 1 ? ' <span class="pill p-crit nodot">Urgente</span>' : ''}<div class="mini ms-causa" title="${esc(p.causa || '')}">${esc(String(p.causa || '').slice(0, 90))}</div></td>
      <td class="ms-td-acc">${p.estado === 'en_excepcion' && typeof resolverExcepcion === 'function' && plan ? `<button class="btn sec xs" data-ms-resolver="${p.id}">Resolver</button>` : ''}${msPuedeEntregarVuelto(p) ? `<button class="btn xs" data-ms-entregar="${p.id}" title="Sí se entregó: el conductor no cerró al cliente en la app">Marcar entregado</button>` : ''}${!ok && repro && plan ? `<button class="btn sec xs" data-ms-devolver="${p.id}"${e === 'sin_gestionar' ? ' title="No se entregó: vuelve a planificación para salir en otro viaje"' : ''}>Devolver a planificación</button>` : ''}${ok && destOk && plan ? `<button class="btn xs" data-ms-uno="${p.id}">Agregar a ${esc(dest.codigo)}</button>` : ''}</td></tr>`; };
  return `<div class="ms-sinbar">
      <label class="mini">Fecha de entrega <select id="ms-sin-fecha">${[['dia', `Hasta el ${fmtFecha(MS.fecha)} y sin fecha`], ['todas', 'Todas'], ['futuras', 'Después de este día']].map(([v, t]) => `<option value="${v}" ${MS.sinFecha === v ? 'selected' : ''}>${esc(t)}</option>`).join('')}</select></label>
      <label class="mini">Estado <select id="ms-sin-est"><option value="">Todos</option>${ests.map(e => `<option value="${esc(e)}" ${MS.sinEst === e ? 'selected' : ''}>${esc((MS_SIN_EST[e] || [e])[0])}</option>`).join('')}</select></label>
      <label class="mini">Agregar a <select id="ms-sin-dest"><option value="">Elegir el camión al confirmar</option>${msViajes().filter(r => !msCerrado(r)).map(r => `<option value="${r.id}" ${r.id === MS.destino ? 'selected' : ''}>${esc(r.codigo)} · ${esc(msVehNom(veh(r.vehiculo_id)))} · ${esc(msEstTxt(r))}</option>`).join('')}</select></label>
      <span class="ms-esp"></span><span class="mini">${L.length} de ${todos.length} paquetes · B/. ${fmt(L.reduce((t, p) => t + (+p.valor || 0), 0))}</span></div>
    ${sel.length ? `<div class="ms-selbar"><b>${sel.length} ${sel.length === 1 ? 'paquete marcado' : 'paquetes marcados'}</b><span>B/. ${fmt(selMonto)}</span><span class="ms-esp"></span>
      <button class="btn sm" id="ms-sin-asig" ${selAsig.length && plan ? '' : 'disabled'} title="${selAsig.length ? '' : 'Marca paquetes elegibles o diferidos'}">${destOk ? `Agregar ${selAsig.length} a ${esc(dest.codigo)}` : `Asignar camión a ${selAsig.length}…`}</button>
      <button class="btn sec sm" id="ms-sin-dif" ${selAsig.length && plan ? '' : 'disabled'}>Diferir…</button>${selEnt.length ? `<button class="btn sm" id="ms-sin-ent" title="Sí se entregaron: el conductor no cerró al cliente en la app">Marcar ${selEnt.length} como ${selEnt.length === 1 ? 'entregado' : 'entregados'}…</button>` : ''}${selRepro.length ? `<button class="btn sec sm" id="ms-sin-dev">Devolver ${selRepro.length} a planificación</button>` : ''}<button class="btn sec sm" id="ms-sin-clr">Desmarcar</button></div>` : ''}
    <div class="ms-tabla" id="ms-sin-sc">${L.length ? `<table><thead><tr><th><input type="checkbox" id="ms-sin-all" ${plan || (msOperar() && puede('seguimiento.incidencias')) ? '' : 'disabled'}></th><th>Factura · paquete</th><th>Cliente</th><th>Ruta</th><th>Entrega</th><th class="num">Monto</th><th>Estado</th><th></th></tr></thead><tbody>${L.slice(0, 400).map(fila).join('')}</tbody></table>${L.length > 400 ? `<div class="mini" style="padding:8px">Se muestran 400 de ${L.length}. Usa los filtros para acotar.</div>` : ''}` : `<div class="empty">${todos.length ? 'Ningún paquete sin camión coincide con los filtros.' : 'No hay paquetes sin camión. Todo lo elegible ya está asignado.'}</div>`}</div>`;
}

/* ---------- reporte de intervenciones ---------- */
async function msCargarItv() {
  const I = MS.itv; I.cargando = true; I.error = '';
  try {
    // por fecha del cambio (hora de Panamá). Se lee por acción y fecha y se filtra aquí la marca de la mesa (valor_nuevo.mesa).
    const d = I.desde || hoy(), h = sumarDias(I.hasta || d, 1), hasta = h + 'T05:00:00Z';
    const todas = await DB.all('auditoria', { accion: MS_ACC }, 'created_at', { desc: true, limit: 8000, gte: { created_at: d + 'T05:00:00Z' }, cols: 'id,created_at,accion,detalle,actor,valor_nuevo,entidad_id' });
    const rows = todas.filter(a => MS_ACC.includes(a.accion) && a.valor_nuevo && a.valor_nuevo.mesa === '1' && new Date(a.created_at).toISOString() < hasta.replace('Z', '.000Z'));
    I.rows = rows;
  } catch (e) { I.rows = []; I.error = e.message || String(e); }
  I.cargando = false; if (S.view === 'mesa' && MS.tab === 'itv') renderMesa();
}
/* Una intervención = un lote (una acción confirmada), con sus paquetes */
function msLotes() {
  const m = new Map();
  for (const a of MS.itv.rows || []) { const x = a.valor_nuevo || {}; const k = x.lote || 'a' + a.id; if (!m.has(k)) m.set(k, { k, cuando: a.created_at, actor: a.actor, x, n: 0, facs: [], detalle: a.detalle }); const L = m.get(k); L.n += x.paquetes != null ? +x.paquetes : 1; if (x.factura) L.facs.push(x.factura); }
  const I = MS.itv; const est = x => (x.destino && x.destino.estado) || (x.origen && x.origen.estado) || '';
  return [...m.values()].filter(L => (!I.tipo || L.x.tipo === I.tipo) && (!I.area || L.x.area === I.area) && (!I.usuario || L.actor === I.usuario) && (!I.estado || (I.estado === 'salio' ? ['liberada', 'en_ruta'].includes((L.x.origen || {}).estado) || ['liberada', 'en_ruta'].includes((L.x.destino || {}).estado) : !(['liberada', 'en_ruta'].includes((L.x.origen || {}).estado) || ['liberada', 'en_ruta'].includes((L.x.destino || {}).estado)))));
}
function msHtmlItv() {
  const I = MS.itv, todos = (() => { const t = I.tipo, a = I.area, u = I.usuario, e = I.estado; I.tipo = I.area = I.usuario = I.estado = ''; const r = msLotes(); I.tipo = t; I.area = a; I.usuario = u; I.estado = e; return r; })(), L = msLotes();
  const cuenta = (arr, f) => { const m = new Map(); arr.forEach(x => m.set(f(x), (m.get(f(x)) || 0) + 1)); return [...m.entries()].sort((a, b) => b[1] - a[1]); };
  const barras = (tit, datos, nom) => `<div class="ms-itv-g"><h3>${tit}</h3>${datos.length ? datos.slice(0, 8).map(([k, n]) => `<div class="ms-itv-b"><span>${esc(nom(k))}</span><div><i style="width:${n / datos[0][1] * 100}%"></i></div><b>${n}</b></div>`).join('') : '<div class="mini">Sin datos</div>'}</div>`;
  const salio = L.filter(x => ['liberada', 'en_ruta'].includes((x.x.origen || {}).estado) || ['liberada', 'en_ruta'].includes((x.x.destino || {}).estado)).length;
  const op = (v, t, s) => `<option value="${esc(v)}" ${v === s ? 'selected' : ''}>${esc(t)}</option>`; const via = x => x ? `${x.codigo || ''}${x.estado ? ' (' + ({ liberada: 'liberado', en_ruta: 'en ruta', cerrada: 'cerrado', conciliada: 'cerrado', cancelada: 'cancelado' }[x.estado] || 'por salir') + ')' : ''}` : '';
  return `<div class="ms-sinbar"><label class="mini">Desde <input type="date" id="ms-itv-d" value="${esc(I.desde)}"></label><label class="mini">Hasta <input type="date" id="ms-itv-h" value="${esc(I.hasta)}"></label>
      <label class="mini">Acción <select id="ms-itv-tipo"><option value="">Todas</option>${Object.entries(MS_TIPOS).map(([k, t]) => op(k, t, I.tipo)).join('')}</select></label>
      <label class="mini">Área <select id="ms-itv-area"><option value="">Todas</option>${[...new Set(todos.map(x => x.x.area).filter(Boolean))].map(a => op(a, msAreaNom(a), I.area)).join('')}</select></label>
      <label class="mini">Usuario <select id="ms-itv-usr"><option value="">Todos</option>${[...new Set(todos.map(x => x.actor).filter(Boolean))].map(a => op(a, a, I.usuario)).join('')}</select></label>
      <label class="mini">Viaje <select id="ms-itv-est"><option value="">Cualquier estado</option>${op('antes', 'Antes de liberar', I.estado)}${op('salio', 'Ya liberado o en ruta', I.estado)}</select></label>
      <span class="ms-esp"></span><button class="btn sec sm" id="ms-itv-csv" ${L.length ? '' : 'disabled'}>Exportar CSV</button></div>
    ${I.cargando || I.rows === null ? '<div class="empty">Cargando intervenciones…</div>' : I.error ? `<div class="empty">No se pudo leer la auditoría: ${esc(I.error)}. Esta pestaña requiere acceso a Reglas y auditoría.</div>` : `
    <div class="ms-itv-k"><div class="ms-kpi k-plano"><b>${L.length}</b><span>Intervenciones</span></div><div class="ms-kpi k-plano"><b>${L.reduce((t, x) => t + x.n, 0)}</b><span>Paquetes tocados</span></div><div class="ms-kpi k-amb"><b>${salio}</b><span>Con el camión ya liberado o en ruta</span></div><div class="ms-kpi k-plano"><b>${new Set(L.map(x => x.actor)).size}</b><span>Usuarios</span></div></div>
    <div class="ms-itv-gs">${barras('Por área responsable', cuenta(L, x => x.x.area || '—'), msAreaNom)}${barras('Por motivo', cuenta(L, x => x.x.motivo_nombre || x.x.motivo || '—'), k => k)}${barras('Por acción', cuenta(L, x => x.x.tipo || '—'), k => MS_TIPOS[k] || k)}</div>
    <div class="ms-tabla">${L.length ? `<table><thead><tr><th>Cuándo</th><th>Acción</th><th>Viaje</th><th class="num">Paq.</th><th>Motivo</th><th>Área</th><th>Usuario</th><th>Nota</th></tr></thead><tbody>${L.slice(0, 500).map(x => `<tr><td class="mini">${esc(fmtFechaHora(x.cuando))}</td><td><b>${esc(MS_TIPOS[x.x.tipo] || x.x.tipo || '')}</b></td><td>${esc([via(x.x.origen), via(x.x.destino)].filter(Boolean).join(' → ') || (x.x.destino_txt || ''))}</td><td class="num">${x.n || '—'}</td><td>${esc(x.x.motivo_nombre || '')}</td><td>${x.x.area ? `<span class="pill p-mut nodot">${esc(msAreaNom(x.x.area))}</span>` : ''}</td><td>${esc(x.actor || '')}</td><td class="mini" title="${esc(x.facs.join(', '))}">${esc(x.x.nota || '')}${x.x.confirmo ? ` · confirmó: ${esc(x.x.confirmo)}` : ''}</td></tr>`).join('')}</tbody></table>` : '<div class="empty">No hay intervenciones de la Mesa de despacho en estas fechas. El reporte va por la fecha en que se hizo el cambio, no por la fecha del viaje.</div>'}</div>`}`;
}
function msCsvItv() {
  const via = x => x ? `${x.codigo || ''}` : ''; const L = msLotes();
  download(`intervenciones_${MS.itv.desde}_${MS.itv.hasta}.csv`, Papa.unparse(L.map(x => ({ fecha_hora: fmtFechaHora(x.cuando), accion: MS_TIPOS[x.x.tipo] || x.x.tipo, viaje_origen: via(x.x.origen), estado_origen: (x.x.origen || {}).estado || '', viaje_destino: via(x.x.destino) || x.x.destino_txt || '', estado_destino: (x.x.destino || {}).estado || '', paquetes: x.n, facturas: x.facs.join(' '), motivo: x.x.motivo_nombre || '', area: msAreaNom(x.x.area), nota: x.x.nota || '', confirmo_en_sitio: x.x.confirmo || '', usuario: x.actor || '' }))));
}

/* ---------- eventos ---------- */
function msEventos() {
  const on = (sel, ev, fn) => document.querySelectorAll('#mesa-root ' + sel).forEach(x => x[ev] = e => fn(x, e));
  const re = () => { msGuardarF(); renderMesa(); };
  const q = $('ms-q'); if (q) q.oninput = () => { MS.f.q = q.value; clearTimeout(MS._t); MS._t = setTimeout(re, 180); };
  const f = $('ms-fecha'); if (f) f.onchange = () => msDia(f.value || hoy());
  on('[data-ms-dia]', 'onclick', x => msDia(+x.dataset.msDia === 0 ? hoy() : sumarDias(MS.fecha, +x.dataset.msDia)));
  on('[data-ms-tab]', 'onclick', x => { MS.tab = x.dataset.msTab; if (MS.tab === 'itv') MS.itv.rows = null; renderMesa(); });
  on('[data-ms-grupo]', 'onclick', x => { const g = x.dataset.msGrupo, a = MS.f.grupos; MS.f.grupos = a.includes(g) ? a.filter(y => y !== g) : a.concat(g); MS.tab = 'viajes'; re(); });
  on('[data-ms-alerta]', 'onclick', x => { MS.f.alerta = MS.f.alerta === x.dataset.msAlerta ? '' : x.dataset.msAlerta; MS.tab = 'viajes'; re(); });
  on('[data-ms-zona]', 'onclick', x => { const z = x.dataset.msZona, a = MS.f.zonas; MS.f.zonas = a.includes(z) ? a.filter(y => y !== z) : a.concat(z); re(); });
  on('[data-ms-flag]', 'onclick', x => { const k = x.dataset.msFlag, a = MS.f.flags; MS.f.flags = a.includes(k) ? a.filter(y => y !== k) : a.concat(k); re(); });
  for (const k of ['veh', 'cond', 'ejec', 'pest', 'alerta']) { const s = $('ms-f-' + k); if (s) s.onchange = () => { MS.f[k] = s.value; re(); }; }
  for (const id of ['ms-limpiar', 'ms-limpiar2']) if ($(id)) $(id).onclick = () => { MS.f = MS_F0(); re(); };
  on('[data-ms-rid]', 'onclick', x => { if (MS.reord && !confirm('Hay un cambio de orden sin guardar. ¿Descartarlo?')) return; MS.rid = x.dataset.msRid; MS.sel.clear(); MS.reord = null; MS.todos = false; renderMesa(); });
  const r = msRuta(MS.rid);
  on('[data-ms-sel]', 'onchange', x => { x.checked ? MS.sel.add(x.dataset.msSel) : MS.sel.delete(x.dataset.msSel); renderMesa(); });
  if ($('ms-selall')) $('ms-selall').onchange = e => { document.querySelectorAll('#mesa-root [data-ms-sel]:not([disabled])').forEach(c => e.target.checked ? MS.sel.add(c.dataset.msSel) : MS.sel.delete(c.dataset.msSel)); renderMesa(); };
  if ($('ms-todos')) $('ms-todos').onclick = e => { e.preventDefault(); MS.todos = !MS.todos; renderMesa(); };
  const selIds = () => r ? [...MS.sel].filter(id => msParadas(r).some(s => s.pedido_id === id)) : [];
  const c = (id, fn) => { if ($(id)) $(id).onclick = fn; };
  c('ms-s-clr', () => { MS.sel.clear(); renderMesa(); });
  c('ms-s-pasar', () => msDlgMover(selIds(), { modo: 'pasar' })); c('ms-s-quitar', () => msDlgMover(selIds(), { modo: 'quitar' })); c('ms-s-diferir', () => msDlgMover(selIds(), { modo: 'diferir' }));
  c('ms-s-cerrar', () => msDlgCerrar(r, selIds()));
  c('ms-s-reabrir', () => msDlgReabrir(r, selIds()));
  on('[data-ms-reabrir]', 'onclick', (x, e) => { e.preventDefault(); msDlgReabrir(r, x.dataset.msReabrir.split(',')); });
  on('[data-ms-cerrar]', 'onclick', (x, e) => { e.preventDefault(); msDlgCerrar(r, x.dataset.msCerrar.split(',')); });
  on('[data-ms-ubic]', 'onclick', (x, e) => { e.preventDefault(); corregirUbicacion(x.dataset.msUbic); });
  c('ms-a-agregar', () => { MS.destino = r.id; MS.tab = 'sin'; MS.sinSel.clear(); renderMesa(); });
  c('ms-a-cond', () => msDlgConductor(r));
  c('ms-a-orden', () => { MS.reord = msVisitas(r).map(g => g.k); MS.sel.clear(); renderMesa(); });
  c('ms-a-serv', () => agregarServicio(r.id));
  c('ms-a-manif', () => { if (typeof MD !== 'undefined') MD.fecha = MS.fecha; nav('manif'); }); c('ms-a-seg', () => nav('seguimiento'));
  c('ms-ord-no', () => { MS.reord = null; renderMesa(); }); c('ms-ord-ok', () => msDlgOrden(r));
  const mover = (k, d) => { const V = msVisitas(r), i = V.findIndex(g => g.k === k), j = i + d; if (i < 0 || j < 0 || j >= V.length || V[i].fin) return; const o = V.map(g => g.k); const [x] = o.splice(i, 1); o.splice(j, 0, x);
    const fin = new Set(V.filter(g => g.fin).map(g => g.k)), pend = o.filter(y => !fin.has(y)); let n = 0; MS.reord = V.map(g => g.fin ? g.k : pend[n++]); renderMesa(); };   // las atendidas no se mueven
  on('[data-ms-up]', 'onclick', x => mover(x.dataset.msUp, -1)); on('[data-ms-dn]', 'onclick', x => mover(x.dataset.msDn, 1));
  // sin camión
  on('[data-ms-sin]', 'onchange', x => { x.checked ? MS.sinSel.add(x.dataset.msSin) : MS.sinSel.delete(x.dataset.msSin); renderMesa(); });
  if ($('ms-sin-all')) $('ms-sin-all').onchange = e => { document.querySelectorAll('#mesa-root [data-ms-sin]:not([disabled])').forEach(x => e.target.checked ? MS.sinSel.add(x.dataset.msSin) : MS.sinSel.delete(x.dataset.msSin)); renderMesa(); };
  for (const [id, k] of [['ms-sin-fecha', 'sinFecha'], ['ms-sin-est', 'sinEst'], ['ms-sin-dest', 'destino']]) if ($(id)) $(id).onchange = () => { MS[k] = $(id).value; renderMesa(); };
  const sinSel = () => { const L = msSinFiltrados(); return [...MS.sinSel].filter(id => L.some(p => p.id === id)); };
  c('ms-sin-clr', () => { MS.sinSel.clear(); renderMesa(); });
  c('ms-sin-asig', () => msDlgMover(sinSel().filter(id => msAsignable(msPed(id))), { modo: 'agregar', destRid: MS.destino }));
  c('ms-sin-dif', () => msDlgMover(sinSel().filter(id => msAsignable(msPed(id))), { modo: 'diferir' }));
  c('ms-sin-dev', () => reproDevolver(sinSel().filter(id => reproMovible(msPed(id)) && !msAsignable(msPed(id)))));
  on('[data-ms-uno]', 'onclick', x => msDlgMover([x.dataset.msUno], { modo: 'agregar', destRid: MS.destino }));
  on('[data-ms-resolver]', 'onclick', x => resolverExcepcion(x.dataset.msResolver));
  on('[data-ms-devolver]', 'onclick', x => reproDevolver([x.dataset.msDevolver]));
  c('ms-sin-ent', () => msDlgEntregarVueltos(sinSel().filter(id => msPuedeEntregarVuelto(msPed(id)))));
  on('[data-ms-entregar]', 'onclick', x => msDlgEntregarVueltos([x.dataset.msEntregar]));
  // intervenciones
  const I = MS.itv; for (const [id, k, recarga] of [['ms-itv-d', 'desde', 1], ['ms-itv-h', 'hasta', 1], ['ms-itv-tipo', 'tipo'], ['ms-itv-area', 'area'], ['ms-itv-usr', 'usuario'], ['ms-itv-est', 'estado']]) if ($(id)) $(id).onchange = () => { I[k] = $(id).value; if (recarga) { if (I.hasta < I.desde) I.hasta = I.desde; I.rows = null; } renderMesa(); };
  c('ms-itv-csv', msCsvItv);
}
function msDia(f) { if (MS.reord && !confirm('Hay un cambio de orden sin guardar. ¿Descartarlo?')) return renderMesa(); MS.fecha = f; MS.rid = ''; MS.sel.clear(); MS.sinSel.clear(); MS.reord = null; MS.destino = ''; renderMesa(); }

/* ---------- piezas comunes de las ventanas ---------- */
const msHtmlMotivo = () => { const M = msMotivos(); return `<div class="ms-dl-mot"><label class="f">Motivo *<select id="ms-m-cod"><option value="">Elige el motivo…</option>${M.map(m => `<option value="${esc(m.codigo)}">${esc(m.nombre)}</option>`).join('')}</select></label>
  <label class="f">Nota <span class="mini" id="ms-m-req">(opcional)</span><input id="ms-m-nota" maxlength="200" placeholder="Detalle que ayude a entender el cambio"></label></div>`; };
function msMotivoEventos() { const s = $('ms-m-cod'); if (!s) return; s.onchange = () => { const m = msMotivos().find(x => x.codigo === s.value); $('ms-m-req').innerHTML = m && m.requiere_nota ? '<b style="color:#B91C1C">(obligatoria con este motivo)</b>' : '(opcional)'; }; }
function msLeerMotivo(err) {
  const m = msMotivos().find(x => x.codigo === $('ms-m-cod').value), nota = $('ms-m-nota').value.trim();
  if (!m) { formError(err, 'Elige el motivo del cambio.', 'ms-m-cod'); return null; }
  if (m.requiere_nota && nota.length < 3) { formError(err, 'Con este motivo hay que explicar el detalle en la nota.', 'ms-m-nota'); return null; }
  return { motivo: m.codigo, motivo_nombre: m.nombre, area: m.area || 'operaciones', nota, txt: m.nombre + (nota ? ': ' + nota : ''), lote: DB.uuid() };
}
const msAud = (entidad, id, accion, detalle, extra) => ({ entidad, entidad_id: id, accion, detalle, actor: ACTOR, automatico: false, created_at: new Date().toISOString(), valor_nuevo: Object.assign({ mesa: '1', fecha: MS.fecha }, extra) });
const msVia = r => r ? { id: r.id, codigo: r.codigo, estado: r.estado } : null;
const msLi = L => `<ul class="ms-dl-li">${L.map(p => { const o = p.ruta_id ? msRuta(p.ruta_id) : null; return `<li><b>${esc(msFac(p))}</b> ${esc((cli(p.cliente_id) || {}).nombre || '')} · B/. ${fmt(p.valor)}${o ? ` <span class="mini">· hoy en ${esc(o.codigo)} (${esc(msEstTxt(o))})</span>` : ''}${p.capota_baja ? ' <span class="pill p-warn nodot">capota baja</span>' : ''}</li>`; }).join('')}</ul>`;

/* ---------- ventana: agregar / pasar / quitar / diferir ---------- */
function msDlgMover(ids, opt) {
  if (!exige('planificar')) return;
  const modo = opt.modo; const P = ids.map(msPed).filter(Boolean);
  const paradaDe = p => p.ruta_id ? S.paradas.find(s => s.ruta_id === p.ruta_id && s.pedido_id === p.id) : null;
  const razon = p => { const o = p.ruta_id ? msRuta(p.ruta_id) : null;
    if (!o) return msAsignable(p) ? '' : 'no es elegible ni diferido';
    if (msCerrado(o)) return 'su viaje ya está cerrado: corrige el cierre y reprográmalo desde «Sin camión»';
    if (msSalio(o)) { if (!msOperar()) return `${o.codigo} ya salió: requiere el permiso «Mesa de despacho»`; const s = paradaDe(p); if (!s) return 'no tiene parada en su viaje'; if (s.estado === 'pendiente') return p.estado === 'planificado' ? '' : 'ya no está planificado'; return msMovibleCerrado(o, s) ? '' : s.estado === 'en_sitio' ? 'el chofer está en sitio con ese cliente' : 'su parada ya está cerrada y tu rol no puede deshacer el cierre'; }
    if (!['planificado'].includes(p.estado)) return 'ya no está planificado';
    return ''; };
  const ok = P.filter(p => !razon(p)), fuera = P.filter(p => razon(p));
  if (!ok.length) return toast(`No se puede: ${fuera.length ? razon(fuera[0]) : 'no hay paquetes marcados'}.`, 'error');
  const suma = L => L.reduce((t, p) => t + (+p.valor || 0), 0); const origSalio = ok.some(p => msSalio(msRuta(p.ruta_id)));
  const cerrados = ok.filter(p => { const s = paradaDe(p); return s && MS_FIN.includes(s.estado); });   // el chofer ya los cerró: se deshace el cierre y se mueven
  const dests = msViajes().filter(r => !msCerrado(r) && (!msSalio(r) || msOperar()));
  const libres = S.vehiculos.filter(v => v.activo !== false && maximoDe(v) > 0 && !S.rutas.some(r => r.vehiculo_id === v.id && ((r.fecha === MS.fecha && !CERRADAS.includes(r.estado)) || ocupaVehiculo(r, MS.fecha)))).sort((a, b) => maximoDe(b) - maximoDe(a));
  const zonasSel = new Set(ok.map(p => zonaPed(p) || '')); const zonaDef = [...zonasSel].filter(Boolean)[0] || '';
  const nCap = ok.filter(p => p.capota_baja).length;
  const fila = d => { const w = veh(d.vehiculo_id) || {}; const entran = ok.filter(p => p.ruta_id !== d.id); const tot = msMonto(d) + suma(entran), max = maximoDe(w);
    return `<label class="ms-dest ${msSalio(d) ? 'salio' : ''}"><input type="radio" name="ms-dest" value="${d.id}" ${entran.length ? '' : 'disabled'} ${opt.destRid === d.id ? 'checked' : ''}><div><b>${esc(d.codigo)}</b> · ${esc(msVehNom(w))}${d.conductor ? ' · ' + esc(d.conductor) : ''} ${rpill(d.estado)}
      <div class="mini">${zonasSel.has(d.zona_codigo || '') ? '' : `<b>Otra ruta: ${esc(msZonaNom(d.zona_codigo))}</b> · `}${entran.length ? `queda en B/. ${fmt(tot)} de B/. ${fmt(max)}` : 'ya lleva todos los marcados'}${max && cts(tot) > cts(max) ? ' · <b class="ms-rojo">supera el máximo</b>' : ''}${nCap && !aptoVeh(w, { capota_baja: true }) ? ` · <b class="ms-rojo">no es capota baja</b>` : ''}${msSalio(d) ? ` · <b>entra como última parada</b>` : ''}</div></div></label>`; };
  const filaLibre = v => `<label class="ms-dest nuevo"><input type="radio" name="ms-dest" value="v:${v.id}"><div><b>${esc(msVehNom(v))}</b>${v.conductor ? ' · ' + esc(v.conductor) : ''} <span class="pill p-mut nodot">Viaje nuevo</span><div class="mini">queda en B/. ${fmt(suma(ok))} de B/. ${fmt(maximoDe(v))}${cts(suma(ok)) > cts(maximoDe(v)) ? ' · <b class="ms-rojo">supera el máximo</b>' : ''}${nCap && !aptoVeh(v, { capota_baja: true }) ? ' · <b class="ms-rojo">no es capota baja</b>' : ''}</div></div></label>`;
  const manana = sumarDias(MS.fecha > hoy() ? MS.fecha : hoy(), 1);
  const tit = { agregar: 'Agregar', pasar: 'Pasar a otro camión', quitar: 'Quitar del camión', diferir: 'Diferir a otra fecha' }[modo];
  modal(`<h2>${tit} · ${ok.length} ${ok.length === 1 ? 'paquete' : 'paquetes'} · B/. ${fmt(suma(ok))}</h2>${msLi(ok)}
    ${fuera.length ? `<div class="mini ms-ambar">${fuera.length} marcado(s) no entran: ${esc([...new Set(fuera.map(razon))].join('; '))}.</div>` : ''}
    ${modo === 'agregar' || modo === 'pasar' ? `<div class="ms-dl-t">Camión de destino · ${esc(fechaLarga(MS.fecha))}</div><div class="ms-dests">${dests.length ? dests.map(fila).join('') : '<div class="mini">No hay viajes abiertos este día.</div>'}
      ${libres.length ? `<div class="mini ms-dl-sub">Camiones sin viaje este día · se crea un viaje nuevo de la ruta <select id="ms-zona" class="xs">${S.zonas.filter(z => z.activa !== false).sort((a, b) => (+a.orden || 99) - (+b.orden || 99)).map(z => `<option value="${esc(z.codigo)}" ${z.codigo === zonaDef ? 'selected' : ''}>${esc(z.nombre.split(' ·')[0])}</option>`).join('')}</select></div>${libres.map(filaLibre).join('')}` : ''}</div>` : ''}
    ${modo === 'quitar' ? `<p class="mini" style="margin:8px 0 0">Vuelven a <b>Elegible</b> sin camión: quedan en la pestaña «Sin camión» para asignarlos después.</p>` : ''}
    ${modo === 'diferir' ? `<label class="f" style="margin-top:8px">Entregar el<input type="date" id="ms-dif-f" value="${manana}" min="${sumarDias(hoy(), 1)}"></label>` : ''}
    ${cerrados.length ? `<label class="ms-check rojo"><input type="checkbox" id="ms-c-cerr"> ${cerrados.length === 1 ? `${esc(msFac(cerrados[0]))} ya estaba cerrado por el chofer` : `${cerrados.length} paquetes ya estaban cerrados por el chofer`} (${esc([...new Set(cerrados.map(p => ({ atendida: 'entregado', parcial: 'parcial', no_entregada: 'no entregado', reprogramada: 'no entregado' }[paradaDe(p).estado])))].join(', '))}). Confirmo que fue un error: se deshace ese cierre (se pierden su firma y fotos) y se ${modo === 'pasar' ? 'pasa a otro camión' : modo === 'quitar' ? 'quita del camión' : 'difiere'}. Si Zoho ya tenía la entrega, se deshace también allá.</label>` : ''}
    ${msHtmlMotivo()}
    <div id="ms-dl-extra"></div><div class="ms-efectos" id="ms-dl-ef"></div>
    <div class="form-err" id="ms-err" hidden></div>
    <div class="row" style="justify-content:flex-end;margin-top:12px"><button class="btn sec" data-accion="cerrar">Cancelar</button><button class="btn" id="ms-ok">${tit}</button></div>`);
  $('modal-body').classList.add('wide'); msMotivoEventos();
  const sel = () => { if (modo === 'quitar') return { tipo: 'elegible' }; if (modo === 'diferir') return { tipo: 'diferir', fecha: $('ms-dif-f').value };
    const x = document.querySelector('input[name="ms-dest"]:checked'); if (!x) return null; if (x.value.startsWith('v:')) { const v = S.vehiculos.find(y => y.id === x.value.slice(2)); return v ? { tipo: 'nuevo', v, zona: ($('ms-zona') || {}).value || zonaDef } : null; } const r = msRuta(x.value); return r ? { tipo: 'viaje', r } : null; };
  const excede = d => { if (!d) return false; if (d.tipo === 'nuevo') return cts(suma(ok)) > cts(maximoDe(d.v)); if (d.tipo !== 'viaje') return false; const max = maximoDe(veh(d.r.vehiculo_id) || {}); return !!max && cts(msMonto(d.r) + suma(ok.filter(p => p.ruta_id !== d.r.id))) > cts(max); };
  const capMal = d => !!nCap && !!d && (d.tipo === 'viaje' || d.tipo === 'nuevo') && !aptoVeh(d.tipo === 'nuevo' ? d.v : veh(d.r.vehiculo_id), { capota_baja: true });
  const pintar = () => { const d = sel(); const fisico = origSalio || (d && d.tipo === 'viaje' && msSalio(d.r)); const ex = excede(d), cm = capMal(d);
    $('ms-dl-extra').innerHTML = `${ex || cm ? `<label class="ms-check rojo"><input type="checkbox" id="ms-c-cap"> ${ex ? 'Autorizo cargar el camión por encima de su monto máximo. ' : ''}${cm ? 'Autorizo enviar paquetes de capota baja en un camión que no lo es. ' : ''}Queda a mi nombre.</label>` : ''}
      ${fisico ? `<div class="ms-fisico"><b>El camión ya ${origSalio && d && d.tipo === 'viaje' && msSalio(d.r) ? 'salió en ambos lados' : 'fue liberado o está en ruta'}: la mercancía se mueve físicamente.</b>
        <label class="f">Quién lo confirma en sitio *<input id="ms-c-quien" maxlength="80" placeholder="Nombre del encargado de bodega o del conductor"></label>
        <label class="ms-check"><input type="checkbox" id="ms-c-fis"> Confirmé que la mercancía ${modo === 'agregar' ? 'se cargó en el camión' : modo === 'pasar' ? 'pasó de un camión al otro' : 'se bajó del camión o vuelve a bodega'}.</label></div>` : ''}`;
    const ef = []; const os = [...new Set(ok.map(p => p.ruta_id).filter(Boolean))].map(msRuta).filter(Boolean);
    for (const o of os) if (!d || d.tipo !== 'viaje' || d.r.id !== o.id) ef.push(msSalio(o) ? `${o.codigo} (${msEstTxt(o)}): se quitan sus paradas pendientes, sube la versión y se avisa a ${o.conductor || 'el conductor'} y a bodega.` : o.estado === 'simulada' ? `${o.codigo}: se rehace la ruta.` : `${o.codigo}: se rehacen ruta, manifiesto y paquetes y se avisa a ${o.conductor || 'el conductor'}.`);
    if (d && d.tipo === 'viaje') ef.push(msSalio(d.r) ? `${d.r.codigo} (${msEstTxt(d.r)}): entran como últimas paradas en la app de ${d.r.conductor || 'el conductor'}${d.r.estado === 'liberada' ? ' y se pide a bodega el manifiesto adicional' : ''}.` : d.r.estado === 'simulada' ? `${d.r.codigo}: se rehace la ruta con los paquetes nuevos.` : `${d.r.codigo}: se rehacen ruta, manifiesto y paquetes, y se avisa a ${d.r.conductor || 'el conductor'}.`);
    if (d && d.tipo === 'nuevo') ef.push(`Se crea un viaje nuevo con ${msVehNom(d.v)} en ${msZonaNom(d.zona)}.`);
    if (d && d.tipo === 'elegible') ef.push('Los paquetes quedan elegibles y sin camión.'); if (d && d.tipo === 'diferir') ef.push(`Los paquetes quedan diferidos al ${d.fecha ? fmtFecha(d.fecha) : '…'}.`);
    ef.push('Queda en la auditoría con el motivo y tu nombre.');
    $('ms-dl-ef').innerHTML = d ? `<b>Qué va a pasar</b><ul>${ef.map(x => `<li>${esc(x)}</li>`).join('')}</ul>` : '<span class="mini">Elige el camión de destino.</span>'; $('ms-ok').disabled = !d; };
  document.querySelectorAll('input[name="ms-dest"]').forEach(x => x.onchange = pintar); if ($('ms-dif-f')) $('ms-dif-f').onchange = pintar; pintar();
  $('ms-ok').onclick = async () => {
    const d = sel(); if (!d) return; const M = msLeerMotivo('ms-err'); if (!M) return;
    if (d.tipo === 'diferir' && (!d.fecha || d.fecha <= hoy())) return formError('ms-err', 'Elige una fecha posterior a hoy.', 'ms-dif-f');
    if (d.tipo === 'nuevo' && !d.zona) return formError('ms-err', 'Elige la ruta del viaje nuevo.', 'ms-zona');
    if ($('ms-c-cerr') && !$('ms-c-cerr').checked) return formError('ms-err', 'Confirma que el cierre del chofer fue un error y se debe deshacer.', 'ms-c-cerr');
    if ($('ms-c-cap') && !$('ms-c-cap').checked) return formError('ms-err', 'Marca la autorización para seguir.', 'ms-c-cap');
    if ($('ms-c-quien')) { M.confirmo = $('ms-c-quien').value.trim(); if (M.confirmo.length < 3) return formError('ms-err', 'Escribe quién confirma el movimiento en sitio.', 'ms-c-quien'); if (!$('ms-c-fis').checked) return formError('ms-err', 'Confirma que la mercancía se movió físicamente.', 'ms-c-fis'); }
    M.forzado = excede(d); M.capota = capMal(d); M.tipo = modo; M.reabrir = new Set(cerrados.map(p => p.id)); $('ms-ok').disabled = true; $('ms-ok').textContent = 'Aplicando…';
    try { const res = await msEjecutarMover(ok.map(p => p.id), d, M); closeModal(); MS.sel.clear(); ok.forEach(p => MS.sinSel.delete(p.id)); renderMesa(); await loadAll(); render();
      toast(`${res.hechos} ${res.hechos === 1 ? 'paquete' : 'paquetes'} ${d.tipo === 'elegible' ? 'quedan elegibles sin camión' : d.tipo === 'diferir' ? 'diferidos al ' + fmtFecha(d.fecha) : '→ ' + res.destino}${res.omitidos.length ? ` · ${res.omitidos.length} no se movieron: ${res.omitidos[0]}` : ''}`, res.hechos ? 'ok' : 'error'); }
    catch (e) { $('ms-ok').disabled = false; $('ms-ok').textContent = tit; formError('ms-err', 'No se pudo aplicar: ' + (e.message || e)); }
  };
}

/* ---------- motor: mueve paquetes entre viajes en cualquier estado ----------
   dest: { tipo:'viaje', r } | { tipo:'nuevo', v, zona } | { tipo:'elegible' } | { tipo:'diferir', fecha }.
   Viajes que no han salido: se rehacen (rehacerRuta). Viajes liberados o en ruta: no se rehacen; se quitan o agregan paradas
   pendientes, se ajustan los totales por diferencia (los paquetes ya entregados pueden no estar cargados) y sube la versión. */
async function msEjecutarMover(ids, dest, M) {
  const omitidos = [], fuera = new Set(), txt = M.txt, ahora = () => new Date().toISOString(), aud = [];
  // 0. paquetes que el chofer ya había cerrado: primero se deshace el cierre (queda pendiente y «planificado»)
  for (const id of (M.reabrir || [])) { const p0 = msPed(id); const s0 = p0 && S.paradas.find(x => x.ruta_id === p0.ruta_id && x.pedido_id === id); if (!s0) continue;
    try { await msReabrir(s0, 'pendiente', M); Object.assign(p0, { estado: 'planificado' }); s0.estado = 'pendiente';
      aud.push(msAud('paradas', s0.id, 'mesa_reabrir', `${(msRuta(p0.ruta_id) || {}).codigo || ''} · ${msFac(p0)}: se deshace el cierre del chofer para moverlo · motivo: ${txt}`, { lote: M.lote + '-r', tipo: 'reabrir', motivo: M.motivo, motivo_nombre: M.motivo_nombre, area: M.area, nota: M.nota, confirmo: M.confirmo || null, origen: msVia(msRuta(p0.ruta_id)), destino: null, destino_txt: 'Vuelve a pendiente', factura: msFac(p0), monto: +p0.valor || 0 })); }
    catch (e) { omitidos.push(`${msFac(p0)}: ${e.message || e}`); fuera.add(id); } }
  // 1. se vuelve a leer el estado de las paradas de los viajes que ya salieron: el conductor pudo cerrarlas mientras tanto
  let P = ids.map(msPed).filter(p => p && !fuera.has(p.id)); const snap = new Map(P.map(p => [p.id, msVia(p.ruta_id ? msRuta(p.ruta_id) : null)]));
  const salidos = [...new Set(P.map(p => p.ruta_id).filter(id => msSalio(msRuta(id))))];
  for (const rid of salidos) { const frescas = await DB.all('paradas', { ruta_id: rid }); const rr = (await DB.all('rutas', { id: rid }))[0];
    if (rr) Object.assign(msRuta(rid), { estado: rr.estado, version: rr.version, cambios: rr.cambios });
    for (const p of P.filter(x => x.ruta_id === rid)) { const s = frescas.find(x => x.pedido_id === p.id); if (!s || s.estado !== 'pendiente' || msCerrado(msRuta(rid))) { omitidos.push(`${msFac(p)}: su parada ya no está pendiente`); fuera.add(p.id); } } }
  P = P.filter(p => !fuera.has(p.id) && !(dest.tipo === 'viaje' && p.ruta_id === dest.r.id));
  if (dest.tipo === 'viaje') { const dr = (await DB.all('rutas', { id: dest.r.id }))[0]; if (!dr || msCerrado(dr)) throw new Error(`${dest.r.codigo} ya está cerrado`); Object.assign(dest.r, { estado: dr.estado, version: dr.version, cambios: dr.cambios }); if (msSalio(dest.r) && !msOperar()) throw new Error(`${dest.r.codigo} ya salió: requiere el permiso «Mesa de despacho»`); }
  if (!P.length) { if (aud.length) await DB.insert('auditoria', aud); return { hechos: 0, omitidos, destino: '' }; }
  if (M.forzado || M.capota) { const w = dest.tipo === 'nuevo' ? dest.v : veh(dest.r.vehiculo_id) || {}; await DB.audit('rutas', 'capacidad_consentida', `${P.length} paquete(s) a ${dest.tipo === 'nuevo' ? 'viaje nuevo' : dest.r.codigo} ${w.placa || ''}: ${M.forzado ? 'por encima del máximo de B/. ' + fmt(maximoDe(w)) : ''}${M.capota ? ' capota baja en camión que no lo es' : ''} · autorizó ${ACTOR} · motivo: ${txt}`, ACTOR, false, dest.tipo === 'viaje' ? dest.r.id : null); }
  // 2. viaje nuevo: lo crea el mismo código de «Asignar camión» con el primer paquete
  let d = dest.tipo === 'viaje' ? dest.r : null, primero = null; const idsOk = P.map(p => p.id);
  if (dest.tipo === 'nuevo') { const p0 = P[0], F0 = S.planFecha; S.planFecha = MS.fecha;
    try { await crearViajeManual(p0, dest.v, dest.zona, `Mesa de despacho · ${txt}`); } finally { S.planFecha = F0; }
    d = S.rutas.find(r => r.origen === 'manual' && S.pedidos.some(x => x.id === p0.id && x.ruta_id === r.id) && r.id !== (snap.get(p0.id) || {}).id);
    if (!d) throw new Error('no se pudo crear el viaje nuevo'); primero = p0.id; await DB.update('pedidos', { id: p0.id }, { fecha_programada: MS.fecha }); }
  P = idsOk.map(msPed).filter(Boolean); const resto = P.filter(p => p.id !== primero); const dSal = msSalio(d);
  const fij = { fijado: true, fijado_por: ACTOR, fijado_en: ahora() };
  const fila = p => { const o = snap.get(p.id);
    if (dest.tipo === 'elegible') return { ruta_id: null, estado: 'elegible', causa: `Quitado de ${o ? o.codigo : 'su viaje'} por ${ACTOR} (Mesa de despacho · ${txt}): elegible sin camión`, fijado: false, fijado_por: null, fijado_en: null };
    if (dest.tipo === 'diferir') return { ruta_id: null, estado: 'diferido', fecha_programada: dest.fecha, causa: `Diferida al ${fechaLarga(dest.fecha)}${o ? ` desde ${o.codigo} (${fmtFecha(MS.fecha)})` : ''} por ${ACTOR} · ${txt}`, fijado: false, fijado_por: null, fijado_en: null };
    return Object.assign({ ruta_id: d.id, estado: 'planificado', fecha_programada: d.fecha, causa: dSal ? `Agregado a mano a ${d.codigo} ya ${d.estado === 'en_ruta' ? 'en ruta' : 'liberado'} (${txt})` : `Asignado a ${d.codigo} del ${fmtFecha(d.fecha)} (Mesa de despacho · ${txt})` }, fij); };
  await Promise.all(resto.map(async p => { const f = fila(p); await DB.update('pedidos', { id: p.id }, Object.assign({ updated_at: ahora() }, f)); Object.assign(p, f); }));
  // 3. viajes de origen
  const porOrigen = new Map(); for (const p of P) { const o = snap.get(p.id); if (o && (!d || o.id !== d.id)) (porOrigen.get(o.id) || porOrigen.set(o.id, []).get(o.id)).push(p); }
  for (const [oid, L] of porOrigen) { const o = msRuta(oid); if (!o) continue; const facs = L.map(msFac);
    if (msSalio(o)) {
      for (const p of L) { await DB.remove('paradas', { ruta_id: o.id, pedido_id: p.id }); S.paradas = S.paradas.filter(s => !(s.ruta_id === o.id && s.pedido_id === p.id)); }
      await msAjustar(o, totalesDe(L), -1);
      await DB.notificar('telegram', o.conductor, 'conductor', `${o.codigo} cambió (v${o.version})`, `${o.codigo} v${o.version}: ${facs.join(', ')} ya no ${facs.length === 1 ? 'va' : 'van'} en tu ruta${d ? `: ${facs.length === 1 ? 'pasa' : 'pasan'} a ${d.codigo}${d.conductor ? ' (' + d.conductor + ')' : ''}` : ''}. ${o.estado === 'en_ruta' ? (d && msSalio(d) ? 'Coordina la entrega de la mercancía.' : 'Trae la mercancía de vuelta a bodega.') : 'Bodega retira la mercancía del camión.'}`, 'paquete quitado de camión ' + msEstTxt(o), o.id);
      await DB.alerta('cambios', 'alta', `${(veh(o.vehiculo_id) || {}).placa || o.codigo}: ${facs.length} ${facs.length === 1 ? 'paquete sale' : 'paquetes salen'} de un camión ${msEstTxt(o)}`, `${facs.join(', ')} ${d ? '→ ' + d.codigo : dest.tipo === 'diferir' ? 'diferidos al ' + fmtFecha(dest.fecha) : 'quedan sin camión'}. ${o.estado === 'en_ruta' ? 'La mercancía está en la calle: confirmar el traspaso o su regreso a bodega.' : 'Bajar la mercancía del camión antes de que salga.'} Motivo: ${txt}.`, 'ruta', 'Encargado de bodega');
    } else { await rehacerRuta(o, `Mesa de despacho · ${txt}`); const sigue = msRuta(o.id);
      if (sigue && o.estado !== 'simulada' && o.conductor) await DB.notificar('telegram', o.conductor, 'conductor', `${o.codigo}: salen ${facs.length} factura(s)`, `${facs.join(', ')} ya no van en tu viaje ${o.codigo}${d ? `: pasan a ${d.codigo}` : ''}. Retira su mercancía del área ${o.color_nombre || ''}.`, 'cambio de ruta (B8)', o.id); } }
  // 4. viaje de destino
  if (d) { const dd = msRuta(d.id) || d; const entran = resto.filter(p => (snap.get(p.id) || {}).id !== dd.id); const facs = entran.map(msFac);
    if (msSalio(dd) && entran.length) {
      let seq = S.paradas.filter(x => x.ruta_id === dd.id).reduce((m, x) => Math.max(m, +x.secuencia || 0), 0);
      const filas = entran.map(p => { const dp = dst(p), c = cli(p.cliente_id) || {}; return { ruta_id: dd.id, secuencia: ++seq, tipo: 'entrega', pedido_id: p.id, cliente_id: c.id || p.cliente_id, lat: dp.lat != null ? +dp.lat : null, lng: dp.lng != null ? +dp.lng : null, eta: null, ventana_inicio: c.ventana_inicio || null, ventana_fin: c.ventana_fin || null, duracion_min: c.tiempo_servicio_min || 15, km_tramo: 0, estado: 'pendiente', notas: `Agregado a mano con el camión ${msEstTxt(dd)} (${ACTOR}).` }; });
      for (const p of entran) await DB.remove('paradas', { ruta_id: dd.id, pedido_id: p.id });
      await DB.insert('paradas', filas); await msAjustar(dd, totalesDe(entran), 1);
      await DB.notificar('telegram', dd.conductor, 'conductor', `${dd.codigo} cambió (v${dd.version})`, `${dd.codigo} v${dd.version}: ${facs.join(', ')} ${facs.length === 1 ? 'se agregó' : 'se agregaron'} a tu ruta como ${facs.length === 1 ? 'última parada' : 'últimas paradas'}.`, 'agregado a camión ' + msEstTxt(dd), dd.id);
      if (dd.estado === 'liberada' && typeof mdAvisarAdicional === 'function') await mdAvisarAdicional(dd.id, facs.join(', '));
      else await DB.alerta('cambios', 'alta', `${(veh(dd.vehiculo_id) || {}).placa || dd.codigo}: ${facs.length} ${facs.length === 1 ? 'paquete se agregó' : 'paquetes se agregaron'} con el camión en ruta`, `${facs.join(', ')} → ${dd.codigo}. Confirmar con ${dd.conductor || 'el conductor'} que recibió la mercancía. Motivo: ${txt}.`, 'ruta', 'Encargado de bodega');
    } else if (!msSalio(dd) && entran.length) { await rehacerRuta(dd, `Mesa de despacho · ${txt}`);
      if (dd.estado !== 'simulada') { if (dd.conductor) await DB.notificar('telegram', dd.conductor, 'conductor', `${dd.codigo}: entran ${facs.length} factura(s)`, `${facs.join(', ')} entran a tu viaje ${dd.codigo}: imprimir sus paquetes con color ${dd.color_nombre || ''}.`, 'cambio de ruta (B8)', dd.id); if (typeof mdAvisarAdicional === 'function') await mdAvisarAdicional(dd.id, facs.join(', ')); } } }
  // 5. auditoría: una fila por paquete, todas con el mismo lote
  const acc = dest.tipo === 'elegible' ? 'quitado_camion' : dest.tipo === 'diferir' ? 'diferido' : 'reasignacion';
  for (const p of P) { const o = snap.get(p.id); const dv = d ? msVia(msRuta(d.id) || d) : null;
    aud.push(msAud('pedidos', p.id, acc, `${msFac(p)} (${p.numero_so}) ${o ? o.codigo + (o.estado !== 'simulada' ? ' [' + ({ liberada: 'liberado', en_ruta: 'en ruta' }[o.estado] || 'por salir') + ']' : '') : 'sin camión'} → ${dv ? dv.codigo + (msSalio(dv) ? ' [' + msEstTxt(dv) + ', última parada]' : '') : dest.tipo === 'diferir' ? 'diferida al ' + fmtFecha(dest.fecha) : 'elegible sin camión'} · Mesa de despacho · motivo: ${txt}${M.confirmo ? ' · confirmó en sitio: ' + M.confirmo : ''}`,
      { lote: M.lote, tipo: M.tipo, motivo: M.motivo, motivo_nombre: M.motivo_nombre, area: M.area, nota: M.nota, confirmo: M.confirmo || null, forzado: !!M.forzado, origen: o, destino: dv, destino_txt: dv ? '' : dest.tipo === 'diferir' ? 'Diferido al ' + fmtFecha(dest.fecha) : 'Sin camión', factura: msFac(p), monto: +p.valor || 0 })); }
  await DB.insert('auditoria', aud);
  return { hechos: P.length, omitidos, destino: d ? d.codigo : '' };
}
async function msAjustar(r, t, signo) {
  const v = veh(r.vehiculo_id) || {}; const n = k => Math.max(0, Math.round(((+r[k] || 0) + signo * (+t[k] || 0)) * 100) / 100);
  const row = { valor: n('valor'), valor_neto: n('valor_neto'), peso_kg: n('peso_kg'), volumen_m3: Math.max(0, +(((+r.volumen_m3 || 0) + signo * (+t.volumen_m3 || 0)).toFixed(4))), cajas: Math.max(0, Math.round((+r.cajas || 0) + signo * (+t.cajas || 0))), version: (+r.version || 1) + 1, cambios: (+r.cambios || 0) + 1 };
  row.limite = cts(row.valor) > cts(maximoDe(v)) && maximoDe(v) ? `excede el monto máximo (B/. ${fmt(row.valor)} de ${fmt(maximoDe(v))})` : null;
  await DB.update('rutas', { id: r.id }, row); Object.assign(r, row);
}

/* ---------- ventana: cerrar clientes desde administración (uno o varios) ---------- */
function msDlgCerrar(r, ids) {
  if (!exige('seguimiento.incidencias') || !r) return; const cerr = MS_CERR_OK.includes(r.estado);
  if (!msSalio(r) && !cerr) return toast('El cierre desde administración es para viajes liberados, en ruta o cerrados.', 'error');
  if (cerr && !msOperar()) return toast('Cerrar un cliente en un viaje ya cerrado requiere el permiso «Mesa de despacho».', 'error');
  const St = msParadas(r).filter(s => ids.includes(s.pedido_id) && msCerrable(r, s)); if (!St.length) return toast(cerr ? 'Las paradas marcadas ya están cerradas o su paquete ya no está en este viaje.' : 'Las paradas marcadas ya están cerradas.', 'error');
  const causas = typeof causasEntregaPara === 'function' ? causasEntregaPara(S.causasEntrega || [], 'no_entrega') : [];
  const clientes = [...new Set(St.map(s => (cli(s.cliente_id) || {}).nombre || 'Cliente'))];
  modal(`<h2>Cerrar ${St.length === 1 ? 'cliente' : St.length + ' paquetes'} · ${esc(r.codigo)}</h2><div class="mini">${esc(r.conductor || 'sin conductor')} · ${esc(clientes.join(', ').slice(0, 200))}</div>${msLi(St.map(s => msPed(s.pedido_id)).filter(Boolean))}
    <div class="alert warn" style="margin:8px 0"><span class="dot"></span><div><b>Cierre desde administración, sin firma del cliente</b><div class="mini">Úsalo solo cuando comprobaste con el chofer lo que pasó en sitio. Queda marcado con tu nombre. La entrega parcial solo se registra desde la app del conductor.${cerr ? ' <b>El viaje ya está cerrado:</b> como «No entregada», el paquete queda en «Sin camión» para devolverlo a planificación.' : ''}</div></div></div>
    <div class="ms-dl-res"><label class="ms-check"><input type="radio" name="ms-res" value="total" checked> Entrega total</label><label class="ms-check"><input type="radio" name="ms-res" value="no"> No entregada</label></div>
    <label class="f" id="ms-rec-box">Nombre de quien recibe *<input id="ms-rec" maxlength="80"></label>
    <label class="f" id="ms-cau-box" hidden>Causa de la no entrega *<select id="ms-cau"><option value="">Elige la causa…</option>${causas.map(x => `<option value="${esc(x.codigo)}">${esc(x.nombre)}</option>`).join('')}</select></label>
    <label class="f" id="ms-fr-box" hidden>¿El cliente pidió otra fecha? (opcional)<input id="ms-fr" type="date" min="${hoy()}"><span class="mini">En blanco: sigue en el camión y va primero en su próximo viaje.</span></label>
    <label class="f">Cómo se comprobó y con quién *<input id="ms-comp" maxlength="200" placeholder="Ej.: llamada con el chofer a las 10:40, GPS en el cliente"></label>
    ${msHtmlMotivo()}
    <label class="ms-check rojo" id="ms-c-tot-box"><input type="checkbox" id="ms-c-tot"> Confirmé con el chofer que ${St.length === 1 ? 'el paquete se entregó completo' : 'los ' + St.length + ' paquetes se entregaron completos'}.</label>
    <div class="form-err" id="ms-err" hidden></div>
    <div class="row" style="justify-content:flex-end;margin-top:12px"><button class="btn sec" data-accion="cerrar">Cancelar</button><button class="btn" id="ms-ok">Cerrar ${St.length === 1 ? 'cliente' : St.length}</button></div>`);
  msMotivoEventos(); const res = () => (document.querySelector('input[name="ms-res"]:checked') || {}).value;
  document.querySelectorAll('input[name="ms-res"]').forEach(x => x.onchange = () => { const no = res() === 'no'; $('ms-rec-box').hidden = no; $('ms-c-tot-box').hidden = no; $('ms-cau-box').hidden = !no; $('ms-fr-box').hidden = !no || cerr; });
  const cm = msMotivos().find(x => x.codigo === 'conductor_app'); if (cm) $('ms-m-cod').value = cm.codigo;
  $('ms-ok').onclick = async () => {
    const rr = res(), rec = $('ms-rec').value.trim(), comp = $('ms-comp').value.trim(), cs = causas.find(x => x.codigo === $('ms-cau').value), fr = rr === 'no' && !cerr ? $('ms-fr').value : '', tras = cerr ? ' con el viaje ya cerrado' : '';
    if (rr === 'total' && rec.length < 2) return formError('ms-err', 'Escribe el nombre de quien recibe.', 'ms-rec');
    if (rr === 'no' && !cs) return formError('ms-err', 'Elige la causa de la no entrega.', 'ms-cau');
    if (fr && fr < hoy()) return formError('ms-err', 'La fecha pedida no puede ser anterior a hoy.', 'ms-fr');
    if (comp.length < 3) return formError('ms-err', 'Explica cómo se comprobó y con quién.', 'ms-comp');
    const M = msLeerMotivo('ms-err'); if (!M) return;
    if (rr === 'total' && !$('ms-c-tot').checked) return formError('ms-err', 'Confirma que hablaste con el chofer y la entrega fue completa.', 'ms-c-tot');
    $('ms-ok').disabled = true; $('ms-ok').textContent = 'Cerrando…'; const aud = [], fallos = []; let hechos = 0;
    for (const s of St) { const p = msPed(s.pedido_id) || {}, c = cli(s.cliente_id) || {};
      const resultado = rr === 'total' ? `Entrega total · cerrada por administración (${ACTOR})${tras}: ${comp}` : `No entregada · ${cs.nombre}${fr ? ` · el cliente pide entrega el ${fmtFecha(fr)}` : ''} · cerrada por administración (${ACTOR})${tras}: ${comp}`;
      try { await DB.rpc('registrar_entrega', { parada: s.id, resultado: rr, datos: { cierre_admin: true, nota_admin: comp, receptor: rr === 'total' ? rec : null, resultado, fecha_reprogramada: fr || null }, lineas: [] }); hechos++;
        aud.push(msAud('paradas', s.id, 'cierre_administracion', `${r.codigo} · ${c.nombre || ''} · ${msFac(p)}: ${resultado} · motivo: ${M.txt}`, { lote: M.lote, tipo: 'cerrar', motivo: M.motivo, motivo_nombre: M.motivo_nombre, area: M.area, nota: M.nota, confirmo: comp, origen: msVia(r), destino: null, destino_txt: rr === 'total' ? 'Entrega total' : 'No entregada', factura: msFac(p), monto: +p.valor || 0 }));
        if (rr === 'no') await DB.alerta('no_entrega', 'alta', `${r.codigo} · ${c.nombre || ''}: no entregada (cerrada por administración)`, `${msFac(p)}: ${cs.nombre}. ${comp}. Acción para ${c.ejecutivo || 'el ejecutivo'}.`, 'pedido', c.ejecutivo || 'Gerente de operaciones');
      } catch (e) { fallos.push(`${msFac(p)}: ${e.message || e}`); } }
    if (hechos) { if (!cerr) { try { await DB.update('rutas', { id: r.id }, { version: (+r.version || 1) + 1 }); } catch (e) { console.warn('versión del viaje', e); } } await DB.insert('auditoria', aud); }
    if (!hechos) { $('ms-ok').disabled = false; $('ms-ok').textContent = 'Cerrar'; return formError('ms-err', 'No se pudo cerrar: ' + fallos[0]); }
    closeModal(); MS.sel.clear(); renderMesa(); await loadAll(); render(); toast(`${hechos} ${hechos === 1 ? 'paquete cerrado' : 'paquetes cerrados'} en ${r.codigo}${fallos.length ? ` · ${fallos.length} con error: ${fallos[0]}` : ''}`, fallos.length ? 'error' : 'ok');
  };
}


/* ---------- ventana: marcar como entregados los «sin gestionar» (18-dic-2026, Miguel) ----------
   El conductor no cerró al cliente en la app y el viaje ya se cerró: el paquete sigue «planificado» en ese viaje. Los viajes de
   más de 3 días no traen sus paradas a memoria (S.rutasRef), así que se leen de la base al abrir la ventana. Solo «Entrega
   total»: lo que no se entregó se devuelve a planificación con el botón de siempre. */
async function msDlgEntregarVueltos(ids) {
  if (!exige('seguimiento.incidencias')) return; if (!msOperar()) return toast('Marcar entregas de un viaje ya cerrado requiere el permiso «Mesa de despacho».', 'error');
  const P = [...new Set(ids)].map(msPed).filter(msPuedeEntregarVuelto); if (!P.length) return toast('Marca paquetes «Sin gestionar».', 'error');
  let filas; try { filas = await porIds('paradas', 'pedido_id', P.map(p => p.id), 'secuencia', DB.PARADAS_LIGERO); } catch (e) { return toast('No se pudieron leer las paradas: ' + (e.message || e), 'error'); }
  const pares = P.map(p => ({ p, r: reproRutaDe(p) || {}, s: filas.find(x => x.pedido_id === p.id && x.ruta_id === p.ruta_id && ['pendiente', 'en_sitio'].includes(x.estado)) }));
  const L = pares.filter(x => x.s), sinParada = pares.filter(x => !x.s);
  if (!L.length) return toast('Esos paquetes no tienen una parada abierta en su viaje: no hay nada que cerrar.', 'error');
  const monto = L.reduce((t, x) => t + (+x.p.valor || 0), 0), viajes = [...new Set(L.map(x => `${x.r.codigo || ''} (${fmtFecha(x.r.fecha)})`))];
  modal(`<h2>Marcar ${L.length === 1 ? 'como entregado' : L.length + ' paquetes como entregados'}</h2><div class="mini">${esc(viajes.join(', ').slice(0, 220))} · B/. ${fmt(monto)}</div>
    <ul class="ms-dl-li" style="max-height:180px;overflow:auto">${L.map(x => `<li><b>${esc(msFac(x.p))}</b> ${esc((cli(x.p.cliente_id) || {}).nombre || '')} · B/. ${fmt(x.p.valor)} <span class="mini">· ${esc(x.r.codigo || '')} del ${esc(fmtFecha(x.r.fecha))}${x.r.conductor ? ' · ' + esc(x.r.conductor) : ''}</span></li>`).join('')}</ul>
    ${sinParada.length ? `<div class="mini" style="margin:4px 0">${sinParada.length === 1 ? 'Se omite 1 paquete' : 'Se omiten ' + sinParada.length + ' paquetes'} sin parada abierta en su viaje: ${esc(sinParada.map(x => msFac(x.p)).join(', ').slice(0, 200))}.</div>` : ''}
    <div class="alert warn" style="margin:8px 0"><span class="dot"></span><div><b>Entrega sin firma del cliente, con el viaje ya cerrado</b><div class="mini">Úsalo solo para lo que comprobaste que se entregó completo (con el conductor, el cliente o el documento firmado). Queda marcado con tu nombre. Lo que no se entregó no va aquí: usa «Devolver a planificación».</div></div></div>
    <label class="f">Nombre de quien recibió *<input id="ms-rec" maxlength="80">${L.length > 1 ? '<span class="mini">Se guarda el mismo nombre en todos. Si son clientes distintos, márcalos por cliente o escribe quién lo confirma (p. ej. «según el conductor»).</span>' : ''}</label>
    <label class="f">Cómo se comprobó y con quién *<input id="ms-comp" maxlength="200" placeholder="Ej.: el conductor lo confirmó por teléfono; documento firmado en Gestión documental"></label>
    ${msHtmlMotivo()}
    <label class="ms-check rojo"><input type="checkbox" id="ms-c-tot"> Confirmé que ${L.length === 1 ? 'el paquete se entregó completo' : 'los ' + L.length + ' paquetes se entregaron completos'}.</label>
    <div class="form-err" id="ms-err" hidden></div>
    <div class="row" style="justify-content:flex-end;margin-top:12px"><button class="btn sec" data-accion="cerrar">Cancelar</button><button class="btn" id="ms-ok">Marcar ${L.length === 1 ? 'entregado' : L.length + ' entregados'}</button></div>`);
  msMotivoEventos(); const cm = msMotivos().find(x => x.codigo === 'conductor_app'); if (cm) $('ms-m-cod').value = cm.codigo;
  $('ms-ok').onclick = async () => {
    const rec = $('ms-rec').value.trim(), comp = $('ms-comp').value.trim();
    if (rec.length < 2) return formError('ms-err', 'Escribe el nombre de quien recibió.', 'ms-rec');
    if (comp.length < 3) return formError('ms-err', 'Explica cómo se comprobó y con quién.', 'ms-comp');
    const M = msLeerMotivo('ms-err'); if (!M) return;
    if (!$('ms-c-tot').checked) return formError('ms-err', 'Confirma que la entrega fue completa.', 'ms-c-tot');
    const txtOk = $('ms-ok').textContent; $('ms-ok').disabled = true; $('ms-ok').textContent = 'Marcando…'; const aud = [], fallos = []; let hechos = 0;
    const resultado = `Entrega total · cerrada por administración (${ACTOR}) con el viaje ya cerrado: ${comp}`;
    for (const { p, r, s } of L) { const c = cli(p.cliente_id) || {};
      try { await DB.rpc('registrar_entrega', { parada: s.id, resultado: 'total', datos: { cierre_admin: true, nota_admin: comp, receptor: rec, resultado }, lineas: [] }); hechos++;
        aud.push(msAud('paradas', s.id, 'cierre_administracion', `${r.codigo || ''} (${fmtFecha(r.fecha)}) · ${c.nombre || ''} · ${msFac(p)}: ${resultado} · motivo: ${M.txt}`, { lote: M.lote, tipo: 'cerrar', motivo: M.motivo, motivo_nombre: M.motivo_nombre, area: M.area, nota: M.nota, confirmo: comp, origen: msVia(r), destino: null, destino_txt: 'Entrega total', factura: msFac(p), monto: +p.valor || 0, sin_gestionar: true }));
      } catch (e) { fallos.push(`${msFac(p)}: ${e.message || e}`); } }
    if (hechos) { try { await DB.insert('auditoria', aud); } catch (e) { console.warn('auditoría del cierre', e); fallos.push('no se guardó la auditoría: ' + (e.message || e)); } }
    if (!hechos) { $('ms-ok').disabled = false; $('ms-ok').textContent = txtOk; return formError('ms-err', 'No se pudo marcar: ' + fallos[0]); }
    closeModal(); MS.sinSel.clear(); renderMesa(); await loadAll(); render(); toast(`${hechos} ${hechos === 1 ? 'paquete marcado como entregado' : 'paquetes marcados como entregados'}${fallos.length ? ` · ${fallos.length} con error: ${fallos[0]}` : ''}`, fallos.length ? 'error' : 'ok');
  };
}
/* ---------- ventana: cambiar conductor (cualquier estado antes de cerrar) ---------- */
function msDlgConductor(r) {
  if (!r || msCerrado(r)) return; const enRuta = r.estado === 'en_ruta', cambio = !!r.conductor;
  if (enRuta ? !(msOperar() && puede('conductor.cambiar')) : !(typeof ccPuedeAsignar === 'function' ? (cambio ? ccPuedeCambiar() : ccPuedeAsignar()) : puede('planificar'))) return toast('Tu rol no puede cambiar el conductor de este viaje.', 'error');
  const conds = S.personas.filter(p => p.rol === 'conductor' && p.activo !== false).map(p => p.nombre).sort((a, b) => a.localeCompare(b, 'es'));
  const ocup = n => S.rutas.filter(x => x.conductor === n && x.id !== r.id && x.fecha === r.fecha && !msCerrado(x)).map(x => `${x.codigo} (${msEstTxt(x)})`);
  const mot = typeof motivosCambioConductor === 'function' ? motivosCambioConductor(S.motivosCambioConductor || []) : [];
  modal(`<h2>${cambio ? 'Cambiar' : 'Asignar'} conductor · ${esc(r.codigo)}</h2><div class="mini">${esc(msVehNom(veh(r.vehiculo_id)))} · ${rpill(r.estado)} · hoy: <b>${esc(r.conductor || 'sin conductor')}</b></div>
    <label class="f" style="margin-top:10px">Conductor nuevo *<select id="ms-cn"><option value="">Elige…</option>${conds.filter(n => n !== r.conductor).map(n => `<option value="${esc(n)}">${esc(n)}${ocup(n).length ? ' · lleva ' + esc(ocup(n).join(', ')) : ''}</option>`).join('')}</select></label>
    ${cambio ? `<label class="f" style="margin-top:8px">Motivo *<select id="ms-cm">${mot.map(m => `<option value="${esc(m.codigo)}">${esc(m.nombre)}</option>`).join('')}</select></label><label class="f" style="margin-top:8px">Nota <span class="mini">(obligatoria en algunos motivos)</span><input id="ms-cnota" maxlength="200"></label>` : ''}
    ${enRuta ? `<div class="ms-fisico"><b>El viaje ya está en ruta: es un relevo en la calle.</b><div class="mini">Solo cambia este viaje. El conductor nuevo lo verá en su app con las paradas que falten; el anterior deja de verlo. El camión conserva su conductor habitual.</div>
      <label class="f">Quién lo confirma en sitio *<input id="ms-c-quien" maxlength="80" placeholder="Nombre de quien coordinó el relevo"></label><label class="ms-check"><input type="checkbox" id="ms-c-fis"> Confirmé que el conductor nuevo ya tiene el camión y la documentación.</label></div>`
      : r.estado === 'liberada' ? '<div class="alert warn" style="margin-top:8px"><span class="dot"></span><div><b>Viaje ya liberado</b><div class="mini">Entrega la documentación al conductor nuevo. El cambio aplica al camión y a sus viajes por salir.</div></div></div>' : '<div class="mini" style="margin-top:8px">El cambio aplica al camión y a todos sus viajes por salir.</div>'}
    <div class="form-err" id="ms-err" hidden></div>
    <div class="row" style="justify-content:flex-end;margin-top:12px"><button class="btn sec" data-accion="cerrar">Cancelar</button><button class="btn" id="ms-ok">${cambio ? 'Cambiar' : 'Asignar'}</button></div>`);
  $('ms-ok').onclick = async () => {
    const n = $('ms-cn').value; if (!n) return formError('ms-err', 'Elige el conductor nuevo.', 'ms-cn');
    let motivo = null, m = null; if (cambio) { m = mot.find(x => x.codigo === $('ms-cm').value); const nota = $('ms-cnota').value.trim(); if (!m) return formError('ms-err', 'Elige el motivo.', 'ms-cm'); if (m.requiere_nota && nota.length < 3) return formError('ms-err', 'Explica el motivo en la nota.', 'ms-cnota'); motivo = m.nombre + (nota ? ': ' + nota : ''); }
    let quien = null; if (enRuta) { quien = $('ms-c-quien').value.trim(); if (quien.length < 3) return formError('ms-err', 'Escribe quién confirma el relevo en sitio.', 'ms-c-quien'); if (!$('ms-c-fis').checked) return formError('ms-err', 'Confirma que el conductor nuevo ya tiene el camión.', 'ms-c-fis'); if (!motivo) motivo = 'Relevo en ruta'; }
    $('ms-ok').disabled = true; const ant = r.conductor || null;
    try {
      if (enRuta) { if (DB.getMode() === 'supabase') await DB.rpc('mesa_cambiar_conductor', { rid: r.id, nombre: n, motivo, confirmado_por: quien });
        else { const otro = S.rutas.find(x => x.conductor === n && x.id !== r.id && x.estado === 'en_ruta'); if (otro) throw new Error(`${n} ya está en ruta con ${otro.codigo}: no puede llevar dos viajes a la vez`); await DB.update('rutas', { id: r.id }, { conductor: n, version: (+r.version || 1) + 1, cambios: (+r.cambios || 0) + 1 }); await DB.audit('rutas', 'conductor_cambiado', `${r.codigo}: conductor ${ant || '—'} → ${n} · viaje en ruta · motivo: ${motivo} · confirmó en sitio: ${quien}`, ACTOR, false, r.id); }
        await DB.notificar('telegram', n, 'conductor', `${r.codigo}: tomas este viaje`, `Relevas a ${ant || 'el conductor anterior'} en ${r.codigo}. Abre la app: verás las paradas que faltan.`, 'relevo en ruta', r.id);
        if (ant) await DB.notificar('telegram', ant, 'conductor', `${r.codigo}: te releva ${n}`, `${n} continúa el viaje ${r.codigo}. Entrégale el camión y la documentación.`, 'relevo en ruta', r.id);
      } else await ccEjecutar({ tipo: 'ruta', id: r.id, nombre: n, motivo, autorizado: ACTOR });
      await DB.insert('auditoria', [msAud('rutas', r.id, 'mesa_conductor', `${r.codigo}: conductor ${ant || '—'} → ${n} (${msEstTxt(r)}) · Mesa de despacho${motivo ? ' · motivo: ' + motivo : ''}`, { lote: DB.uuid(), tipo: 'conductor', motivo: m ? m.codigo : 'asignacion', motivo_nombre: motivo || 'Primera asignación', area: 'conductor', nota: '', confirmo: quien, origen: msVia(r), destino: null, destino_txt: `${ant || 'sin conductor'} → ${n}`, paquetes: 0 })]);
    } catch (e) { $('ms-ok').disabled = false; return formError('ms-err', 'No se pudo cambiar: ' + (e.message || e)); }
    closeModal(); if (typeof CC !== 'undefined') CC.hist = null; await loadAll(); render(); toast(`${r.codigo}: conductor ${n}`, 'ok');
  };
}

/* ---------- ventana: guardar el orden (usa el guardado de Configuración de rutas) ---------- */
function msDlgOrden(r) {
  if (!exige('planificar') || !r || !MS.reord) return; if (msSalio(r) && !msOperar()) return toast('El viaje ya salió: requiere el permiso «Mesa de despacho».', 'error');
  const antes = (typeof rcVisitas === 'function' ? rcVisitas(r) : []).map(g => g.k); if (antes.join() === MS.reord.join()) { MS.reord = null; renderMesa(); return toast('El orden no cambió.'); }
  modal(`<h2>Guardar el orden · ${esc(r.codigo)}</h2><p class="mini" style="margin-top:0">${msSalio(r) ? `El viaje está ${msEstTxt(r)}: solo cambian las paradas pendientes y ${esc(r.conductor || 'el conductor')} verá el orden nuevo en su app. Las horas estimadas no se recalculan.` : 'Se recalculan horas, km y almuerzo con este orden, y así lo verá el conductor.'}</p>
    ${msHtmlMotivo()}<div class="form-err" id="ms-err" hidden></div>
    <div class="row" style="justify-content:flex-end;margin-top:12px"><button class="btn sec" data-accion="cerrar">Cancelar</button><button class="btn" id="ms-ok">Guardar orden</button></div>`);
  msMotivoEventos(); const dm = msMotivos().find(x => x.codigo === 'direccion_mal'); if (dm) $('ms-m-cod').value = dm.codigo;
  $('ms-ok').onclick = async () => {
    const M = msLeerMotivo('ms-err'); if (!M) return; $('ms-ok').disabled = true; const orden = MS.reord.slice(), est = msVia(r);
    try {
      // mismo guardado que «Configuración de rutas»: se le pasa el orden armado aquí
      RCF.fecha = r.fecha; RCF.zona = ''; RCF.rid = r.id; RCF.orden = null; renderRutasCfg();
      const pos = new Map(orden.map((k, i) => [k, i])); RCF.orden = RCF.orden.slice().sort((a, b) => (pos.get(a.k) ?? 999) - (pos.get(b.k) ?? 999)); renderRutasCfg();
      if (!rcSucio()) throw new Error('el orden no cambió');
      closeModal(); await rcGuardar(); if (RCF.orden) throw new Error('no se guardó (revisa el aviso)');
      await DB.insert('auditoria', [msAud('rutas', r.id, 'mesa_orden', `${r.codigo}: orden de paradas cambiado desde la Mesa de despacho (${msEstTxt(r)}) · motivo: ${M.txt}`, { lote: M.lote, tipo: 'orden', motivo: M.motivo, motivo_nombre: M.motivo_nombre, area: M.area, nota: M.nota, origen: est, destino: null, destino_txt: `${orden.length} paradas`, paquetes: 0 })]);
      MS.reord = null; renderMesa();
    } catch (e) { if ($('ms-ok')) { $('ms-ok').disabled = false; formError('ms-err', 'No se pudo guardar el orden: ' + (e.message || e)); } else toast('No se pudo guardar el orden: ' + (e.message || e), 'error'); }
  };
}

/* ---------- deshacer o corregir el cierre de una parada ---------- */
async function msReabrir(s, nuevo, M, receptor) {
  if (DB.getMode() === 'supabase') {
    // Si Zoho ya tenía esta entrega (se avisa al recibir el camión), primero se deshace allá. Si Zoho no deja, la corrección no sigue.
    if (nuevo !== 'atendida' && (S.paquetes || []).some(q => q.pedido_id === s.pedido_id && q.zoho_entregado_at)) {
      try { await DB.fn('zoho', { accion: 'desmarcar_entregado', pedido_ids: [s.pedido_id], motivo: M.txt }); } catch (e) { throw new Error('Zoho: ' + (e.message || e)); } }
    return DB.rpc('mesa_reabrir_parada', { parada: s.id, motivo: M.txt, nuevo, receptor: receptor || null, confirmado_por: M.confirmo || null });
  }
  // modo demo: lo mismo en el navegador
  const p = msPed(s.pedido_id), r = msRuta(s.ruta_id) || {};
  if (nuevo === 'pendiente') { if (!msSalio(r)) throw new Error(`El camión de ${r.codigo} ya volvió a bodega: corrígela como «no entregada»`);
    await DB.update('paradas', { id: s.id }, { estado: 'pendiente', resultado: null, receptor: null, firma: null, foto: null, fotos: null, firma_de: null, checkin_at: null, checkout_at: null }); if (p) await DB.update('pedidos', { id: p.id }, { estado: 'planificado' }); }
  else if (nuevo === 'no_entregada') { await DB.update('paradas', { id: s.id }, { estado: 'no_entregada', resultado: `No entregada · corrección: se había cerrado como entregada (${ACTOR}) · ${M.txt}`, receptor: null, firma_de: 'administracion' }); if (p) await DB.update('pedidos', { id: p.id }, { estado: 'no_entregado' }); }
  else { await DB.update('paradas', { id: s.id }, { estado: 'atendida', resultado: `Entrega total · corrección: se había cerrado como «No entregada» (${ACTOR}) · ${M.txt}`, receptor, firma_de: 'administracion' }); if (p) await DB.update('pedidos', { id: p.id }, { estado: 'entregado' }); }
  if (msSalio(r)) await DB.update('rutas', { id: r.id }, { version: (+r.version || 1) + 1 });
}
function msDlgReabrir(r, ids) {
  if (!r) return; if (!(msOperar() && puede('seguimiento.incidencias'))) return toast('Tu rol no puede deshacer el cierre de una parada: requiere los permisos «Mesa de despacho» y «Cerrar incidencias».', 'error');
  const St = msParadas(r).filter(s => ids.includes(s.pedido_id) && MS_FIN.includes(s.estado)); if (!St.length) return toast('Las paradas marcadas no están cerradas.', 'error');
  const salio = msSalio(r), entregadas = St.filter(s => ['atendida', 'parcial'].includes(s.estado)), noEnt = St.filter(s => !['atendida', 'parcial'].includes(s.estado));
  const ops = []; if (salio) ops.push(['pendiente', 'Dejar pendiente', `Vuelve a quedar pendiente en la app de ${r.conductor || 'el conductor'}: la cierra de nuevo, o la mueves a otro camión.`]);
  if (entregadas.length) ops.push(['no_entregada', 'Corregir a «No entregada»', 'No se entregó. El paquete queda como no entregado para reprogramarlo desde «Sin camión».']);
  if (noEnt.length) ops.push(['atendida', 'Corregir a «Entrega total»', 'Sí se entregó. Pide el nombre de quien recibió.']);
  const li = St.map(s => { const p = msPed(s.pedido_id), c = cli(s.cliente_id) || {}; return `<li><b>${esc(p ? msFac(p) : 'Paquete')}</b> ${esc(c.nombre || '')} ${stpill(s.estado)}<div class="mini">${esc(String(s.resultado || '').slice(0, 160))}${s.receptor ? ' · recibió ' + esc(s.receptor) : ''}</div></li>`; }).join('');
  modal(`<h2>${salio ? 'Deshacer' : 'Corregir'} el cierre · ${St.length} ${St.length === 1 ? 'paquete' : 'paquetes'} · ${esc(r.codigo)}</h2><div class="mini">${esc(r.conductor || 'sin conductor')} · ${rpill(r.estado)}</div><ul class="ms-dl-li">${li}</ul>
    <div class="ms-dl-t">Qué hacer con ${St.length === 1 ? 'este cierre' : 'estos cierres'}</div>
    ${ops.map(([v, t, d], i) => `<label class="ms-dest"><input type="radio" name="ms-rnuevo" value="${v}" ${i === 0 ? 'checked' : ''}><div><b>${t}</b><div class="mini">${esc(d)}</div></div></label>`).join('')}
    <label class="f" id="ms-rrec-box" style="margin-top:8px" hidden>Nombre de quien recibió *<input id="ms-rrec" maxlength="80"></label>
    ${msHtmlMotivo()}
    <div class="ms-fisico"><b>Se cambia lo que registró el chofer.</b><div class="mini">Queda el cierre anterior en la auditoría. Al dejarla pendiente se pierden su firma y sus fotos. Si Zoho ya tenía la entrega, primero se deshace allá; si Zoho no lo permite, la corrección no se aplica.</div>
      <label class="f">Con quién lo confirmaste *<input id="ms-c-quien" maxlength="80" placeholder="Nombre del chofer, del cliente o del encargado"></label></div>
    <div class="form-err" id="ms-err" hidden></div>
    <div class="row" style="justify-content:flex-end;margin-top:12px"><button class="btn sec" data-accion="cerrar">Cancelar</button><button class="btn" id="ms-ok">${salio ? 'Deshacer cierre' : 'Corregir cierre'}</button></div>`);
  msMotivoEventos(); const cm = msMotivos().find(x => x.codigo === 'conductor_app'); if (cm) $('ms-m-cod').value = cm.codigo;
  const nuevo = () => (document.querySelector('input[name="ms-rnuevo"]:checked') || {}).value; const pintar = () => { $('ms-rrec-box').hidden = nuevo() !== 'atendida'; };
  document.querySelectorAll('input[name="ms-rnuevo"]').forEach(x => x.onchange = pintar); pintar();
  $('ms-ok').onclick = async () => {
    const nv = nuevo(); if (!nv) return formError('ms-err', 'Elige qué hacer con el cierre.');
    const aplica = St.filter(s => nv === 'pendiente' || (nv === 'no_entregada' ? ['atendida', 'parcial'].includes(s.estado) : !['atendida', 'parcial'].includes(s.estado)));
    const rec = $('ms-rrec').value.trim(); if (nv === 'atendida' && rec.length < 2) return formError('ms-err', 'Escribe el nombre de quien recibió.', 'ms-rrec');
    const M = msLeerMotivo('ms-err'); if (!M) return; M.confirmo = $('ms-c-quien').value.trim(); if (M.confirmo.length < 3) return formError('ms-err', 'Escribe con quién confirmaste el error.', 'ms-c-quien');
    $('ms-ok').disabled = true; $('ms-ok').textContent = 'Aplicando…'; const aud = [], fallos = []; let hechos = 0; const via = msVia(r);
    for (const s of aplica) { const p = msPed(s.pedido_id) || {}, c = cli(s.cliente_id) || {};
      try { await msReabrir(s, nv, M, rec); hechos++;
        aud.push(msAud('paradas', s.id, 'mesa_reabrir', `${r.codigo} · ${c.nombre || ''} · ${msFac(p)}: estaba «${s.estado}» → ${nv === 'pendiente' ? 'pendiente' : nv === 'atendida' ? 'entrega total' : 'no entregada'} · motivo: ${M.txt} · confirmó: ${M.confirmo}`, { lote: M.lote, tipo: 'reabrir', motivo: M.motivo, motivo_nombre: M.motivo_nombre, area: M.area, nota: M.nota, confirmo: M.confirmo, origen: via, destino: null, destino_txt: nv === 'pendiente' ? 'Vuelve a pendiente' : nv === 'atendida' ? 'Corregida a entrega total' : 'Corregida a no entregada', factura: msFac(p), monto: +p.valor || 0 }));
      } catch (e) { fallos.push(`${msFac(p) || 'paquete'}: ${e.message || e}`); } }
    if (hechos) { await DB.insert('auditoria', aud); if (salio && r.conductor) await DB.notificar('telegram', r.conductor, 'conductor', `${r.codigo}: se corrigió un cierre`, `Administración ${nv === 'pendiente' ? 'dejó pendiente' : 'corrigió'} ${hechos} ${hechos === 1 ? 'paquete' : 'paquetes'} de tu viaje ${r.codigo}. Recarga la app.`, 'cierre corregido', r.id); }
    if (!hechos) { $('ms-ok').disabled = false; $('ms-ok').textContent = 'Reintentar'; return formError('ms-err', 'No se pudo: ' + (fallos[0] || 'ninguna parada marcada admite ese cambio')); }
    closeModal(); MS.sel.clear(); renderMesa(); await loadAll(); render(); toast(`${hechos} ${hechos === 1 ? 'cierre corregido' : 'cierres corregidos'} en ${r.codigo}${aplica.length < St.length ? ` · ${St.length - aplica.length} no aplicaban` : ''}${fallos.length ? ` · ${fallos.length} con error: ${fallos[0]}` : ''}`, fallos.length ? 'error' : 'ok');
  };
}
