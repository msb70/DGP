/* DGP · Reportes · 11-dic-2026 (Miguel): reporte de envíos realizados a clientes.
   Una fila por visita (viaje + cliente): fecha, cliente, chofer, monto (con ITBMS), paquetes, facturas y estado.
   Fechas: hoy (por defecto), esta semana, este mes, este año o desde–hasta. Filtros por cliente, chofer y estado.
   Al pulsar una fila: paquetes con sus artículos, firma de aceptación y fotos. Datos: RPC reporte_envios / reporte_envio_detalle. */
const RP = { desde: null, hasta: null, filas: [], cargando: false, cli: '', chofer: '', estado: '', rango: 'hoy' };
const rpN = x => (+x || 0).toLocaleString('es-PA', { maximumFractionDigits: 2 });
const RP_EST = { entregado: ['Entregado', 'p-ok'], parcial: ['Parcial', 'p-warn'], no_entregado: ['No entregado', 'p-crit'] };

function rpRango(r) {
  const h = hoy(); const d = new Date(h + 'T12:00:00Z'); const iso = x => x.toISOString().slice(0, 10);
  if (r === 'semana') { const dw = (d.getUTCDay() + 6) % 7; const ini = new Date(d); ini.setUTCDate(d.getUTCDate() - dw); return [iso(ini), h]; }
  if (r === 'mes') return [h.slice(0, 8) + '01', h];
  if (r === 'anio') return [h.slice(0, 5) + '01-01', h];
  return [h, h];
}

async function rpCargar() {
  RP.cargando = true; rpPintar();
  try {
    if (DB.getMode() === 'supabase') RP.filas = (await DB.rpc('reporte_envios', { desde: RP.desde, hasta: RP.hasta })) || [];
    else {   // modo local (demostración): se arma con lo que hay en memoria
      const g = {};
      S.paradas.filter(s => s.tipo === 'entrega' && ['atendida', 'parcial', 'no_entregada'].includes(s.estado)).forEach(s => {
        const r = S.rutas.find(x => x.id === s.ruta_id); if (!r || r.fecha < RP.desde || r.fecha > RP.hasta) return;
        const p = S.pedidos.find(x => x.id === s.pedido_id) || {}; const k = r.id + '|' + s.cliente_id;
        const o = g[k] || (g[k] = { ruta_id: r.id, fecha: r.fecha, ruta_codigo: r.codigo, placa: (veh(r.vehiculo_id) || {}).placa, conductor: r.conductor, cliente_id: s.cliente_id, cliente: (cli(s.cliente_id) || {}).nombre, paquetes: 0, fac: new Set(), monto: 0, est: [], hora: null, paradas: [], fotos: 0, rec: new Set() });
        o.paquetes++; o.fac.add(p.numero_factura || p.numero_so); o.monto += +p.valor || 0; o.est.push(s.estado); o.paradas.push(s.id); if (s.receptor) o.rec.add(s.receptor);
        o.fotos += Array.isArray(s.fotos) ? s.fotos.length : s.foto ? 1 : 0; if (!o.hora || s.checkout_at > o.hora) o.hora = s.checkout_at;
      });
      RP.filas = Object.values(g).map(o => Object.assign(o, { facturas: [...o.fac].join(', '), receptor: [...o.rec].join(', '), estado: o.est.every(e => e === 'atendida') ? 'entregado' : o.est.every(e => e === 'no_entregada') ? 'no_entregado' : 'parcial' }))
        .sort((a, b) => b.fecha.localeCompare(a.fecha) || String(b.hora || '').localeCompare(String(a.hora || '')));
    }
  } catch (e) { RP.filas = []; toast('No se pudo cargar el reporte: ' + (e.message || e)); }
  RP.cargando = false; rpPintar();
}

function renderReportes() {
  if (!RP.desde) { [RP.desde, RP.hasta] = rpRango('hoy'); rpCargar(); return; }
  rpPintar();
}

function rpVisibles() {
  return RP.filas.filter(f => (!RP.cli || f.cliente === RP.cli) && (!RP.chofer || (f.conductor || '') === RP.chofer) && (!RP.estado || f.estado === RP.estado));
}

function rpPintar() {
  const box = $('rp-box'); if (!box) return;
  const clientes = [...new Set(RP.filas.map(f => f.cliente).filter(Boolean))].sort((a, b) => a.localeCompare(b, 'es'));
  const choferes = [...new Set(RP.filas.map(f => f.conductor).filter(Boolean))].sort((a, b) => a.localeCompare(b, 'es'));
  const V = rpVisibles(); const tot = V.reduce((s, f) => s + (+f.monto || 0), 0), paq = V.reduce((s, f) => s + (+f.paquetes || 0), 0);
  const cuenta = e => V.filter(f => f.estado === e).length;
  const btnR = (k, l) => `<button class="btn ${RP.rango === k ? '' : 'sec'} sm" data-rprango="${k}">${l}</button>`;
  box.innerHTML = `
    <div class="row" style="gap:8px;flex-wrap:wrap;align-items:flex-end">
      ${btnR('hoy', 'Hoy')}${btnR('semana', 'Esta semana')}${btnR('mes', 'Este mes')}${btnR('anio', 'Este año')}
      <label class="mini">Desde<input type="date" id="rp-desde" value="${RP.desde}"></label>
      <label class="mini">Hasta<input type="date" id="rp-hasta" value="${RP.hasta}"></label>
      <label class="mini">Cliente<select id="rp-cli" style="max-width:240px"><option value="">Todos (${clientes.length})</option>${clientes.map(c => `<option ${c === RP.cli ? 'selected' : ''}>${esc(c)}</option>`).join('')}</select></label>
      <label class="mini">Chofer<select id="rp-chofer"><option value="">Todos (${choferes.length})</option>${choferes.map(c => `<option ${c === RP.chofer ? 'selected' : ''}>${esc(c)}</option>`).join('')}</select></label>
      <label class="mini">Estado<select id="rp-est"><option value="">Todos</option>${Object.entries(RP_EST).map(([k, [l]]) => `<option value="${k}" ${k === RP.estado ? 'selected' : ''}>${l}</option>`).join('')}</select></label>
      <button class="btn sec sm" id="rp-csv" ${V.length ? '' : 'disabled'}>Descargar Excel (CSV)</button>
    </div>
    <div class="mini" style="margin:10px 0">${RP.cargando ? 'Cargando…' : `<b>${V.length}</b> envíos · <b>B/. ${fmt(tot)}</b> · ${paq} paquetes · ${cuenta('entregado')} entregados · ${cuenta('parcial')} parciales · ${cuenta('no_entregado')} no entregados · ${fmtFecha(RP.desde)}${RP.hasta !== RP.desde ? ' – ' + fmtFecha(RP.hasta) : ''}`}</div>
    <div class="tw"><table><thead><tr><th>Fecha</th><th>Cliente</th><th>Chofer</th><th>Viaje</th><th class="num">Monto B/.</th><th class="num">Paquetes</th><th>Facturas</th><th>Estado</th><th>Recibió</th><th class="num">Fotos</th></tr></thead>
    <tbody>${V.map((f, i) => { const [l, c] = RP_EST[f.estado] || [f.estado, 'p-mut']; return `<tr data-rpfila="${i}" style="cursor:pointer" title="Ver el detalle de lo entregado">
      <td class="nw">${fmtFecha(f.fecha)}${f.hora ? `<div class="mini">${esc(fmtFechaHora(f.hora).split(' ').slice(-1)[0] || '')}</div>` : ''}</td><td><b>${esc(f.cliente || '—')}</b></td><td>${esc(f.conductor || '—')}</td>
      <td class="nw">${esc(f.ruta_codigo || '')}<div class="mini">${esc(f.placa || '')}</div></td><td class="num">${fmt(+f.monto || 0)}</td><td class="num">${f.paquetes}</td>
      <td class="mini">${esc(f.facturas || '')}</td><td><span class="pill ${c}">${l}</span></td><td class="mini">${esc(f.receptor || '')}</td><td class="num">${+f.fotos || 0}</td></tr>`; }).join('') || `<tr><td colspan="10" class="note">${RP.cargando ? 'Cargando…' : 'No hay envíos en ese período con esos filtros.'}</td></tr>`}</tbody></table></div>`;
  box.querySelectorAll('[data-rprango]').forEach(b => b.onclick = () => { RP.rango = b.dataset.rprango; [RP.desde, RP.hasta] = rpRango(RP.rango); rpCargar(); });
  const fechas = () => { const d = $('rp-desde').value, h = $('rp-hasta').value; if (!d || !h) return; if (d > h) { toast('«Desde» no puede ser posterior a «Hasta»'); return; } RP.desde = d; RP.hasta = h; RP.rango = ''; rpCargar(); };
  $('rp-desde').onchange = fechas; $('rp-hasta').onchange = fechas;
  $('rp-cli').onchange = e => { RP.cli = e.target.value; rpPintar(); };
  $('rp-chofer').onchange = e => { RP.chofer = e.target.value; rpPintar(); };
  $('rp-est').onchange = e => { RP.estado = e.target.value; rpPintar(); };
  $('rp-csv').onclick = () => descargarCSV(`envios_${RP.desde}_${RP.hasta}.csv`, V.map(f => ({ Fecha: fmtFecha(f.fecha), Cliente: f.cliente || '', Chofer: f.conductor || '', Viaje: f.ruta_codigo || '', Placa: f.placa || '', 'Monto B/.': (+f.monto || 0).toFixed(2), Paquetes: f.paquetes, Facturas: f.facturas || '', Estado: (RP_EST[f.estado] || [f.estado])[0], Recibió: f.receptor || '', Fotos: +f.fotos || 0 })));
  box.querySelectorAll('[data-rpfila]').forEach(tr => tr.onclick = () => rpDetalle(V[+tr.dataset.rpfila]));
}

async function rpDetalle(f) {
  if (!f) return;
  let D = [];
  try {
    if (DB.getMode() === 'supabase') D = (await DB.rpc('reporte_envio_detalle', { ids: f.paradas })) || [];
    else D = (f.paradas || []).map(id => { const s = S.paradas.find(x => x.id === id) || {}; const p = S.pedidos.find(x => x.id === s.pedido_id) || {};
      return { parada: id, secuencia: s.secuencia, estado: s.estado, resultado: s.resultado, receptor: s.receptor, hora: s.checkout_at, firma: s.firma, firma_de: s.firma_de, fotos: Array.isArray(s.fotos) ? s.fotos : s.foto ? [s.foto] : [], pedido: p.numero_so, factura: p.numero_factura, monto: p.valor,
        lineas: S.lineas.filter(l => l.pedido_id === p.id).map(l => ({ sku: l.sku, articulo: (S.articulos.find(a => a.sku === l.sku) || {}).nombre, cantidad: l.cantidad_cajas, entregado: s.estado === 'no_entregada' ? 0 : (l.entregado ?? l.cantidad_cajas) })) }; });
  } catch (e) { toast('No se pudo abrir el detalle: ' + (e.message || e)); return; }
  const img = u => typeof u === 'string' && /^(data:image\/|https:\/\/)/.test(u) ? u : '';
  const ESTP = { atendida: ['Entregado', 'p-ok'], parcial: ['Parcial', 'p-warn'], no_entregada: ['No entregado', 'p-crit'] };
  modal(`<div class="hd"><div><h2>${esc(f.cliente || '')}</h2><div class="mini">${fmtFecha(f.fecha)} · ${esc(f.ruta_codigo || '')} · ${esc(f.placa || '')} · chofer ${esc(f.conductor || '—')} · B/. ${fmt(+f.monto || 0)} · ${f.paquetes} ${+f.paquetes === 1 ? 'paquete' : 'paquetes'}</div></div></div>
    ${D.map(d => { const [l, c] = ESTP[d.estado] || [d.estado, 'p-mut']; const fotos = (d.fotos || []).map(img).filter(Boolean); return `<div class="card" style="margin-top:10px;padding:10px">
      <div class="row" style="justify-content:space-between;align-items:flex-start"><div><b>${esc(d.factura || d.pedido || '')}</b> <span class="mini">${esc(d.factura && d.pedido ? d.pedido : '')}</span><div class="mini">Parada ${d.secuencia ?? '—'} · ${esc(fmtFechaHora(d.hora))}${d.receptor ? ' · recibió <b>' + esc(d.receptor) + '</b>' : ''} · B/. ${fmt(+d.monto || 0)}</div>${d.resultado ? `<div class="mini">${esc(d.resultado)}</div>` : ''}</div><span class="pill ${c}">${l}</span></div>
      <div class="tw" style="margin-top:6px"><table><thead><tr><th>Artículo</th><th class="num">Pedido</th><th class="num">Entregado</th></tr></thead><tbody>${(d.lineas || []).map(x => `<tr><td>${esc(x.articulo || x.sku || '')} <span class="mini">${esc(x.sku || '')}</span></td><td class="num">${rpN(+x.cantidad || 0)}</td><td class="num"${+x.entregado !== +x.cantidad ? ' style="color:var(--crit,#b91c1c);font-weight:700"' : ''}>${rpN(+x.entregado || 0)}</td></tr>`).join('') || '<tr><td colspan="3" class="note">Sin líneas</td></tr>'}</tbody></table></div>
      <div class="row" style="gap:12px;margin-top:8px;align-items:flex-start;flex-wrap:wrap">
        <div><div class="mini"><b>Firma ${d.firma_de === 'conductor' ? 'del conductor' : d.firma_de === 'administracion' ? '(cerrada por administración, sin firma)' : 'de aceptación'}</b></div>${img(d.firma) ? `<img src="${img(d.firma)}" alt="Firma" style="max-width:220px;max-height:90px;border:1px solid #ddd;border-radius:6px;background:#fff">` : '<div class="mini">—</div>'}</div>
        <div><div class="mini"><b>Fotos (${fotos.length})</b></div><div class="row" style="gap:6px;flex-wrap:wrap">${fotos.map((u, i) => `<a href="${u}" target="_blank" rel="noopener" data-rpfoto="${i}"><img src="${u}" alt="Foto ${i + 1}" style="width:110px;height:110px;object-fit:cover;border-radius:6px;border:1px solid #ddd"></a>`).join('') || '<span class="mini">Sin fotos</span>'}</div></div>
      </div></div>`; }).join('') || '<div class="note">Sin detalle.</div>'}
    <div class="row" style="justify-content:flex-end;margin-top:14px"><button class="btn sec" data-accion="cerrar">Cerrar</button></div>`);
  // ampliar la foto sobre la misma página (las fotos se guardan como data:, que no todos los navegadores abren en otra pestaña)
  document.querySelectorAll('[data-rpfoto]').forEach(a => a.onclick = ev => { ev.preventDefault();
    const ov = document.createElement('div'); ov.style.cssText = 'position:fixed;inset:0;background:rgba(0,0,0,.85);display:flex;align-items:center;justify-content:center;z-index:9999;cursor:zoom-out';
    const im = document.createElement('img'); im.src = a.getAttribute('href'); im.alt = 'Foto'; im.style.cssText = 'max-width:95vw;max-height:95vh;border-radius:6px';
    ov.appendChild(im); ov.onclick = () => ov.remove(); document.body.appendChild(ov); });
}
