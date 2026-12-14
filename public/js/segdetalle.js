/* Seguimiento en vivo · detalle del viaje seleccionado (panel derecho)
   v1.0 · 14-dic-2026 (Miguel): al elegir un viaje se ve a la derecha todo lo que llevó, lo que entregó y las fotos
   (pestaña «Carga y entregas») y, en otra pestaña, los eventos de la ruta en una línea de tiempo fácil de leer.
   Datos: RPC reporte_envio_detalle (paradas con artículos, firma y fotos) + tabla eventos del viaje.
   Se guarda en caché por viaje y solo se vuelve a leer si cambia el estado de alguna parada o pasa 1 minuto. */
const SGD = { tab: 'carga', cache: {} };
const SGD_EV = {
  salida: ['🚚', 'Salida de bodega'], llegada: ['🏁', 'Regreso a bodega'], checkin: ['📍', 'Llegó al cliente'], checkin_deshecho: ['↩️', 'Llegada deshecha'],
  entrega: ['✅', 'Entrega total'], entrega_parcial: ['⚠️', 'Entrega parcial'], no_entrega: ['❌', 'No entregada'],
  aviso_en_camino: ['💬', 'Aviso al cliente: va en camino'], demora: ['⏱️', 'Demora'], incidente: ['🚨', 'Incidente'], almuerzo: ['🍽️', 'Almuerzo'],
  combustible: ['⛽', 'Abastecimiento de combustible'], llamado_verificador: ['📣', 'Llamado al verificador'], area_cargue: ['📦', 'Mercancía en el área de cargue'],
  cobro_recibido: ['💵', 'Cobro recibido'], cobro_no_recibido: ['💸', 'Cobro no recibido'], recogida: ['📦', 'Recogida realizada'],
  recogida_no_realizado: ['🚫', 'Recogida no realizada'], servicio: ['🔧', 'Servicio realizado'], servicio_no_realizado: ['🚫', 'Servicio no realizado']
};
const SGD_CLAVE = ['salida', 'llegada', 'entrega', 'entrega_parcial', 'no_entrega', 'demora', 'incidente', 'cobro_recibido', 'cobro_no_recibido'];
const sgdImg = u => typeof u === 'string' && /^(data:image\/|https:\/\/)/.test(u) ? u : '';
const sgdHora = t => t ? new Date(t).toLocaleTimeString('es-PA', { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }) : '—';
const sgdN = n => (+n || 0).toLocaleString('es-PA', { maximumFractionDigits: 2 });

async function sgdCargar(rid, forzar) {
  const st = S.paradas.filter(p => p.ruta_id === rid);
  const huella = st.map(p => p.id + ':' + p.estado).sort().join('|');
  const c = SGD.cache[rid];
  if (c && (c.cargando || (!forzar && c.huella === huella && Date.now() - c.t < 60000))) return false;
  const n = { huella, t: Date.now(), cargando: true, det: c ? c.det : null, ev: c ? c.ev : null };
  SGD.cache[rid] = n;
  try {
    const ids = st.map(p => p.id);
    if (DB.getMode() === 'supabase') {
      const [det, ev] = await Promise.all([ids.length ? DB.rpc('reporte_envio_detalle', { ids }) : Promise.resolve([]), DB.all('eventos', { ruta_id: rid }, 'created_at')]);
      n.det = det || []; n.ev = ev || [];
    } else {
      n.det = st.map(s => { const p = S.pedidos.find(x => x.id === s.pedido_id) || {};
        return { parada: s.id, secuencia: s.secuencia, estado: s.estado, resultado: s.resultado, receptor: s.receptor, hora: s.checkout_at, firma: s.firma, firma_de: s.firma_de,
          fotos: Array.isArray(s.fotos) ? s.fotos : s.foto ? [s.foto] : [], pedido: p.numero_so, factura: p.numero_factura, monto: p.valor,
          lineas: S.lineas.filter(l => l.pedido_id === p.id).map(l => ({ sku: l.sku, articulo: (S.articulos.find(a => a.sku === l.sku) || {}).nombre, cantidad: l.cantidad_cajas, entregado: s.estado === 'no_entregada' ? 0 : (l.entregado ?? l.cantidad_cajas) })) }; });
      n.ev = S.eventos.filter(e => e.ruta_id === rid);
    }
    n.error = null;
  } catch (e) { n.error = e.message || String(e); }
  n.cargando = false; n.t = Date.now();
  return true;
}

/* Pinta el panel en el contenedor dado. Si los datos no están o cambiaron, los lee y vuelve a pintar (sin bucles: sgdCargar
   devuelve false si ya está al día o cargando). */
function segDetalle(box, rid) {
  const r = S.rutas.find(x => x.id === rid); if (!r) { box.innerHTML = '<div class="note">El viaje ya no está en la lista.</div>'; return; }
  const c = SGD.cache[rid];
  sgdCargar(rid).then(cambio => { if (cambio && SEG.sel === rid && document.body.contains(box)) segDetalle(box, rid); });
  const v = veh(r.vehiculo_id) || {};
  const st = S.paradas.filter(p => p.ruta_id === rid).sort((a, b) => a.secuencia - b.secuencia);
  const cuenta = e => st.filter(p => p.estado === e).length;
  const det = (c && c.det) || [], ev = ((c && c.ev) || []).slice().sort((a, b) => (a.created_at > b.created_at ? 1 : -1));
  const dp = new Map(det.map(d => [d.parada, d]));
  const salida = ev.find(e => e.tipo === 'salida'), llegada = [...ev].reverse().find(e => e.tipo === 'llegada');
  const km = salida && llegada && (llegada.detalle || {}).odometro && (salida.detalle || {}).odometro ? (llegada.detalle.odometro - salida.detalle.odometro) : null;
  const montoTot = det.reduce((s, d) => s + (+d.monto || 0), 0), montoEnt = det.filter(d => d.estado === 'atendida').reduce((s, d) => s + (+d.monto || 0), 0);
  const tile = (l, val, s, col) => `<div class="tile" style="padding:8px 10px"><div class="l">${l}</div><div class="v" style="font-size:20px${col ? ';color:' + col : ''}">${val}</div>${s ? `<div class="s">${s}</div>` : ''}</div>`;
  let h = `<div class="row" style="justify-content:space-between;align-items:flex-start;gap:8px">
      <div><h2 style="margin:0">${esc(r.codigo)} · ${esc(v.placa || '')}</h2>
        <div class="mini">${esc(typeof fmtFecha === 'function' ? fmtFecha(r.fecha) : r.fecha)} · ${esc(r.conductor || 'sin conductor')}${r.ayudante ? ' + ' + esc(r.ayudante) : ''} · ${rpill(r.estado)}</div>
        <div class="mini">Salida ${salida ? sgdHora(salida.created_at) : r.salida_at ? sgdHora(r.salida_at) : '—'} · regreso ${llegada ? sgdHora(llegada.created_at) : '—'}${km != null ? ` · ${sgdN(km)} km` : ''}</div></div>
      <div class="row" style="gap:6px"><button class="btn sec xs" id="sgd-rel" title="Volver a leer">↻</button><button class="btn sec xs" id="sgd-x" title="Cerrar el detalle">✕</button></div></div>
    <div class="grid g4" style="margin:10px 0;gap:8px">${tile('Paradas', `${st.length - cuenta('pendiente') - cuenta('en_sitio')}/${st.length}`, `${cuenta('pendiente') + cuenta('en_sitio')} por atender`)}${tile('Entregadas', cuenta('atendida'), '', '#15803d')}${tile('Parciales', cuenta('parcial'), '', '#b45309')}${tile('No entregadas', cuenta('no_entregada'), '', '#b91c1c')}</div>
    ${det.length ? `<div class="mini" style="margin-bottom:8px">Facturas del viaje: <b>B/. ${fmt(montoTot)}</b> · entregadas completas: <b>B/. ${fmt(montoEnt)}</b></div>` : ''}
    <div class="tabs" id="sgd-tabs"><button data-sgdt="carga" class="${SGD.tab === 'carga' ? 'on' : ''}">Carga y entregas</button><button data-sgdt="eventos" class="${SGD.tab === 'eventos' ? 'on' : ''}">Eventos de la ruta (${ev.length})</button></div>`;
  if (!c || (c.cargando && !c.det)) h += '<div class="note">Cargando el detalle del viaje…</div>';
  else if (c.error && !c.det) h += `<div class="form-err" style="display:block">No se pudo leer el detalle: ${esc(c.error)}</div>`;
  else if (SGD.tab === 'carga') h += sgdCarga(st, dp, det);
  else h += sgdEventos(ev);
  box.innerHTML = h;
  box.querySelectorAll('[data-sgdt]').forEach(b => b.onclick = () => { SGD.tab = b.dataset.sgdt; segDetalle(box, rid); });
  $('sgd-x').onclick = () => { SEG.sel = ''; renderSeguimiento(); };
  $('sgd-rel').onclick = async () => { await sgdCargar(rid, true); segDetalle(box, rid); };
  box.querySelectorAll('[data-sgdfoto]').forEach(a => a.onclick = e => { e.preventDefault();
    const ov = document.createElement('div'); ov.style.cssText = 'position:fixed;inset:0;background:rgba(0,0,0,.85);display:flex;align-items:center;justify-content:center;z-index:9999;cursor:zoom-out';
    const im = document.createElement('img'); im.src = a.getAttribute('href'); im.alt = 'Foto'; im.style.cssText = 'max-width:95vw;max-height:95vh;border-radius:6px';
    ov.appendChild(im); ov.onclick = () => ov.remove(); document.body.appendChild(ov); });
}

function sgdCarga(st, dp, det) {
  // Resumen de lo que lleva el camión, por artículo
  const art = {};
  det.forEach(d => { const abierta = ['pendiente', 'en_sitio'].includes(d.estado);
    (d.lineas || []).forEach(l => { const k = l.sku || l.articulo; const o = art[k] || (art[k] = { nombre: l.articulo || l.sku, sku: l.sku, carga: 0, ent: 0, noent: 0, pend: 0 });
      o.carga += +l.cantidad || 0; if (abierta) o.pend += +l.cantidad || 0; else { o.ent += +l.entregado || 0; o.noent += (+l.cantidad || 0) - (+l.entregado || 0); } }); });
  const A = Object.values(art).sort((a, b) => String(a.nombre).localeCompare(String(b.nombre)));
  let h = `<details open><summary style="cursor:pointer;font-weight:700;margin-bottom:6px">Lo que lleva el camión · ${A.length} artículo${A.length === 1 ? '' : 's'}</summary>
    <div class="tw"><table><thead><tr><th>Artículo</th><th class="num">Cargado</th><th class="num">Entregado</th><th class="num">No entregado</th><th class="num">Por entregar</th></tr></thead><tbody>
    ${A.map(a => `<tr><td>${esc(a.nombre || '')} <span class="mini">${esc(a.sku || '')}</span></td><td class="num">${sgdN(a.carga)}</td><td class="num" style="color:#15803d">${sgdN(a.ent)}</td><td class="num"${a.noent ? ' style="color:#b91c1c;font-weight:700"' : ''}>${sgdN(a.noent)}</td><td class="num">${sgdN(a.pend)}</td></tr>`).join('') || '<tr><td colspan="5" class="note">Sin artículos</td></tr>'}
    </tbody></table></div></details>
    <h3 style="margin:14px 0 6px">Paradas</h3>`;
  h += st.map(s => { const d = dp.get(s.id) || {}; const c = s.cliente_id ? cli(s.cliente_id) : null; const fotos = (d.fotos || []).map(sgdImg).filter(Boolean); const firma = sgdImg(d.firma);
    const lin = d.lineas || []; const cerrada = !['pendiente', 'en_sitio'].includes(s.estado);
    return `<div class="card flat" style="padding:10px 12px;margin-bottom:8px;border-left:4px solid ${{ atendida: '#16a34a', parcial: '#d97706', no_entregada: '#dc2626', en_sitio: '#2563eb' }[s.estado] || '#cbd5e1'}">
      <div class="row" style="justify-content:space-between;align-items:flex-start;gap:8px"><div><b>${s.secuencia}. ${c ? esc(c.nombre) : esc(s.notas || s.tipo || '')}</b>
        <div class="mini">${esc(d.factura || '')}${d.pedido ? ' · ' + esc(d.pedido) : ''}${d.monto != null ? ' · B/. ' + fmt(+d.monto || 0) : ''}</div>
        <div class="mini">${s.checkin_at ? 'Llegó ' + sgdHora(s.checkin_at) : 'Sin llegada'}${s.checkout_at ? ' · cerró ' + sgdHora(s.checkout_at) : ''}${s.receptor ? ' · recibió <b>' + esc(s.receptor) + '</b>' : ''}</div>
        ${s.resultado ? `<div class="mini">${esc(s.resultado)}</div>` : ''}</div><div>${stpill(s.estado)}${s.firma_de === 'administracion' ? ' <span class="pill p-warn nodot">cerrada por administración</span>' : ''}</div></div>
      ${lin.length ? `<details style="margin-top:6px"><summary class="mini" style="cursor:pointer">Artículos (${lin.length})</summary><div class="tw"><table><thead><tr><th>Artículo</th><th class="num">Pedido</th><th class="num">${cerrada ? 'Entregado' : 'Por entregar'}</th></tr></thead><tbody>${lin.map(x => { const dif = cerrada && +x.entregado !== +x.cantidad; return `<tr><td>${esc(x.articulo || x.sku || '')}</td><td class="num">${sgdN(x.cantidad)}</td><td class="num"${dif ? ' style="color:#b91c1c;font-weight:700"' : ''}>${sgdN(cerrada ? x.entregado : x.cantidad)}</td></tr>`; }).join('')}</tbody></table></div></details>` : ''}
      ${cerrada ? `<div class="row" style="gap:10px;margin-top:8px;align-items:flex-start;flex-wrap:wrap">
        ${firma ? `<div><div class="mini">Firma ${d.firma_de === 'conductor' ? 'del conductor' : 'de quien recibe'}</div><a href="${firma}" data-sgdfoto="1"><img src="${firma}" alt="Firma" style="max-width:150px;max-height:64px;border:1px solid #ddd;border-radius:6px;background:#fff"></a></div>` : ''}
        <div><div class="mini">Fotos (${fotos.length})</div><div class="row" style="gap:6px;flex-wrap:wrap">${fotos.map((u, i) => `<a href="${u}" data-sgdfoto="1"><img src="${u}" alt="Foto ${i + 1}" loading="lazy" style="width:72px;height:72px;object-fit:cover;border-radius:6px;border:1px solid #ddd"></a>`).join('') || '<span class="mini">Sin fotos</span>'}</div></div></div>` : ''}
    </div>`; }).join('') || '<div class="note">Este viaje no tiene paradas.</div>';
  return h;
}

function sgdEventos(ev) {
  if (!ev.length) return '<div class="note">Todavía no hay eventos de este viaje.</div>';
  SGD.soloClave = !!SGD.soloClave;
  const L = SGD.soloClave ? ev.filter(e => SGD_CLAVE.includes(e.tipo)) : ev;
  let dia = '';
  return `<label class="mini" style="display:flex;gap:6px;align-items:center;margin-bottom:8px"><input type="checkbox" id="sgd-clave" ${SGD.soloClave ? 'checked' : ''} onchange="SGD.soloClave=this.checked;segDetalle(this.closest('#seg-det'),SEG.sel)"> Ver solo lo importante (salida, entregas, demoras, incidentes, cobros y regreso)</label>
    <div style="position:relative;padding-left:4px">${L.map(e => { const [ic, tit] = SGD_EV[e.tipo] || ['•', e.tipo]; const d = e.detalle || {};
      const dt = new Date(e.created_at); const f = dt.toLocaleDateString('es-PA', { weekday: 'long' }) + ' ' + String(dt.getDate()).padStart(2, '0') + '/' + String(dt.getMonth() + 1).padStart(2, '0'); const sep = f !== dia ? (dia = f, `<div class="mini" style="margin:8px 0 4px;font-weight:700;text-transform:capitalize">${esc(f)}</div>`) : '';
      const malo = ['no_entrega', 'incidente', 'demora', 'cobro_no_recibido', 'recogida_no_realizado'].includes(e.tipo);
      return `${sep}<div style="display:flex;gap:10px;padding:6px 0;border-bottom:1px dashed var(--line,#e2e8f0)">
        <div class="code" style="width:44px;flex:none;color:var(--muted,#64748b)">${sgdHora(e.created_at)}</div>
        <div style="width:24px;flex:none;text-align:center">${ic}</div>
        <div style="flex:1;min-width:0"><b${malo ? ' style="color:#b91c1c"' : ''}>${esc(tit)}</b>${d.texto ? `<div class="mini">${esc(d.texto)}</div>` : ''}
          <div class="mini">${esc(e.actor || '')}${e.lat ? ` · <a href="https://www.google.com/maps?q=${(+e.lat).toFixed(6)},${(+e.lng).toFixed(6)}" target="_blank" rel="noopener">ver en el mapa</a>` : ''}${e.offline ? ' · enviado sin conexión y sincronizado después' : ''}</div></div></div>`; }).join('') || '<div class="note">Nada importante todavía.</div>'}</div>`;
}
