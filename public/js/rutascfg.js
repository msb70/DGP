/* DGP · Configuración de rutas (10-dic-2026, Miguel).
   Se elige el día de planificación, la ruta y el camión (viaje) y aparecen todas sus paradas en el orden en que las ve el
   conductor, con el camión, su capacidad en dólares y el monto cargado. Las paradas se arrastran (o se suben y bajan con las
   flechas) para cambiar el orden; al guardar:
   - viaje que aún no sale (simulado, publicado, en cargue): se rehace con ese orden (horas, km, almuerzo, versión y
     documentos) y queda con orden_manual, para que anexar/mover/encajar no lo deshaga; si es simulado, también queda fijado.
   - viaje liberado o en ruta: solo se reordenan las paradas pendientes (las ya atendidas y el almuerzo no se mueven) y se
     sube la versión para que la app del conductor recargue el orden. */
const RCF = { fecha: '', zona: '', rid: '', orden: null, base: '', mapa: null, capa: null, arrastra: null };
const RC_FIN = ['atendida', 'parcial', 'no_entregada', 'reprogramada'];
const rcViajes = () => S.rutas.filter(r => r.fecha === RCF.fecha && !['cerrada', 'conciliada'].includes(r.estado));
const rcRuta = () => S.rutas.find(r => r.id === RCF.rid) || null;
const rcParadas = r => S.paradas.filter(x => x.ruta_id === r.id).sort((a, b) => a.secuencia - b.secuencia);
const rcPed = id => S.pedidos.find(p => p.id === id) || {};
const rcVehNombre = v => !v ? 'Sin camión' : [v.nombre, v.placa].filter(Boolean).filter((x, i, a) => a.indexOf(x) === i).join(' · ');
/* Visitas: paradas consecutivas del mismo cliente en la misma dirección (como en la app del conductor) se mueven juntas */
function rcVisitas(r) {
  const out = [];
  for (const s of rcParadas(r).filter(x => x.tipo !== 'almuerzo')) {
    const p = s.pedido_id ? rcPed(s.pedido_id) : {};
    const k = s.tipo === 'entrega' && s.cliente_id ? s.cliente_id + '|' + (p.direccion_id || (s.lat != null ? (+s.lat).toFixed(4) + ',' + (+s.lng).toFixed(4) : '')) : 's:' + s.id;
    const g = out[out.length - 1];
    if (g && g.base === k && s.tipo === 'entrega') g.paradas.push(s); else out.push({ base: k, k: k + '#' + out.length, paradas: [s] });
  }
  for (const g of out) g.fin = g.paradas.every(x => RC_FIN.includes(x.estado));
  return out;
}
const rcClave = s => s.tipo === 'servicio' ? 's:' + s.id : 'p:' + s.pedido_id;
const rcNumApp = g => { const a = g.paradas[0].secuencia, b = g.paradas[g.paradas.length - 1].secuencia; return a === b ? String(a) : `${a}–${b}`; };

function renderRutasCfg(nuevo) {
  const box = $('rcf-body'); if (!box) return;
  if (!RCF.fecha) RCF.fecha = hoy();
  const vs = rcViajes();
  const zonas = [...new Set(vs.map(r => r.zona_codigo || ''))].sort((a, b) => zona(a).nombre.localeCompare(zona(b).nombre, 'es', { numeric: true }));
  if (RCF.zona && !zonas.includes(RCF.zona)) RCF.zona = '';
  const vz = vs.filter(r => !RCF.zona || (r.zona_codigo || '') === RCF.zona).sort((a, b) => a.codigo.localeCompare(b.codigo, 'es', { numeric: true }));
  if (!vz.some(r => r.id === RCF.rid)) { RCF.rid = vz[0] ? vz[0].id : ''; RCF.orden = null; }
  const r = rcRuta();
  // sin cambios pendientes, el orden se toma siempre de la base (p. ej. tras la sincronización)
  const firma = r ? rcParadas(r).map(x => x.id + x.secuencia + x.estado).join() : '';
  if (!RCF.orden || (!rcSucio() && firma !== RCF.base)) { RCF.orden = r ? rcVisitas(r) : []; RCF.base = firma; }
  $('rcf-filtros').innerHTML = `<label class="mini">Día <input type="date" id="rcf-fecha" value="${esc(RCF.fecha)}"></label>
    <label class="mini">Ruta <select id="rcf-zona"><option value="">Todas (${vs.length} ${vs.length === 1 ? 'viaje' : 'viajes'})</option>${zonas.map(z => `<option value="${esc(z)}" ${z === RCF.zona ? 'selected' : ''}>${esc(zona(z).nombre)}</option>`).join('')}</select></label>
    <label class="mini">Camión <select id="rcf-viaje">${vz.length ? vz.map(x => `<option value="${x.id}" ${x.id === RCF.rid ? 'selected' : ''}>${esc(x.codigo)} · ${esc(rcVehNombre(veh(x.vehiculo_id)))}${x.conductor ? ' · ' + esc(x.conductor) : ''}</option>`).join('') : '<option value="">Sin viajes ese día</option>'}</select></label>`;
  $('rcf-fecha').onchange = e => { if (rcSucio() && !confirm('Hay cambios de orden sin guardar. ¿Descartarlos?')) { e.target.value = RCF.fecha; return; } RCF.fecha = e.target.value || hoy(); RCF.orden = null; renderRutasCfg(); };
  $('rcf-zona').onchange = e => { if (rcSucio() && !confirm('Hay cambios de orden sin guardar. ¿Descartarlos?')) { e.target.value = RCF.zona; return; } RCF.zona = e.target.value; RCF.rid = ''; RCF.orden = null; renderRutasCfg(); };
  $('rcf-viaje').onchange = e => { if (rcSucio() && !confirm('Hay cambios de orden sin guardar. ¿Descartarlos?')) { e.target.value = RCF.rid; return; } RCF.rid = e.target.value; RCF.orden = null; renderRutasCfg(); };
  if (!r) { box.innerHTML = `<div class="empty">No hay viajes del ${esc(fechaLarga(RCF.fecha))}${RCF.zona ? ' en ' + esc(zona(RCF.zona).nombre) : ''}. Genera o publica la propuesta en Planificación.</div>`; rcQuitarMapa(); return; }
  const v = veh(r.vehiculo_id); const peds = S.pedidos.filter(p => p.ruta_id === r.id);
  const monto = peds.reduce((s, p) => s + (+p.valor || 0), 0), min = minimoDe(v), max = maximoDe(v);
  const pct = max ? Math.min(100, monto / max * 100) : 0, col = max && monto > max ? 'var(--crit,#DC2626)' : monto < min ? 'var(--warn,#D97706)' : 'var(--ok,#16A34A)';
  const enCurso = ['liberada', 'en_ruta'].includes(r.estado), puedeEditar = puede('planificar') && (editable(r) || enCurso);
  const sucio = rcSucio(); const z = zona(r.zona_codigo);
  box.innerHTML = `<div class="rc-cab">
      <div><div class="mini">Camión</div><b style="font-size:16px">${esc(rcVehNombre(v))}</b><div class="mini">${esc(v ? (v.tipo === 'camion' ? 'Camión' : v.tipo === 'panel' ? 'Panel' : v.tipo || '') : '')}${r.conductor ? ' · ' + esc(r.conductor) : ' · sin conductor'}${r.ayudante ? ' + ' + esc(r.ayudante) : ''}</div></div>
      <div><div class="mini">Viaje</div><b>${esc(r.codigo)}</b> ${rpill(r.estado)}${r.orden_manual ? ' <span class="pill p-vio" title="El orden lo puso un usuario">Orden manual</span>' : ''}<div class="mini"><span style="display:inline-block;width:9px;height:9px;border-radius:50%;background:${esc(z.color || '#64748B')}"></span> ${esc(z.nombre)}</div></div>
      <div><div class="mini">Capacidad (monto)</div><b>B/. ${fmt(min)} – ${fmt(max)}</b><div class="mini">mínimo – máximo con ITBMS</div></div>
      <div style="min-width:200px"><div class="mini">Cargado</div><b style="font-size:16px">B/. ${fmt(monto)}</b> <span class="mini">${max ? Math.round(monto / max * 100) + ' %' : ''}</span>
        <div class="rc-barra"><i style="width:${pct}%;background:${col}"></i></div><div class="mini">${peds.length} ${peds.length === 1 ? 'paquete' : 'paquetes'} · ${new Set(peds.map(p => p.cliente_id)).size} clientes · ${RCF.orden.length} paradas${r.km_plan ? ' · ' + r.km_plan + ' km' : ''}${r.hora_salida ? ' · sale ' + esc(r.hora_salida) : ''}${r.hora_fin_prevista ? ' · regresa ' + esc(r.hora_fin_prevista) : ''}</div></div>
    </div>
    <div class="rc-acc">${puedeEditar ? `<button class="btn" id="rcf-guardar" ${sucio ? '' : 'disabled'}>Guardar orden${sucio ? '' : ''}</button><button class="btn sec" id="rcf-deshacer" ${sucio ? '' : 'disabled'}>Deshacer cambios</button>${r.orden_manual && editable(r) ? '<button class="btn sec" id="rcf-auto" title="El sistema vuelve a calcular el orden óptimo">Volver al orden automático</button>' : ''}` : `<span class="mini">${puede('planificar') ? 'Este viaje ya no se puede reordenar.' : 'Tu rol puede ver el orden pero no cambiarlo.'}</span>`}
      <span class="mini" id="rcf-nota">${sucio ? '<b style="color:#B45309">Orden cambiado sin guardar.</b> ' : ''}${enCurso ? 'Viaje en curso: solo se mueven las paradas pendientes; las horas estimadas no se recalculan.' : 'Arrastra las paradas (o usa ▲▼). Al guardar se recalculan horas, km y almuerzo y el conductor lo ve en ese orden.'}</span></div>
    <div class="rc-grid"><ol class="rc-lista" id="rcf-lista">${RCF.orden.map((g, i) => rcItem(g, i, puedeEditar)).join('')}</ol><div class="rc-mapa" id="rcf-mapa"></div></div>`;
  if (puedeEditar) rcEventos();
  rcMapa(r);
}
function rcItem(g, i, editar) {
  const s0 = g.paradas[0]; const movible = editar && !g.fin;
  let titulo, linea, dir, monto = 0;
  if (s0.tipo === 'entrega') {
    const ps = g.paradas.map(s => rcPed(s.pedido_id)); const c = cli(s0.cliente_id) || {};
    monto = ps.reduce((a, p) => a + (+p.valor || 0), 0); const facs = new Set(ps.map(facDe)).size; const cajas = ps.reduce((a, p) => a + (+p.cajas || 0), 0);
    titulo = c.nombre || 'Cliente'; linea = `${ps.length} ${ps.length === 1 ? 'paquete' : 'paquetes'} · ${facs} ${facs === 1 ? 'factura' : 'facturas'} · ${cajas} cajas`;
    dir = (ps[0] && ps[0].direccion_entrega) || (dst(ps[0] || {}).direccion) || c.direccion || '';
  } else { titulo = s0.tipo === 'servicio' ? `Servicio${s0.subtipo ? ' · ' + s0.subtipo : ''}${s0.cliente_id ? ' · ' + ((cli(s0.cliente_id) || {}).nombre || '') : ''}` : s0.tipo; linea = esc(s0.referencia || s0.notas || ''); dir = s0.lugar || (s0.detalle || {}).direccion || ''; }
  const est = g.paradas.some(x => x.estado !== 'pendiente') ? ' ' + stpill(g.fin ? g.paradas[0].estado : g.paradas.find(x => x.estado !== 'pendiente').estado) : '';
  return `<li class="rc-it${movible ? '' : ' fijo'}" data-i="${i}" ${movible ? 'draggable="true"' : ''}>
    <span class="rc-asa" title="${movible ? 'Arrastra para cambiar el orden' : 'Parada ya atendida: no se mueve'}">${movible ? '⠿' : '✓'}</span>
    <span class="rc-n">${i + 1}</span>
    <div class="rc-tx"><b>${esc(titulo)}</b>${est}<div class="mini">${linea}${monto ? ' · <b>B/. ' + fmt(monto) + '</b>' : ''}</div><div class="mini rc-dir">${esc(String(dir).slice(0, 140)) || '<i>sin dirección</i>'}</div></div>
    <div class="rc-der"><div class="mini" title="Número y hora con que lo ve el conductor (orden guardado)">App: <b>${rcNumApp(g)}</b>${s0.eta ? ' · ' + esc(s0.eta) : ''}</div>${movible ? `<div class="rc-fl"><button type="button" data-up="${i}" title="Subir" ${i === 0 ? 'disabled' : ''}>▲</button><button type="button" data-dn="${i}" title="Bajar" ${i === RCF.orden.length - 1 ? 'disabled' : ''}>▼</button></div>` : ''}</div></li>`;
}
function rcSucio() { const r = rcRuta(); if (!r || !RCF.orden) return false; return RCF.orden.map(g => g.paradas.map(rcClave).join()).join('|') !== rcVisitas(r).map(g => g.paradas.map(rcClave).join()).join('|'); }
function rcMover(de, a) {
  if (de === a || a < 0 || a >= RCF.orden.length || RCF.orden[de].fin) return;
  // las paradas ya atendidas se quedan en su lugar; solo se reordenan las pendientes entre sí
  const lista = RCF.orden.slice(); const [g] = lista.splice(de, 1); lista.splice(a, 0, g);
  const pend = lista.filter(x => !x.fin); let k = 0; RCF.orden = RCF.orden.map(x => x.fin ? x : pend[k++]); renderRutasCfg();
}
function rcEventos() {
  const lista = $('rcf-lista');
  document.querySelectorAll('[data-up]').forEach(b => b.onclick = () => rcMover(+b.dataset.up, +b.dataset.up - 1));
  document.querySelectorAll('[data-dn]').forEach(b => b.onclick = () => rcMover(+b.dataset.dn, +b.dataset.dn + 1));
  lista.querySelectorAll('.rc-it[draggable]').forEach(li => {
    li.addEventListener('dragstart', e => { RCF.arrastra = +li.dataset.i; li.classList.add('arr'); e.dataTransfer.effectAllowed = 'move'; try { e.dataTransfer.setData('text/plain', li.dataset.i); } catch (x) { } });
    li.addEventListener('dragend', () => { li.classList.remove('arr'); lista.querySelectorAll('.sobre').forEach(x => x.classList.remove('sobre', 'abajo')); });
  });
  lista.querySelectorAll('.rc-it').forEach(li => {
    li.addEventListener('dragover', e => { if (RCF.arrastra == null) return; e.preventDefault(); const r = li.getBoundingClientRect(); lista.querySelectorAll('.sobre').forEach(x => x !== li && x.classList.remove('sobre', 'abajo')); li.classList.add('sobre'); li.classList.toggle('abajo', e.clientY > r.top + r.height / 2); });
    li.addEventListener('drop', e => { e.preventDefault(); if (RCF.arrastra == null) return; const de = RCF.arrastra; RCF.arrastra = null; const r = li.getBoundingClientRect(); let a = +li.dataset.i + (e.clientY > r.top + r.height / 2 ? 1 : 0); if (a > de) a--; rcMover(de, a); });
  });
  $('rcf-guardar').onclick = rcGuardar;
  $('rcf-deshacer').onclick = () => { RCF.orden = null; renderRutasCfg(); };
  const au = $('rcf-auto'); if (au) au.onclick = rcAutomatico;
}
async function rcGuardar() {
  if (!exige('planificar')) return; const r = rcRuta(); if (!r || !rcSucio()) return;
  const claves = RCF.orden.flatMap(g => g.paradas.map(rcClave)); const b = $('rcf-guardar'); b.disabled = true; b.textContent = 'Guardando…';
  try {
    if (editable(r)) {
      Object.defineProperty(r, '_ordenManual', { value: claves, enumerable: false, writable: true, configurable: true });
      r.orden_manual = true; if (r.estado === 'simulada') r.fijado = true;
      await rehacerRuta(r, 'orden manual'); delete r._ordenManual;
    } else if (['liberada', 'en_ruta'].includes(r.estado)) {
      // posiciones de las paradas pendientes (sin el almuerzo) se rellenan con el orden nuevo; lo demás queda donde estaba
      const todas = rcParadas(r), mov = todas.filter(x => x.tipo !== 'almuerzo' && !RC_FIN.includes(x.estado) && x.estado === 'pendiente');
      const sec = mov.map(x => x.secuencia).sort((a, c) => a - c); const nuevo = RCF.orden.flatMap(g => g.paradas).filter(x => mov.includes(x));
      for (const [i, x] of nuevo.entries()) if (x.secuencia !== sec[i]) { await DB.update('paradas', { id: x.id }, { secuencia: sec[i] }); x.secuencia = sec[i]; }
      r.version = (+r.version || 1) + 1; r.cambios = (+r.cambios || 0) + 1; r.orden_manual = true;
      await DB.update('rutas', { id: r.id }, { version: r.version, cambios: r.cambios, orden_manual: true });
    } else { toast('Este viaje ya no se puede reordenar'); return; }
    await DB.audit('rutas', 'orden_manual', `${r.codigo}: orden de paradas cambiado a mano (${RCF.orden.length} paradas)`, ACTOR, false, r.id);
    RCF.orden = null; await loadAll(); render(); toast(`${r.codigo}: orden guardado · así lo verá el conductor`);
  } catch (e) { toast('No se pudo guardar el orden: ' + (e.message || e)); b.disabled = false; b.textContent = 'Guardar orden'; }
}
async function rcAutomatico() {
  if (!exige('planificar')) return; const r = rcRuta(); if (!r || !editable(r)) return;
  if (!confirm(`${r.codigo}: el sistema volverá a calcular el orden óptimo y se pierde el orden puesto a mano. ¿Seguir?`)) return;
  try { r.orden_manual = false; await rehacerRuta(r, 'orden automático'); await DB.audit('rutas', 'orden_automatico', `${r.codigo}: vuelve al orden automático`, ACTOR, false, r.id); RCF.orden = null; await loadAll(); render(); toast(`${r.codigo}: orden automático recalculado`); }
  catch (e) { toast('No se pudo recalcular: ' + (e.message || e)); }
}
function rcQuitarMapa() { if (RCF.mapa) { RCF.mapa.remove(); RCF.mapa = null; RCF.capa = null; } }
function rcMapa(r) {
  const el = $('rcf-mapa'); if (!el || typeof L === 'undefined') return;
  if (RCF.mapa && RCF.mapa.getContainer() !== el) rcQuitarMapa();
  if (!RCF.mapa) { RCF.mapa = L.map(el, { zoomControl: true, scrollWheelZoom: false }); L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', { attribution: '&copy; OpenStreetMap', maxZoom: 19 }).addTo(RCF.mapa); }
  if (RCF.capa) RCF.capa.remove(); RCF.capa = L.layerGroup().addTo(RCF.mapa);
  const B = S.bodega; const pts = []; if (B && B.lat != null) { pts.push([+B.lat, +B.lng]); L.marker([+B.lat, +B.lng], { icon: L.divIcon({ className: '', html: '<div class="mk" style="background:#0F172A"><span>B</span></div>', iconSize: [26, 26], iconAnchor: [13, 26] }) }).addTo(RCF.capa).bindTooltip(B.nombre || 'Bodega'); }
  const col = zona(r.zona_codigo).color || '#2563EB';
  RCF.orden.forEach((g, i) => { const s = g.paradas[0]; if (s.lat == null) return; const ll = [+s.lat, +s.lng]; pts.push(ll);
    const nom = s.tipo === 'entrega' ? (cli(s.cliente_id) || {}).nombre || '' : s.tipo;
    L.marker(ll, { icon: L.divIcon({ className: '', html: `<div class="mk" style="background:${g.fin ? '#94A3B8' : esc(col)}"><span>${i + 1}</span></div>`, iconSize: [26, 26], iconAnchor: [13, 26] }) }).addTo(RCF.capa).bindTooltip(`${i + 1}. ${esc(nom)}`); });
  if (B && B.lat != null && pts.length > 1) pts.push([+B.lat, +B.lng]);
  if (pts.length > 1) L.polyline(pts, { color: col, weight: 3, opacity: .7, dashArray: '6 6' }).addTo(RCF.capa);
  setTimeout(() => { if (!RCF.mapa) return; RCF.mapa.invalidateSize(); if (pts.length) RCF.mapa.fitBounds(pts, { padding: [24, 24], maxZoom: 14 }); }, 30);
}
