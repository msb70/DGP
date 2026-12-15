/* DGP · Reportes · 11-dic-2026 (Miguel): reporte de envíos realizados a clientes.
   Una fila por visita (viaje + cliente): fecha, cliente, chofer, monto (con ITBMS), paquetes, facturas y estado.
   Fechas: hoy (por defecto), esta semana, este mes, este año o desde–hasta. Filtros por cliente, chofer y estado.
   Al pulsar una fila: paquetes con sus artículos, firma de aceptación y fotos. Datos: RPC reporte_envios / reporte_envio_detalle. */
const RP = { desde: null, hasta: null, filas: [], cargando: false, cli: '', chofer: '', estado: '', rango: 'hoy', orden: '', paquete: '' };
/* 15-dic-2026 (Miguel): filtros por número de orden (OV) y de paquete (PQT). Cada «ordenes» trae «1-OV-032678 · CD-PQT-56268, …»;
   se compara sin mayúsculas ni espacios y por contenido, así «032678» o «56268» bastan. */
const rpNorm = x => String(x || '').toLowerCase().replace(/\s+/g, '');
const rpPartes = f => String(f.ordenes || '').split(/[,·]/).map(rpNorm).filter(Boolean);
const rpCoincide = (f, q, esPaq) => { const n = rpNorm(q); if (!n) return true; return rpPartes(f).some(t => /pqt/.test(t) === esPaq && t.includes(n)); };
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
    if (DB.getMode() === 'supabase') { RP.filas = (await DB.rpc('reporte_envios', { desde: RP.desde, hasta: RP.hasta })) || []; await rpOrdenes(RP.filas); }
    else {   // modo local (demostración): se arma con lo que hay en memoria
      const g = {};  // ord: órdenes de la visita
      S.paradas.filter(s => s.tipo === 'entrega' && ['atendida', 'parcial', 'no_entregada'].includes(s.estado)).forEach(s => {
        const r = S.rutas.find(x => x.id === s.ruta_id); if (!r || r.fecha < RP.desde || r.fecha > RP.hasta) return;
        const p = S.pedidos.find(x => x.id === s.pedido_id) || {}; const k = r.id + '|' + s.cliente_id;
        const o = g[k] || (g[k] = { ruta_id: r.id, fecha: r.fecha, ruta_codigo: r.codigo, placa: (veh(r.vehiculo_id) || {}).placa, conductor: r.conductor, cliente_id: s.cliente_id, cliente: (cli(s.cliente_id) || {}).nombre, paquetes: 0, fac: new Set(), monto: 0, est: [], hora: null, paradas: [], fotos: 0, rec: new Set(), ord: new Set() });
        o.paquetes++; o.fac.add(p.numero_factura || p.numero_so); o.monto += +p.valor || 0; o.est.push(s.estado); o.paradas.push(s.id); if (s.receptor) o.rec.add(s.receptor); if (p.numero_so) o.ord.add(p.numero_so);
        o.fotos += Array.isArray(s.fotos) ? s.fotos.length : s.foto ? 1 : 0; if (!o.hora || s.checkout_at > o.hora) o.hora = s.checkout_at;
      });
      RP.filas = Object.values(g).map(o => Object.assign(o, { facturas: [...o.fac].join(', '), receptor: [...o.rec].join(', '), ordenes: [...o.ord].join(', '), estado: o.est.every(e => e === 'atendida') ? 'entregado' : o.est.every(e => e === 'no_entregada') ? 'no_entregado' : 'parcial' }))
        .sort((a, b) => b.fecha.localeCompare(a.fecha) || String(b.hora || '').localeCompare(String(a.hora || '')));
    }
  } catch (e) { RP.filas = []; toast('No se pudo cargar el reporte: ' + (e.message || e)); }
  RP.cargando = false; rpPintar();
}

/* 15-dic-2026: el RPC no trae las órdenes; se leen las paradas de las filas (con su pedido) en tandas de 150 ids,
   respetando los permisos de quien consulta. Si falla, el reporte sigue y los filtros de orden/paquete no encuentran nada. */
async function rpOrdenes(filas) {
  const ids = [...new Set(filas.flatMap(f => f.paradas || []))]; if (!ids.length) return;
  const so = new Map();
  try {
    for (let i = 0; i < ids.length; i += 150) {
      const rows = await DB.all('paradas', { id: ids.slice(i, i + 150) }, null, { cols: 'id,pedidos(numero_so)' });
      (rows || []).forEach(r => { const n = r.pedidos && r.pedidos.numero_so; if (n) so.set(r.id, n); });
    }
  } catch (e) { console.warn('reportes: órdenes no disponibles', e); return; }
  filas.forEach(f => { f.ordenes = [...new Set((f.paradas || []).map(id => so.get(id)).filter(Boolean))].join(', '); });
}

function renderReportes() {
  if (!RP.desde) { [RP.desde, RP.hasta] = rpRango('hoy'); rpCargar(); return; }
  rpPintar();
}

/* 11-dic-2026 (Miguel): KPI del reporte (pantalla y PDF) */
function rpKpi(V) {
  const fac = new Set(); V.forEach(f => String(f.facturas || '').split(',').map(x => x.trim()).filter(Boolean).forEach(x => fac.add(x)));
  const n = e => V.filter(f => f.estado === e).length;
  const monto = V.reduce((s, f) => s + (+f.monto || 0), 0), montoEnt = V.filter(f => f.estado !== 'no_entregado').reduce((s, f) => s + (+f.monto || 0), 0);
  return { envios: V.length, paquetes: V.reduce((s, f) => s + (+f.paquetes || 0), 0), facturas: fac.size, monto, montoEnt, ent: n('entregado'), par: n('parcial'), no: n('no_entregado'),
    clientes: new Set(V.map(f => f.cliente_id || f.cliente)).size, choferes: new Set(V.map(f => f.conductor).filter(Boolean)).size, fotos: V.reduce((s, f) => s + (+f.fotos || 0), 0),
    pctEnt: V.length ? Math.round(100 * (n('entregado') + n('parcial')) / V.length) : 0 };
}
function rpVisibles() {
  return RP.filas.filter(f => (!RP.cli || f.cliente === RP.cli) && (!RP.chofer || (f.conductor || '') === RP.chofer) && (!RP.estado || f.estado === RP.estado) && rpCoincide(f, RP.orden, false) && rpCoincide(f, RP.paquete, true));
}

function rpPintar() {
  const box = $('rp-box'); if (!box) return;
  const clientes = [...new Set(RP.filas.map(f => f.cliente).filter(Boolean))].sort((a, b) => a.localeCompare(b, 'es'));
  const choferes = [...new Set(RP.filas.map(f => f.conductor).filter(Boolean))].sort((a, b) => a.localeCompare(b, 'es'));
  const V = rpVisibles(); const K = rpKpi(V);
  const btnR = (k, l) => `<button class="btn ${RP.rango === k ? '' : 'sec'} sm" data-rprango="${k}">${l}</button>`;
  box.innerHTML = `
    <div class="row" style="gap:8px;flex-wrap:wrap;align-items:flex-end">
      ${btnR('hoy', 'Hoy')}${btnR('semana', 'Esta semana')}${btnR('mes', 'Este mes')}${btnR('anio', 'Este año')}
      <label class="mini">Desde<input type="date" id="rp-desde" value="${RP.desde}"></label>
      <label class="mini">Hasta<input type="date" id="rp-hasta" value="${RP.hasta}"></label>
      <label class="mini">Cliente<select id="rp-cli" style="max-width:240px"><option value="">Todos (${clientes.length})</option>${clientes.map(c => `<option ${c === RP.cli ? 'selected' : ''}>${esc(c)}</option>`).join('')}</select></label>
      <label class="mini">Chofer<select id="rp-chofer"><option value="">Todos (${choferes.length})</option>${choferes.map(c => `<option ${c === RP.chofer ? 'selected' : ''}>${esc(c)}</option>`).join('')}</select></label>
      <label class="mini">N.º de orden<input type="search" id="rp-orden" value="${esc(RP.orden)}" placeholder="1-OV-032678" style="width:130px"></label>
      <label class="mini">Paquete<input type="search" id="rp-paq" value="${esc(RP.paquete)}" placeholder="CD-PQT-56268" style="width:130px"></label>
      <label class="mini">Estado<select id="rp-est"><option value="">Todos</option>${Object.entries(RP_EST).map(([k, [l]]) => `<option value="${k}" ${k === RP.estado ? 'selected' : ''}>${l}</option>`).join('')}</select></label>
      <button class="btn sec sm" id="rp-csv" ${V.length ? '' : 'disabled'}>Descargar Excel (CSV)</button>
      <button class="btn sm" id="rp-pdf" ${V.length ? '' : 'disabled'} title="Abre la impresión: elige «Guardar como PDF» para obtener el archivo">Imprimir / PDF</button>
    </div>
    <div class="grid g4" style="margin:12px 0 6px">
      <div class="card tile"><div class="l">Paquetes</div><div class="v">${rpN(K.paquetes)}</div><div class="s">${rpN(K.envios)} envíos · ${rpN(K.clientes)} clientes</div></div>
      <div class="card tile"><div class="l">Facturas</div><div class="v">${rpN(K.facturas)}</div><div class="s">${rpN(K.choferes)} ${K.choferes === 1 ? 'chofer' : 'choferes'}</div></div>
      <div class="card tile"><div class="l">Monto B/.</div><div class="v">${fmt(K.monto)}</div><div class="s">entregado B/. ${fmt(K.montoEnt)}</div></div>
      <div class="card tile"><div class="l">Entregados</div><div class="v">${K.pctEnt} %</div><div class="s"><span style="color:#15803D">${K.ent} completos</span> · <span style="color:#B45309">${K.par} parciales</span> · <span style="color:#B91C1C">${K.no} no entregados</span></div></div>
    </div>
    <div class="mini" style="margin:6px 0 10px">${RP.cargando ? 'Cargando…' : `${fmtFecha(RP.desde)}${RP.hasta !== RP.desde ? ' – ' + fmtFecha(RP.hasta) : ''}${RP.cli ? ' · cliente ' + esc(RP.cli) : ''}${RP.chofer ? ' · chofer ' + esc(RP.chofer) : ''}${RP.estado ? ' · ' + (RP_EST[RP.estado] || [RP.estado])[0].toLowerCase() + 's' : ''}${RP.orden ? ' · orden «' + esc(RP.orden) + '»' : ''}${RP.paquete ? ' · paquete «' + esc(RP.paquete) + '»' : ''} · ${rpN(K.fotos)} fotos`}</div>
    <div class="tw"><table><thead><tr><th>Fecha</th><th>Cliente</th><th>Chofer</th><th>Viaje</th><th class="num">Monto B/.</th><th class="num">Paquetes</th><th>Facturas</th><th>Estado</th><th>Recibió</th><th class="num">Fotos</th></tr></thead>
    <tbody>${V.map((f, i) => { const [l, c] = RP_EST[f.estado] || [f.estado, 'p-mut']; return `<tr data-rpfila="${i}" style="cursor:pointer" title="Ver el detalle de lo entregado">
      <td class="nw">${fmtFecha(f.fecha)}${f.hora ? `<div class="mini">${esc(fmtFechaHora(f.hora).split(' ').slice(-1)[0] || '')}</div>` : ''}</td><td><b>${esc(f.cliente || '—')}</b></td><td>${esc(f.conductor || '—')}</td>
      <td class="nw">${esc(f.ruta_codigo || '')}<div class="mini">${esc(f.placa || '')}</div></td><td class="num">${fmt(+f.monto || 0)}</td><td class="num">${f.paquetes}</td>
      <td class="mini">${esc(f.facturas || '')}${f.ordenes ? `<div style="opacity:.65">${esc(f.ordenes)}</div>` : ''}</td><td><span class="pill ${c}">${l}</span></td><td class="mini">${esc(f.receptor || '')}</td><td class="num">${+f.fotos || 0}</td></tr>`; }).join('') || `<tr><td colspan="10" class="note">${RP.cargando ? 'Cargando…' : 'No hay envíos en ese período con esos filtros.'}</td></tr>`}</tbody></table></div>`;
  box.querySelectorAll('[data-rprango]').forEach(b => b.onclick = () => { RP.rango = b.dataset.rprango; [RP.desde, RP.hasta] = rpRango(RP.rango); rpCargar(); });
  const fechas = () => { const d = $('rp-desde').value, h = $('rp-hasta').value; if (!d || !h) return; if (d > h) { toast('«Desde» no puede ser posterior a «Hasta»'); return; } RP.desde = d; RP.hasta = h; RP.rango = ''; rpCargar(); };
  $('rp-desde').onchange = fechas; $('rp-hasta').onchange = fechas;
  $('rp-cli').onchange = e => { RP.cli = e.target.value; rpPintar(); };
  $('rp-chofer').onchange = e => { RP.chofer = e.target.value; rpPintar(); };
  $('rp-est').onchange = e => { RP.estado = e.target.value; rpPintar(); };
  // texto: se repinta al escribir y se devuelve el foco al mismo campo (rpPintar rehace la caja)
  [['rp-orden', 'orden'], ['rp-paq', 'paquete']].forEach(([id, k]) => { $(id).oninput = e => { const pos = e.target.selectionStart; RP[k] = e.target.value; rpPintar();
    const el = $(id); if (el) { el.focus(); try { el.setSelectionRange(pos, pos); } catch (_) {} } }; });
  $('rp-csv').onclick = () => descargarCSV(`envios_${RP.desde}_${RP.hasta}.csv`, V.map(f => ({ Fecha: fmtFecha(f.fecha), Cliente: f.cliente || '', Chofer: f.conductor || '', Viaje: f.ruta_codigo || '', Placa: f.placa || '', 'Monto B/.': (+f.monto || 0).toFixed(2), Paquetes: f.paquetes, Facturas: f.facturas || '', 'Órdenes · paquetes': f.ordenes || '', Estado: (RP_EST[f.estado] || [f.estado])[0], Recibió: f.receptor || '', Fotos: +f.fotos || 0 })));
  $('rp-pdf').onclick = () => rpImprimir(V);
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

/* 11-dic-2026 (Miguel): reporte imprimible / PDF, carta vertical. Encabezado con período y filtros, KPI, resumen por chofer y por
   estado, y el detalle de envíos con filas alternas. Se imprime desde la propia página (window.print): «Guardar como PDF». */
function rpImprimir(V) {
  if (!V.length) return;
  const K = rpKpi(V); const per = `${fmtFecha(RP.desde)}${RP.hasta !== RP.desde ? ' al ' + fmtFecha(RP.hasta) : ''}`;
  const filtros = [RP.cli && 'Cliente: ' + RP.cli, RP.chofer && 'Chofer: ' + RP.chofer, RP.estado && 'Estado: ' + (RP_EST[RP.estado] || [RP.estado])[0], RP.orden && 'Orden: ' + RP.orden, RP.paquete && 'Paquete: ' + RP.paquete].filter(Boolean).join(' · ') || 'Todos los clientes, choferes y estados';
  const porCh = {}; V.forEach(f => { const k = f.conductor || '—'; const o = porCh[k] || (porCh[k] = { n: 0, paq: 0, fac: new Set(), monto: 0, ent: 0, par: 0, no: 0 });
    o.n++; o.paq += +f.paquetes || 0; String(f.facturas || '').split(',').map(x => x.trim()).filter(Boolean).forEach(x => o.fac.add(x)); o.monto += +f.monto || 0;
    if (f.estado === 'entregado') o.ent++; else if (f.estado === 'parcial') o.par++; else o.no++; });
  const ch = Object.entries(porCh).sort((a, b) => b[1].monto - a[1].monto);
  const est = { entregado: ['Entregado', '#DCFCE7', '#166534'], parcial: ['Parcial', '#FEF3C7', '#92400E'], no_entregado: ['No entregado', '#FEE2E2', '#991B1B'] };
  const pill = e => { const [l, bg, c] = est[e] || [e, '#eee', '#333']; return `<span style="background:${bg};color:${c};border-radius:9px;padding:1px 7px;font-weight:700;font-size:8pt;white-space:nowrap">${l}</span>`; };
  const barra = (a, b, c) => { const t = a + b + c || 1; return `<div style="display:flex;height:8px;border-radius:4px;overflow:hidden;margin-top:6px;background:#E5E7EB"><div style="width:${100 * a / t}%;background:#16A34A"></div><div style="width:${100 * b / t}%;background:#F59E0B"></div><div style="width:${100 * c / t}%;background:#DC2626"></div></div>`; };
  const tile = (l, v, s, col) => `<div style="flex:1;border:1px solid #E2E8F0;border-radius:10px;padding:9px 11px;border-top:4px solid ${col}"><div style="font-size:7.5pt;text-transform:uppercase;letter-spacing:.06em;color:#64748B;font-weight:700">${l}</div><div style="font-size:19pt;font-weight:800;margin-top:2px;font-variant-numeric:tabular-nums">${v}</div><div style="font-size:8pt;color:#475569">${s}</div></div>`;
  const ahora = fmtFecha(hoy()) + ' ' + new Intl.DateTimeFormat('es-PA', { timeZone: 'America/Panama', hour: '2-digit', minute: '2-digit' }).format(new Date());
  const html = `<div class="pp rp">
    <div style="display:flex;justify-content:space-between;align-items:flex-end;background:#0F172A;color:#fff;border-radius:10px;padding:12px 16px">
      <div><div style="font-size:8pt;letter-spacing:.14em;text-transform:uppercase;opacity:.75">Distribuidora General de Panamá</div><div style="font-size:17pt;font-weight:800;margin-top:2px">Reporte de envíos realizados</div><div style="font-size:9.5pt;opacity:.9">${esc(filtros)}</div></div>
      <div style="text-align:right"><div style="font-size:8pt;opacity:.75">Período</div><div style="font-size:12.5pt;font-weight:800">${esc(per)}</div><div style="font-size:7.5pt;opacity:.7">Generado ${esc(ahora)}${typeof ACTOR !== 'undefined' && ACTOR ? ' · ' + esc(ACTOR) : ''}</div></div>
    </div>
    <div style="display:flex;gap:8px;margin-top:10px">
      ${tile('Paquetes', rpN(K.paquetes), `${rpN(K.envios)} envíos · ${rpN(K.clientes)} clientes`, '#2563EB')}
      ${tile('Facturas', rpN(K.facturas), `${rpN(K.choferes)} ${K.choferes === 1 ? 'chofer' : 'choferes'} · ${rpN(K.fotos)} fotos`, '#7C3AED')}
      ${tile('Monto B/.', fmt(K.monto), `entregado B/. ${fmt(K.montoEnt)}`, '#0F766E')}
      <div style="flex:1;border:1px solid #E2E8F0;border-radius:10px;padding:9px 11px;border-top:4px solid #16A34A"><div style="font-size:7.5pt;text-transform:uppercase;letter-spacing:.06em;color:#64748B;font-weight:700">Entregados</div><div style="font-size:19pt;font-weight:800;margin-top:2px">${K.pctEnt} %</div><div style="font-size:8pt;color:#475569">${K.ent} ✓ · ${K.par} parc. · ${K.no} ✗</div>${barra(K.ent, K.par, K.no)}</div>
    </div>
    ${ch.length > 1 || RP.chofer === '' ? `<div style="margin-top:12px;font-weight:800;font-size:10.5pt">Resumen por chofer</div>
    <table class="rp-t" style="margin-top:4px"><thead><tr><th>Chofer</th><th class="n">Envíos</th><th class="n">Paquetes</th><th class="n">Facturas</th><th class="n">Monto B/.</th><th style="width:28%">Entregas</th></tr></thead><tbody>
      ${ch.map(([k, o]) => `<tr><td><b>${esc(k)}</b></td><td class="n">${o.n}</td><td class="n">${o.paq}</td><td class="n">${o.fac.size}</td><td class="n">${fmt(o.monto)}</td><td><span style="font-size:8pt">${o.ent} ✓ · ${o.par} parc. · ${o.no} ✗</span>${barra(o.ent, o.par, o.no)}</td></tr>`).join('')}
    </tbody></table>` : ''}
    <div style="margin-top:12px;font-weight:800;font-size:10.5pt">Detalle de envíos (${V.length})</div>
    <table class="rp-t fija" style="margin-top:4px"><thead><tr><th style="width:10%">Fecha</th><th style="width:23%">Cliente</th><th style="width:14%">Chofer · viaje</th><th class="n" style="width:5%">Paq.</th><th style="width:16%">Facturas</th><th class="n" style="width:10%">Monto B/.</th><th style="width:12%">Estado</th><th style="width:10%">Recibió</th></tr></thead><tbody>
      ${V.map(f => `<tr><td style="white-space:nowrap">${fmtFecha(f.fecha)}</td><td><b>${esc(f.cliente || '—')}</b></td><td>${esc(f.conductor || '—')}<div style="font-size:7.5pt;color:#64748B">${esc(f.ruta_codigo || '')} · ${esc(f.placa || '')}</div></td><td class="n">${f.paquetes}</td><td style="font-size:7.5pt;line-height:1.3">${String(f.facturas || '').split(',').map(x => esc(x.trim())).filter(Boolean).join('<br>')}</td><td class="n">${fmt(+f.monto || 0)}</td><td>${pill(f.estado)}</td><td style="font-size:8pt">${esc(f.receptor || '')}</td></tr>`).join('')}
    </tbody><tfoot><tr><td colspan="3"><b>Total</b></td><td class="n"><b>${rpN(K.paquetes)}</b></td><td><b>${rpN(K.facturas)} facturas</b></td><td class="n"><b>${fmt(K.monto)}</b></td><td colspan="2"></td></tr></tfoot></table>
    <div style="margin-top:10px;font-size:7.5pt;color:#64748B;display:flex;justify-content:space-between"><span>Monto: total de la factura con ITBMS. Una fila por visita (viaje y cliente).</span><span>DGP · Plataforma de despacho</span></div>
  </div>`;
  let st = document.getElementById('rp-page'); if (!st) { st = document.createElement('style'); st.id = 'rp-page'; document.head.appendChild(st); }
  st.textContent = `@media print{@page{size:letter portrait;margin:10mm}
    .pp.rp{font-size:9pt;-webkit-print-color-adjust:exact;print-color-adjust:exact}
    .pp.rp *{-webkit-print-color-adjust:exact;print-color-adjust:exact}
    .pp.rp table.rp-t{width:100%;border-collapse:collapse;table-layout:auto}
    .pp.rp table.rp-t th{background:#F1F5F9!important;color:#334155;font-size:7.5pt;text-transform:uppercase;letter-spacing:.04em;border:0;border-bottom:2px solid #CBD5E1;padding:5px 6px;text-align:left}
    .pp.rp table.rp-t td{border:0;border-bottom:1px solid #E2E8F0;padding:4px 6px;font-size:8.5pt;vertical-align:top}
    .pp.rp table.rp-t .n{text-align:right;font-variant-numeric:tabular-nums;white-space:nowrap}
    .pp.rp table.rp-t tbody tr:nth-child(even) td{background:#F8FAFC}
    .pp.rp table.rp-t tfoot td{border-top:2px solid #0F172A;border-bottom:0;font-size:9pt;padding-top:6px}
    .pp.rp table.rp-t.fija{table-layout:fixed} .pp.rp table.rp-t td{overflow-wrap:anywhere}
    .pp.rp thead{display:table-header-group} .pp.rp tfoot{display:table-row-group} .pp.rp tr{page-break-inside:avoid}}`;
  const fin = () => { st.textContent = ''; window.removeEventListener('afterprint', fin); }; window.addEventListener('afterprint', fin);
  imprimir(html);
}
