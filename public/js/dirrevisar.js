/* DGP · Direcciones por revisar (15-dic-2026, Miguel).
   Revisión del botón «Navegar»: 10 de 39 paradas «aproximadas» estaban a más de 1,5 km del cliente (hasta 157 km) porque el
   buscador solo había ubicado el país, la provincia, el pueblo o una calle con el mismo nombre. Aquí se ven las direcciones de
   entrega de las órdenes abiertas cuya ubicación NO está confirmada y se confirman en un mapa:
   - dudosa: el buscador solo ubicó una zona (va a excepción al validar);
   - fuera de zona: el punto queda lejos de las entregas confirmadas de su ruta (control_zona);
   - GPS del conductor: la entrega dejó un GPS que no se fijó solo (lejos de la aproximada o dirección dudosa);
   - aproximada: referencia del buscador sin confirmar (la app del conductor navega por la dirección, no por el punto).
   «Confirmar» usa la RPC confirmar_ubicacion_direccion: cambia la dirección, todas sus órdenes abiertas (también en camiones
   liberados o en ruta) y las paradas pendientes, y avisa a la app del conductor. Ver: ver.plan · confirmar: planificar o catálogo. */
const DRV = { filtro: 'urgentes', dirs: {}, cargadoEn: 0, mapa: null, sel: null };
const DRV_CERRADOS = ['entregado', 'parcial', 'cancelado', 'entregado_zoho'];

async function drvCargar(forzar) {
  if (!forzar && Date.now() - DRV.cargadoEn < 60000) return;
  const ids = [...new Set(S.pedidos.filter(p => p.direccion_id && !p.encomienda_id).map(p => p.direccion_id))];
  const m = {};
  for (let i = 0; i < ids.length; i += 150) (await DB.all('cliente_direcciones', { id: ids.slice(i, i + 150) })).forEach(d => m[d.id] = d);
  DRV.dirs = m; DRV.cargadoEn = Date.now();
  if (typeof cargarPuntosZona === 'function' && !S.puntosZona) await cargarPuntosZona();
}
/* Una fila por dirección de entrega, con sus órdenes abiertas */
function drvFilas() {
  const g = {};
  for (const p of S.pedidos) {
    if (!p.direccion_id || p.encomienda_id || DRV_CERRADOS.includes(p.estado) || zona(zonaPed(p)).tipo === 'retiro') continue;
    (g[p.direccion_id] = g[p.direccion_id] || []).push(p);
  }
  const hoyF = hoy(), manF = (() => { const d = new Date(hoyF + 'T12:00:00'); d.setDate(d.getDate() + 1); return d.toISOString().slice(0, 10); })();
  const out = [];
  for (const [id, ps] of Object.entries(g)) {
    const d = DRV.dirs[id] || {}; const p0 = ps[0]; const estado = d.geo_estado || p0.entrega_geo_estado;
    const lat = d.lat != null ? +d.lat : p0.entrega_lat != null ? +p0.entrega_lat : null, lng = d.lng != null ? +d.lng : p0.entrega_lng != null ? +p0.entrega_lng : null;
    const fz = typeof dirFueraDeRuta === 'function' ? dirFueraDeRuta(Object.assign({}, p0, { entrega_lat: lat, entrega_lng: lng, entrega_geo_estado: estado })) : null;
    const gps = d.gps_lat != null ? { lat: +d.gps_lat, lng: +d.gps_lng, detalle: d.gps_detalle } : null;
    if (GEO.confirmada(estado) && lat != null && !gps) continue;
    const rutas = [...new Set(ps.map(p => p.ruta_id).filter(Boolean))].map(rid => S.rutas.find(r => r.id === rid) || (S.rutasRef || []).find(r => r.id === rid)).filter(Boolean);
    const urgente = rutas.some(r => [hoyF, manF].includes(String(r.fecha).slice(0, 10)) && !['cerrada', 'conciliada'].includes(r.estado));
    const tipo = lat == null ? 'sin' : estado === 'dudosa' || estado === 'no_encontrada' ? 'dudosa' : fz ? 'zona' : gps ? 'gps' : 'aprox';
    const peso = { sin: 0, dudosa: 1, zona: 2, gps: 3, aprox: 4 }[tipo] + (urgente ? 0 : 10);
    out.push({ id, d, ps, p0, c: cli(p0.cliente_id) || {}, estado, lat, lng, fz, gps, rutas, urgente, tipo, peso });
  }
  return out.sort((a, b) => a.peso - b.peso || (a.c.nombre || '').localeCompare(b.c.nombre || ''));
}
const DRV_TIPO = { sin: ['Sin ubicación', 'p-crit'], dudosa: ['Dudosa', 'p-crit'], zona: ['Fuera de zona', 'p-crit'], gps: ['GPS del conductor', 'p-vio'], aprox: ['Aproximada', 'p-warn'] };

async function renderDirRevisar(nuevo) {
  const box = $('drv-body'); if (!box) return;
  if (nuevo || !DRV.cargadoEn) { box.innerHTML = '<div class="note">Cargando direcciones…</div>'; try { await drvCargar(nuevo); } catch (e) { box.innerHTML = `<div class="form-err">No se pudieron cargar las direcciones: ${esc(e.message || e)}</div>`; return; } }
  const todas = drvFilas();
  const F = { urgentes: ['En camión hoy o mañana', f => f.urgente], criticas: ['Dudosas, sin ubicación o fuera de zona', f => ['sin', 'dudosa', 'zona'].includes(f.tipo)], gps: ['Con GPS del conductor', f => !!f.gps], todas: ['Todas', () => true] };
  const filas = todas.filter(F[DRV.filtro][1]);
  const cnt = k => todas.filter(F[k][1]).length;
  box.innerHTML = `<div class="tabs" id="drv-tabs" style="margin-bottom:10px">${Object.entries(F).map(([k, v]) => `<button data-f="${k}" class="${DRV.filtro === k ? 'on' : ''}">${v[0]} <span class="n">${cnt(k)}</span></button>`).join('')}</div>
    <div class="note" style="margin-bottom:8px">Ubicaciones sin confirmar de las órdenes abiertas. Mientras no se confirmen, la app del conductor navega con el texto de la dirección. Las «dudosas» y «fuera de zona» van a excepción al validar.</div>
    <div class="tw"><table><thead><tr><th>Estado</th><th>Cliente</th><th>Dirección de la orden</th><th>Lo que ubicó el buscador</th><th>Órdenes · viaje</th><th></th></tr></thead><tbody>
    ${filas.map(f => `<tr><td><span class="pill ${DRV_TIPO[f.tipo][1]}">${DRV_TIPO[f.tipo][0]}</span>${f.fz ? `<div class="mini">${f1(f.fz.km)} km de su ruta</div>` : ''}${f.gps && f.tipo !== 'gps' ? '<div class="mini">+ GPS del conductor</div>' : ''}</td>
      <td><b>${esc(f.c.nombre || '')}</b><div class="mini">${esc(zona(zonaPed(f.p0)).nombre.split(' ·')[0])}</div></td>
      <td class="note">${esc(String(f.d.direccion || f.p0.direccion_entrega || '').slice(0, 140))}</td>
      <td class="note">${f.lat != null ? esc(String(f.d.geo_detalle || '—').slice(0, 110)) : '<b>sin coordenadas</b>'}</td>
      <td class="note">${f.ps.length} ${f.ps.length === 1 ? 'orden' : 'órdenes'}${f.rutas.length ? '<br>' + f.rutas.map(r => `<span class="code" style="color:${r.color || 'inherit'}">${esc(r.codigo)}</span> ${esc(fmtFecha(String(r.fecha).slice(0, 10)))}`).join(', ') : ''}</td>
      <td>${puede('planificar') || puede('catalogo.editar') ? `<button class="btn xs" data-drv="${f.id}">Revisar</button>` : ''}</td></tr>`).join('') || '<tr><td colspan="6" class="note">Nada que revisar en esta vista.</td></tr>'}
    </tbody></table></div>`;
  box.querySelectorAll('[data-f]').forEach(b => b.onclick = () => { DRV.filtro = b.dataset.f; renderDirRevisar(); });
  box.querySelectorAll('[data-drv]').forEach(b => b.onclick = () => drvRevisar(b.dataset.drv));
  const n = cnt('criticas'); const badge = $('n-dirrev'); if (badge) { badge.textContent = n || ''; badge.hidden = !n; }
}

function drvRevisar(id) {
  if (!(puede('planificar') || puede('catalogo.editar'))) return exige('planificar');
  const f = drvFilas().find(x => x.id === id); if (!f) return toast('La dirección ya no está pendiente');
  const q = encodeURIComponent([GEO.limpiarNombre(f.c.nombre), GEO.limpiarDireccion(f.d.direccion || f.p0.direccion_entrega)].filter(Boolean).join(', ') + ', Panamá');
  const ini = f.gps && f.tipo !== 'aprox' ? f.gps : f.lat != null ? { lat: f.lat, lng: f.lng } : f.gps || { lat: 8.98, lng: -79.52 };
  modal(`<h2 style="margin-bottom:4px">Confirmar ubicación · ${esc(f.c.nombre || '')}</h2>
    <div class="mini">${f.ps.length} ${f.ps.length === 1 ? 'orden abierta' : 'órdenes abiertas'} · ${esc(zona(zonaPed(f.p0)).nombre.split(' ·')[0])}${f.rutas.length ? ' · ' + f.rutas.map(r => esc(r.codigo) + ' ' + esc(r.estado)).join(', ') : ''}</div>
    <div class="card flat" style="margin-top:10px;padding:10px"><b>Dirección de la orden</b><div class="mini">${esc(String(f.d.direccion || f.p0.direccion_entrega || '—').slice(0, 300))}</div>
      <div class="mini" style="margin-top:6px">Buscador: ${f.lat != null ? `${esc(String(f.d.geo_detalle || '').slice(0, 160))} · <b>${esc(f.estado || '')}</b>` : '<b>sin coordenadas</b>'}${f.fz ? ` · <b class="ind-no">a ${f1(f.fz.km)} km de las entregas confirmadas de su ruta</b>` : ''}</div>
      ${f.gps ? `<div class="mini" style="margin-top:6px">🔵 ${esc(f.gps.detalle || 'GPS del conductor')}</div>` : ''}
      <div class="mini" style="margin-top:6px"><a href="https://www.google.com/maps/search/?api=1&query=${q}" target="_blank" rel="noopener">Buscar el negocio en Google Maps ↗</a> · clic derecho en la puerta → copiar coordenadas → pegarlas abajo, o arrastrar el pin.</div></div>
    <div id="drv-mapa" style="height:300px;margin-top:10px;border-radius:8px"></div>
    <div class="mini" style="margin-top:4px">🟠 punto actual del buscador${f.gps ? ' · 🔵 GPS del conductor' : ''} · 📍 el pin que se confirma (arrástralo)</div>
    <label class="f" style="margin-top:8px">Ubicación a confirmar *<input id="drv-ubic" style="width:100%" value="${ini.lat.toFixed(6)}, ${ini.lng.toFixed(6)}" placeholder="8.9824, -79.5199  ó  enlace de Google Maps  ó  ubicación de WhatsApp"></label><div class="mini" id="drv-ok"></div>
    <label class="f" style="margin-top:8px">Nota (queda en la auditoría)<input id="drv-nota" maxlength="160" placeholder="Ej.: confirmada con el cliente por WhatsApp"></label>
    <div class="form-err" id="drv-err" hidden></div>
    <div class="row" style="justify-content:flex-end;margin-top:12px;gap:8px;flex-wrap:wrap">${f.gps ? '<button class="btn sec" id="drv-gps">Usar el GPS del conductor</button>' : ''}<button class="btn sec" data-accion="cerrar">Cancelar</button><button class="btn" id="drv-go">Confirmar ubicación</button></div>`);
  const pin = (color, txt) => L.divIcon({ className: '', html: `<div style="background:${color};color:#fff;border:2px solid #fff;border-radius:50%;width:22px;height:22px;display:grid;place-items:center;font-size:11px;box-shadow:0 1px 4px #0006">${txt}</div>`, iconSize: [22, 22], iconAnchor: [11, 11] });
  setTimeout(() => {
    const el = $('drv-mapa'); if (!el || typeof L === 'undefined') return;
    const map = L.map(el, { scrollWheelZoom: true }); L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', { attribution: '&copy; OpenStreetMap', maxZoom: 19 }).addTo(map);
    const pts = [];
    if (f.lat != null) { L.marker([f.lat, f.lng], { icon: pin('#EA580C', '') }).addTo(map).bindTooltip('Buscador'); pts.push([f.lat, f.lng]); }
    if (f.gps) { L.marker([f.gps.lat, f.gps.lng], { icon: pin('#2563EB', '') }).addTo(map).bindTooltip('GPS del conductor'); pts.push([f.gps.lat, f.gps.lng]); }
    const m = L.marker([ini.lat, ini.lng], { draggable: true, icon: pin('#0F766E', '✓'), zIndexOffset: 1000 }).addTo(map);
    m.on('dragend', () => { const g = m.getLatLng(); $('drv-ubic').value = `${g.lat.toFixed(6)}, ${g.lng.toFixed(6)}`; $('drv-ubic').oninput(); });
    DRV.pin = m; DRV.mapa = map;
    // dudosa / fuera de zona: el punto del buscador no es el lugar; se abre más lejos para ver dónde cayó
    const zoom = ['dudosa', 'zona', 'sin'].includes(f.tipo) && !f.gps ? 12 : 16;
    if (pts.length > 1) map.fitBounds(pts, { padding: [30, 30], maxZoom: 17 }); else map.setView([ini.lat, ini.lng], f.lat != null || f.gps ? zoom : 11);
    setTimeout(() => map.invalidateSize(), 250);
  }, 60);
  $('drv-ubic').oninput = () => {
    const g = excParseUbic($('drv-ubic').value);
    $('drv-ok').innerHTML = !g ? '<span class="ind-no">No reconozco la ubicación</span>' : g.fuera ? '<span class="ind-no">Queda fuera de Panamá</span>' : `<span class="ind-ok">✓ ${g.lat.toFixed(5)}, ${g.lng.toFixed(5)}${f.lat != null ? ` · a ${GEO.km({ lat: f.lat, lng: f.lng }, g).toFixed(2)} km del punto del buscador` : ''}</span>`;
    if (g && !g.fuera && DRV.pin) { DRV.pin.setLatLng([g.lat, g.lng]); }
  };
  $('drv-ubic').oninput();
  if ($('drv-gps')) $('drv-gps').onclick = () => { $('drv-ubic').value = `${f.gps.lat.toFixed(6)}, ${f.gps.lng.toFixed(6)}`; $('drv-ubic').oninput(); if (DRV.mapa) DRV.mapa.setView([f.gps.lat, f.gps.lng], 17); };
  $('drv-go').onclick = async () => {
    const g = excParseUbic($('drv-ubic').value); if (!g) return formError('drv-err', 'Pega latitud y longitud, un enlace de Google Maps o arrastra el pin.', 'drv-ubic'); if (g.fuera) return formError('drv-err', 'La ubicación queda fuera de Panamá.', 'drv-ubic');
    $('drv-go').disabled = true;
    try {
      const r = await DB.rpc('confirmar_ubicacion_direccion', { dir: f.id, lat: g.lat, lng: g.lng, nota: $('drv-nota').value.trim() || null });
      await loadAll();
      for (const rr of f.rutas.map(x => S.rutas.find(y => y.id === x.id)).filter(x => x && editable(x))) await rehacerRuta(rr, `ubicación confirmada de ${f.c.nombre || 'cliente'}`);
      closeModal(); DRV.cargadoEn = 0;
      toast(`Ubicación confirmada · ${r.pedidos} ${r.pedidos === 1 ? 'orden' : 'órdenes'}${r.paradas ? ` · ${r.paradas} parada(s) en camión` : ''}${r.viajes ? ` · ${r.viajes} conductor(es) avisado(s)` : ''}`);
      renderDirRevisar(true);
    } catch (e) { $('drv-go').disabled = false; formError('drv-err', 'No se pudo confirmar: ' + (e.message || e)); }
  };
}
