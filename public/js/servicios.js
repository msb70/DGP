/* DGP · Paradas sin factura (20-nov-2026; recogida y retiro 27-nov-2026). Las tres se guardan como paradas tipo «servicio»
   (así se secuencian con las entregas y no se pierden al rehacer la ruta) y se distinguen por `subtipo`:
   · servicio  — instalación o mantenimiento de dispensadores, retiro de equipo, visita técnica (cliente del maestro).
   · recogida  — pasar por un proveedor a recoger mercancía de una ORDEN DE COMPRA (p. ej. las fiambreras que no se tienen
                 en bodega). El proveedor no es un cliente: se guarda su nombre en `lugar` y la OC en `referencia`.
                 El conductor la cierra con la foto de la factura o nota de entrega del proveedor.
   · retiro    — volver a un cliente a retirar mercancía de un pedido ANTERIOR (devolución). `referencia` = factura original.
                 Lo retirado entra al acta de recepción del camión.
   · Viaje que aún no sale: la parada se secuencia con las entregas (recalcula horas y km).
   · Viaje liberado o en ruta: se agrega al final; el conductor la ve al actualizar su app. */
const SV_TIPOS = ['Instalación de dispensadores', 'Mantenimiento de dispensadores', 'Retiro de equipo o dispensador', 'Visita técnica', 'Otro servicio'];
const SV_ABIERTAS = ['simulada', 'aprobada', 'publicada', 'en_cargue', 'liberada', 'en_ruta'];
const SV_SUB = { servicio: { t: 'Servicio técnico', ic: '🔧', min: 30 }, recogida: { t: 'Recogida en proveedor (orden de compra)', ic: '📦', min: 20 }, retiro: { t: 'Retiro de mercancía en cliente (pedido anterior)', ic: '↩', min: 15 } };
const svSub = s => (s && s.subtipo) || 'servicio';
/* Texto corto de una parada sin factura, para la torre, el acta y la app. */
const svEtiqueta = s => { const k = svSub(s); return k === 'cobro' ? `💵 Cobro ${s.referencia || ''}`.trim() : k === 'recogida' ? `📦 Recogida ${s.referencia || ''}`.trim() : k === 'retiro' ? `↩ Retiro ${s.referencia || ''}`.trim() : '🔧 Servicio'; };
/* «3 Fiambrera 32 oz; 2 caja tapas» → [{articulo, cantidad}] (líneas o punto y coma; la cantidad al inicio es opcional). */
function svArticulos(txt) {
  return String(txt || '').split(/[\n;]+/).map(x => x.trim()).filter(Boolean).slice(0, 40).map(x => { const m = x.match(/^(\d+(?:[.,]\d+)?)\s*[x×]?\s+(.+)$/i); return m ? { cantidad: +m[1].replace(',', '.'), articulo: m[2].trim().slice(0, 120) } : { cantidad: null, articulo: x.slice(0, 120) }; });
}

function agregarServicio(ridPreset, subPreset) {
  if (!exige('planificar')) return;
  const rutas = S.rutas.filter(r => SV_ABIERTAS.includes(r.estado)).sort((a, b) => (b.fecha || '').localeCompare(a.fecha || '') || a.codigo.localeCompare(b.codigo));
  if (!rutas.length) return toast('No hay viajes abiertos: genera o publica las rutas primero');
  const cliTxt = k => k ? `${k.codigo} · ${k.nombre}` : '';
  modal(`<h2 style="margin-bottom:4px">Parada sin factura</h2><p class="mini" style="margin-top:0">Servicio técnico, recogida de una orden de compra en un proveedor o retiro de mercancía de un pedido anterior. El conductor la ve en su app como una parada más y la cierra con firma y fotos.</p>
    <div class="grid g2" style="gap:10px">
      <label class="mini" style="grid-column:1/-1">Tipo de parada *<select id="sv-sub" style="width:100%">${Object.entries(SV_SUB).map(([k, x]) => `<option value="${k}">${x.ic} ${x.t}</option>`).join('')}</select></label>
      <label class="mini" style="grid-column:1/-1">Viaje *<select id="sv-r" style="width:100%">${rutas.map(r => `<option value="${r.id}">${esc(r.codigo)} · ${esc(fmtFecha(r.fecha || ''))} · ${esc((veh(r.vehiculo_id) || {}).placa || '')} · ${esc(r.conductor || 'sin conductor')} · ${esc(r.estado)}</option>`).join('')}</select></label>
      <div id="sv-sug" class="mini" style="grid-column:1/-1"><a href="#" id="sv-sug-b">Sugerir el mejor camión para esta parada</a></div>
      <div id="sv-aviso" class="mini" style="grid-column:1/-1"></div>
      <div data-sv="servicio retiro" style="grid-column:1/-1"><label class="mini">Cliente * <span id="sv-cn"></span><input id="sv-cli" list="sv-cli-l" placeholder="Código o nombre" autocomplete="off" style="width:100%"><datalist id="sv-cli-l">${S.clientes.slice(0, 4000).map(k => `<option value="${esc(cliTxt(k))}">`).join('')}</datalist></label></div>
      <label class="mini" data-sv="recogida" style="grid-column:1/-1">Orden de compra por recoger * <span class="note">(pendientes en Zoho cuyo proveedor tiene ubicación)</span><select id="sv-ocsel" style="width:100%"></select></label>
      <label class="mini" data-sv="recogida">Proveedor *<input id="sv-prov" maxlength="100" style="width:100%" placeholder="Ej.: Importadora Wong (fiambreras)"></label>
      <label class="mini" data-sv="recogida">Orden de compra *<input id="sv-oc" maxlength="40" style="width:100%;font-family:var(--mono)" placeholder="PO-00123"></label>
      <label class="mini" data-sv="retiro" style="grid-column:1/-1">Nota de crédito * <span class="note">(creada en Zoho para este cliente)</span><select id="sv-nc" style="width:100%"><option value="">Elige primero el cliente</option></select><span id="sv-nc-msg" class="mini"></span></label>
      <label class="mini" data-sv="retiro" style="grid-column:1/-1">Factura original del pedido<input id="sv-fac" list="sv-fac-l" maxlength="40" style="width:100%;font-family:var(--mono)" placeholder="Se llena con la nota de crédito"><datalist id="sv-fac-l"></datalist></label>
      <label class="mini" data-sv="servicio retiro" style="grid-column:1/-1" id="sv-dirs-w" hidden>Direcciones conocidas del cliente<select id="sv-dirs" style="width:100%"></select></label>
      <label class="mini" style="grid-column:1/-1"><span id="sv-dir-l">Dirección *</span> <span class="note">(o pega la ubicación de Google Maps: latitud, longitud o enlace)</span><input id="sv-dir" maxlength="250" style="width:100%"></label>
      <label class="mini" data-sv="recogida retiro" style="grid-column:1/-1"><span id="sv-art-l">Qué se recoge</span> * <span class="note">(una línea por artículo; la cantidad primero: «20 Fiambrera 32 oz»)</span><textarea id="sv-art" rows="3" maxlength="1500" style="width:100%"></textarea></label>
      <label class="mini" data-sv="servicio">Servicio *<select id="sv-tipo" style="width:100%">${SV_TIPOS.map(t => `<option>${t}</option>`).join('')}</select></label>
      <label class="mini">Tiempo estimado (min) *<input id="sv-min" type="number" min="5" max="480" step="5" value="30" style="width:100%"></label>
      <label class="mini" data-sv="servicio">Técnico (si va en el camión)<input id="sv-tec" maxlength="60" style="width:100%" placeholder="Opcional"></label>
      <label class="mini"><input type="checkbox" id="sv-urg"> Urgente (va primero que lo no urgente)</label>
      <label class="mini" style="grid-column:1/-1">Detalle para el conductor<input id="sv-det" maxlength="250" style="width:100%" placeholder="Ej.: preguntar por Sr. Chen en el depósito de atrás · llevar la OC impresa"></label>
    </div><div class="form-err" id="sv-err" hidden></div>
    <div class="row" style="justify-content:flex-end;margin-top:14px"><button class="btn sec" onclick="closeModal()">Cancelar</button><button class="btn" id="sv-ok">Agregar al viaje</button></div>`);
  if (ridPreset && rutas.some(r => r.id === ridPreset)) $('sv-r').value = ridPreset;
  if (subPreset && SV_SUB[subPreset]) $('sv-sub').value = subPreset;
  const sub = () => $('sv-sub').value;
  const verSub = () => { const k = sub(); document.querySelectorAll('[data-sv]').forEach(el => { el.style.display = el.dataset.sv.split(' ').includes(k) ? '' : 'none'; });
    $('sv-dir-l').textContent = k === 'recogida' ? 'Dirección del proveedor *' : k === 'retiro' ? 'Dirección donde se retira *' : 'Dirección del servicio *';
    $('sv-art-l').textContent = k === 'recogida' ? 'Qué se recoge (según la orden de compra)' : 'Qué se retira y cantidades';
    if (!$('sv-min').dataset.tocado) $('sv-min').value = SV_SUB[k].min; };
  $('sv-sub').onchange = verSub; $('sv-min').oninput = () => { $('sv-min').dataset.tocado = '1'; }; verSub();
  const aviso = () => { const r = rutas.find(x => x.id === $('sv-r').value); $('sv-aviso').innerHTML = ['liberada', 'en_ruta'].includes(r.estado) ? '<span class="pill p-warn">El viaje ya fue liberado</span> La parada se agrega al final; el conductor la verá al actualizar su app.' : r.estado === 'simulada' ? '<span class="pill p-warn">Propuesta sin aprobar</span> Si vuelves a generar la propuesta, esta parada se pierde: agrégala después de aprobar.' : 'La parada se ordena con las entregas y se recalculan horas y kilómetros.'; };
  $('sv-r').onchange = aviso; aviso();
  const cliSel = () => { const v = $('sv-cli').value.trim(); return S.clientes.find(k => cliTxt(k) === v) || S.clientes.find(k => k.codigo === v) || null; };
  $('sv-cli').oninput = () => { const k = cliSel(); $('sv-cn').innerHTML = k ? `<span class="pill p-ok nodot">${esc(k.nombre)}</span>${k.lat == null ? ' <span class="pill p-warn nodot">sin coordenadas</span>' : ''}` : '';
    if (k && !$('sv-dir').value.trim()) $('sv-dir').value = k.direccion || '';
    $('sv-fac-l').innerHTML = k ? S.pedidos.filter(p => p.cliente_id === k.id && p.numero_factura).sort((a, b) => String(b.fecha || '').localeCompare(String(a.fecha || ''))).slice(0, 30).map(p => `<option value="${esc(p.numero_factura)}">${esc(fmtFecha(p.fecha || ''))} · B/. ${fmt(p.valor)}</option>`).join('') : ''; };
  /* 8-dic-2026 (Miguel): a) direcciones de entrega conocidas del cliente (con sus coordenadas); b) recogida = orden de compra
     pendiente de Zoho cuyo proveedor tiene ubicación; c) retiro = nota de crédito creada en Zoho para ese cliente. */
  let fijo = null;                                   // {dir, lat, lng}: coordenadas ya conocidas para la dirección elegida
  let compraSel = null, ncSel = null, ncCli = null, dirsCli = null;
  const cargaDirs = async k => { if (!k || dirsCli === k.id) return; dirsCli = k.id; $('sv-dirs-w').hidden = true;
    let L = []; try { L = (await DB.all('cliente_direcciones', { cliente_id: k.id })).filter(d => d.direccion); } catch (e) { }
    if (dirsCli !== k.id || !L.length) return;
    $('sv-dirs').innerHTML = '<option value="">Elegir una dirección conocida…</option>' + L.map((d, i) => `<option value="${i}">${esc(String(d.direccion).slice(0, 110))}${d.lat == null ? ' · sin coordenadas' : ''}</option>`).join('');
    $('sv-dirs-w').hidden = !['servicio', 'retiro'].includes(sub()); $('sv-dirs-w').style.display = $('sv-dirs-w').hidden ? 'none' : '';
    $('sv-dirs').onchange = () => { const d = L[+$('sv-dirs').value]; if (!d) return; $('sv-dir').value = d.direccion; fijo = d.lat != null ? { dir: d.direccion, lat: +d.lat, lng: +d.lng } : null; };
    if (!$('sv-dir').value.trim() && L.length === 1) { $('sv-dirs').value = '0'; $('sv-dirs').onchange(); } };
  const cargaNC = async k => { if (!k || sub() !== 'retiro' || ncCli === k.id) return; ncCli = k.id; ncSel = null; $('sv-nc').innerHTML = '<option value="">Buscando en Zoho…</option>'; $('sv-nc-msg').textContent = '';
    try { const r = await DB.fn('consulta', { accion: 'notas_credito', cliente_id: k.id }); if (ncCli !== k.id) return; const N = r.notas || [];
      $('sv-nc').innerHTML = N.length ? '<option value="">Elige la nota de crédito…</option>' + N.map(n => `<option value="${esc(n.id)}">${esc(n.numero)} · ${esc(fmtFecha(n.fecha || ''))} · $${fmt(n.total)}${n.factura ? ' · factura ' + esc(n.factura) : ''}</option>`).join('') : '<option value="">Este cliente no tiene notas de crédito en Zoho</option>';
      $('sv-nc-msg').textContent = N.length ? '' : (r.aviso || 'Crea primero la nota de crédito en Zoho: sin ella no se puede programar el retiro.');
    } catch (e) { ncCli = null; $('sv-nc').innerHTML = '<option value="">No se pudo consultar Zoho</option>'; $('sv-nc-msg').textContent = 'Zoho no respondió: ' + (e.message || e); } };
  $('sv-nc').onchange = async () => { ncSel = null; const id = $('sv-nc').value; if (!id) return; $('sv-nc-msg').textContent = 'Leyendo la nota de crédito…';
    try { const n = await DB.fn('consulta', { accion: 'nota_credito', id }); if ($('sv-nc').value !== id) return; ncSel = n; if (n.factura) $('sv-fac').value = n.factura;
      $('sv-art').value = (n.lineas || []).map(l => `${l.cantidad} ${l.sku ? l.sku + ' ' : ''}${l.articulo}`).join('\n'); $('sv-nc-msg').textContent = `${n.numero} · ${(n.lineas || []).length} artículo(s)`;
    } catch (e) { $('sv-nc-msg').textContent = 'No se pudo leer la nota de crédito: ' + (e.message || e); } };
  { const pv = id => (S.proveedores || []).find(x => x.id === id) || {}; const C = (S.compras || []).filter(c => c.estado === 'pendiente' && pv(c.proveedor_id).lat != null).sort((a, b) => String(a.fecha_entrega || '').localeCompare(String(b.fecha_entrega || '')) || String(a.numero).localeCompare(String(b.numero)));
    const sinU = (S.compras || []).filter(c => c.estado === 'pendiente' && pv(c.proveedor_id).lat == null).length;
    $('sv-ocsel').innerHTML = `<option value="">${C.length ? 'Elige la orden de compra…' : 'No hay órdenes de compra pendientes con ubicación'}</option>` + C.map(c => `<option value="${c.id}">${esc(c.numero)} · ${esc(c.proveedor || pv(c.proveedor_id).nombre || '')}${c.fecha_entrega ? ' · entrega ' + esc(fmtFecha(c.fecha_entrega)) : ''}</option>`).join('') + '<option value="__otra">Otra orden que no está en la lista (escribir a mano)</option>' + (sinU ? `<option disabled>${sinU} pendiente(s) sin ubicación del proveedor: fíjala en «Órdenes de compra por recoger»</option>` : '');
    const manual = on => ['sv-prov', 'sv-oc'].forEach(id => { $(id).readOnly = !on; $(id).style.background = on ? '' : '#F1F5F9'; });
    $('sv-ocsel').onchange = () => { const v = $('sv-ocsel').value; compraSel = C.find(c => c.id === v) || null; fijo = null;
      if (compraSel) { const p = pv(compraSel.proveedor_id); $('sv-prov').value = compraSel.proveedor || p.nombre || ''; $('sv-oc').value = compraSel.numero; $('sv-dir').value = p.direccion || `${p.lat}, ${p.lng}`; fijo = { dir: $('sv-dir').value, lat: +p.lat, lng: +p.lng };
        $('sv-art').value = (compraSel.lineas || []).map(l => `${l.cantidad} ${l.articulo || l.sku}`).join('\n'); manual(false); }
      else { manual(v === '__otra'); if (v !== '__otra') { $('sv-prov').value = ''; $('sv-oc').value = ''; } } };
    manual(false); }
  /* 8-dic (Miguel): sugerencia de camión = el viaje abierto del mismo día que menos se desvía al insertar la parada. Es solo una
     sugerencia: el viaje se puede elegir a mano. */
  let sugTxt = '';
  const coordsRapidas = () => { const dir = $('sv-dir').value.trim(); if (fijo && fijo.dir === dir) return fijo; const g = dir && typeof excParseUbic === 'function' ? excParseUbic(dir) : null; if (g && !g.fuera) return g; const c = sub() === 'recogida' ? null : cliSel(); if (c && c.lat != null && (!dir || dir === (c.direccion || ''))) return { lat: +c.lat, lng: +c.lng }; return null; };
  const pintaSug = pt => { const dia = rutas.find(x => x.id === $('sv-r').value).fecha; const cand = rutas.filter(x => x.fecha === dia); const { best, todos } = sugerirViaje({ lat: +pt.lat, lng: +pt.lng }, cand); if (!best) return;
    const ya = best.r.id === $('sv-r').value; const act = todos.find(o => o.r.id === $('sv-r').value);
    $('sv-sug').innerHTML = `<span class="pill p-ok nodot">Sugerido</span> <b>${esc(best.r.codigo)}</b> · ${esc((veh(best.r.vehiculo_id) || {}).placa || '')} · ${esc(best.r.conductor || '')}: desvío de ${f1(best.km)} km${ya ? ' · es el viaje elegido' : ` (el elegido, ${esc(act.r.codigo)}, se desvía ${f1(act.km)} km) <button class="btn sm sec" id="sv-sug-usar" type="button">Usar ${esc(best.r.codigo)}</button>`}${todos.length > 1 ? `<div class="mini">${todos.slice().sort((a, b) => a.km - b.km).map(o => `${esc(o.r.codigo)} +${f1(o.km)} km`).join(' · ')}</div>` : ''}`;
    const u = $('sv-sug-usar'); if (u) u.onclick = () => { $('sv-r').value = best.r.id; aviso(); pintaSug(pt); }; };
  let ultPt = null; const sugRapida = () => { const pt = coordsRapidas(); if (pt) { ultPt = pt; pintaSug(pt); } };
  const sugBuscar = async e => { if (e) e.preventDefault(); let pt = coordsRapidas(); const dir = $('sv-dir').value.trim();
    if (!pt && dir.length >= 5) { $('sv-sug').textContent = 'Buscando la ubicación…'; const c = sub() === 'recogida' ? null : cliSel(); try { const g = await DB.fn('consulta', { accion: 'geocodificar_texto', nombre: c ? c.nombre : $('sv-prov').value, direccion: dir }); if (g && g.ok) { pt = { lat: g.lat, lng: g.lng }; fijo = { dir, lat: g.lat, lng: g.lng }; } } catch (er) { } }
    if (pt) { ultPt = pt; pintaSug(pt); } else { $('sv-sug').innerHTML = 'Para sugerir el camión hace falta la ubicación: elige una dirección conocida, escribe la dirección o pega la ubicación de Google Maps. <a href="#" id="sv-sug-b">Reintentar</a>'; $('sv-sug-b').onclick = sugBuscar; } };
  $('sv-sug-b').onclick = sugBuscar; $('sv-dir').addEventListener('change', () => sugBuscar());
  $('sv-r').addEventListener('change', () => { if (ultPt) pintaSug(ultPt); });
  $('sv-dirs').addEventListener('change', () => setTimeout(sugRapida, 0)); $('sv-ocsel').addEventListener('change', sugRapida);
  $('sv-cli').addEventListener('input', () => { const k = cliSel(); if (k) { cargaDirs(k); cargaNC(k); setTimeout(sugRapida, 50); } });
  $('sv-sub').addEventListener('change', () => { const k = cliSel(); if (k) cargaNC(k); if ($('sv-dirs').options.length > 1) { $('sv-dirs-w').hidden = !['servicio', 'retiro'].includes(sub()); $('sv-dirs-w').style.display = $('sv-dirs-w').hidden ? 'none' : ''; } });
  $('sv-ok').onclick = async () => {
    document.querySelectorAll('.campo-error').forEach(x => x.classList.remove('campo-error'));
    const k = sub(); const r = rutas.find(x => x.id === $('sv-r').value);
    const c = k === 'recogida' ? null : cliSel(); if (k !== 'recogida' && !c) return formError('sv-err', 'Elige el cliente de la lista.', 'sv-cli');
    const prov = $('sv-prov').value.trim(), oc = $('sv-oc').value.trim().toUpperCase(), fac = $('sv-fac').value.trim().toUpperCase();
    if (k === 'recogida' && !$('sv-ocsel').value) return formError('sv-err', 'Elige la orden de compra por recoger.', 'sv-ocsel');
    if (k === 'recogida' && prov.length < 3) return formError('sv-err', 'Escribe el nombre del proveedor.', 'sv-prov');
    if (k === 'recogida' && oc.length < 2) return formError('sv-err', 'Escribe el número de la orden de compra: el proveedor no despacha sin ella.', 'sv-oc');
    if (k === 'retiro' && !ncSel) return formError('sv-err', 'Elige la nota de crédito de Zoho: el retiro se programa contra una nota de crédito ya creada.', 'sv-nc');
    const dir = $('sv-dir').value.trim(); if (dir.length < 5) return formError('sv-err', 'Escribe la dirección.', 'sv-dir');
    const arts = k === 'servicio' ? [] : svArticulos($('sv-art').value); if (k !== 'servicio' && !arts.length) return formError('sv-err', k === 'recogida' ? 'Escribe qué se recoge.' : 'Escribe qué se retira y cuánto.', 'sv-art');
    const min = Math.round(+$('sv-min').value); if (!(min >= 5 && min <= 480)) return formError('sv-err', 'El tiempo estimado va de 5 a 480 minutos.', 'sv-min');
    $('sv-ok').disabled = true;
    // Coordenadas, en este orden: 1) dirección conocida elegida (cliente u orden de compra); 2) ubicación pegada (lat, lng o enlace);
    // 3) la del cliente si la dirección es la suya; 4) Google (el mismo buscador de las direcciones de Zoho); 5) OpenStreetMap.
    let lat = null, lng = null, aprox = false;
    if (fijo && fijo.dir === dir) { lat = fijo.lat; lng = fijo.lng; }
    if (lat == null) { const g = typeof excParseUbic === 'function' ? excParseUbic(dir) : null; if (g && !g.fuera) { lat = g.lat; lng = g.lng; } }
    if (lat == null && c && c.lat != null && dir === (c.direccion || '')) { lat = c.lat; lng = c.lng; }
    if (lat == null) { try { const g = await DB.fn('consulta', { accion: 'geocodificar_texto', nombre: c ? c.nombre : prov, direccion: dir }); if (g && g.ok) { lat = g.lat; lng = g.lng; aprox = g.estado === 'aproximada'; } } catch (e) { } }
    if (lat == null) { try { const g = await GEO.geocode(dir + ', Panamá'); if (g) { lat = g.lat; lng = g.lng; aprox = true; } } catch (e) { } }
    if (lat == null) { $('sv-ok').disabled = false; return formError('sv-err', 'No se encontró esa dirección en el mapa. Pega en el campo Dirección la ubicación de Google Maps (latitud, longitud o el enlace) y vuelve a pulsar «Agregar al viaje».', 'sv-dir'); }
    const tipo = $('sv-tipo').value, tec = $('sv-tec').value.trim(), det = $('sv-det').value.trim(), urg = $('sv-urg').checked;
    const artTxt = arts.map(a => `${a.cantidad != null ? a.cantidad + ' ' : ''}${a.articulo}`).join('; ');
    const notas = k === 'recogida' ? `📦 Recoger OC ${oc} en ${prov}${urg ? ' · URGENTE' : ''} · ${artTxt}${det ? ' · ' + det : ''} · Dirección: ${dir}`
      : k === 'retiro' ? `↩ Retirar mercancía · nota de crédito ${ncSel.numero}${fac ? ' · factura ' + fac : ''}${urg ? ' · URGENTE' : ''} · ${artTxt}${det ? ' · ' + det : ''} · Dirección: ${dir}`
      : `🔧 ${tipo}${urg ? ' · URGENTE' : ''}${tec ? ' · técnico: ' + tec : ''}${det ? ' · ' + det : ''} · Dirección: ${dir}`;
    const nueva = { id: DB.uuid(), ruta_id: r.id, tipo: 'servicio', subtipo: k, referencia: k === 'recogida' ? oc : k === 'retiro' ? (fac || ncSel.numero) : null, lugar: k === 'recogida' ? prov : null, compra_id: k === 'recogida' && compraSel ? compraSel.id : null,
      detalle: k === 'servicio' ? null : Object.assign({ esperado: arts, direccion: dir }, k === 'retiro' ? { nota_credito: ncSel.numero, zoho_creditnote_id: $('sv-nc').value, factura: fac || null } : {}, k === 'recogida' && compraSel ? { orden_compra: compraSel.numero } : {}),
      cliente_id: c ? c.id : null, pedido_id: null, lat: +lat, lng: +lng, duracion_min: min, estado: 'pendiente', notas, prioridad: urg ? 1 : 0 };
    const quien = k === 'recogida' ? prov : c.nombre; const que = k === 'recogida' ? `Recogida OC ${oc}` : k === 'retiro' ? `Retiro ${ncSel.numero}${fac ? ' (factura ' + fac + ')' : ''}` : tipo;
    try {
      if (editable(r)) {   // se ordena con las entregas
        r._serv = S.paradas.filter(x => x.ruta_id === r.id && x.tipo === 'servicio').concat([nueva]);
        r._ped = S.pedidos.filter(p => p.ruta_id === r.id);
        await secuenciar(r);
        await DB.remove('paradas', { ruta_id: r.id }); await DB.insert('paradas', r._stops.map(s => Object.assign({ ruta_id: r.id }, s)));
        const pub = r.estado !== 'simulada'; const { _ped, _stops, _serv, _km0, _km1, ...row } = r; if (pub) { row.version = (+r.version || 1) + 1; row.cambios = (+r.cambios || 0) + 1; }
        await DB.update('rutas', { id: r.id }, row);
      } else {             // viaje ya liberado o en ruta: al final
        const ps = S.paradas.filter(x => x.ruta_id === r.id); const { prioridad, ...fila } = nueva;
        await DB.insert('paradas', [Object.assign(fila, { secuencia: Math.max(0, ...ps.map(x => +x.secuencia || 0)) + 1, eta: null, km_tramo: null })]);
      }
      await DB.audit('paradas', k === 'servicio' ? 'servicio_agregado' : k + '_agregada', `${r.codigo}: ${que} en ${quien} (${min} min)${artTxt ? ' · ' + artTxt.slice(0, 200) : ''}${tec ? ' · técnico ' + tec : ''}${editable(r) ? '' : ' · agregada al final (viaje ya liberado)'}`, ACTOR, false, r.id);
      if (r.conductor && !editable(r)) await DB.notificar('telegram', r.conductor, 'conductor', `Nueva parada · ${r.codigo}`, `${que} en ${quien}: ${dir}. Actualiza la app.`, 'parada sin factura', r.id);
    } catch (e) { $('sv-ok').disabled = false; return formError('sv-err', 'No se pudo agregar: ' + (e.message || e)); }
    closeModal(); toast(`${SV_SUB[k].ic} ${que} agregada a ${r.codigo}${aprox ? ' · ubicación aproximada: revísala en el mapa' : ''}`); await loadAll(); render();
  };
}
if ($('b-servicio')) $('b-servicio').onclick = () => agregarServicio();

/* ===================== ÓRDENES DE COMPRA POR RECOGER (3-dic-2026) =====================
   Llegan solas de Zoho (proveedores con ruta en el campo «Rutas»). Al planificar el día de su ruta entran como recogida en el
   primer viaje. Aquí se ven las pendientes y las ya planificadas, y se fija la ubicación del proveedor si Zoho no la tiene. */
function renderComprasPlan() {
  const box = $('plan-compras'); if (!box) return;
  // 5-dic-2026: solo las órdenes de las rutas que salen el día elegido (y las que ya van en un viaje de ese día)
  const F = typeof planFecha === 'function' ? planFecha() : hoy(), dia = diaIso(F), porDia = R('rutas_por_dia').activo !== false;
  const ruta = id => S.rutas.find(r => r.id === id) || {};
  const saleF = zc => { const z = zona(zc) || {}; return !!zc && saleDia(z, F); };   // 8-dic: rutas del día elegidas
  const delDia = c => c.estado === 'planificada' ? ruta(c.ruta_id).fecha === F : saleF(c.zona_codigo);
  const todas = (S.compras || []).filter(c => ['pendiente', 'planificada'].includes(c.estado));
  const pv0 = id => (S.proveedores || []).find(x => x.id === id) || {};
  // 8-dic (Miguel): solo se traen las órdenes cuyo proveedor tiene ubicación (las demás no pueden ir en la ruta); se pueden ver y ubicar aparte
  const sinUbT = todas.filter(delDia).filter(c => c.estado !== 'planificada' && pv0(c.proveedor_id).lat == null);
  const C = todas.filter(delDia).filter(c => S.verCompSinUb || !sinUbT.includes(c)).sort((a, b) => (a.fecha_entrega || '').localeCompare(b.fecha_entrega || '') || a.numero.localeCompare(b.numero));
  const otras = todas.filter(c => !delDia(c)); const rutasOtras = [...new Set(otras.map(c => ((zona(c.zona_codigo) || {}).nombre || c.zona_codigo || 'sin ruta').split(' ·')[0]))].join(', ');
  if (!C.length && !sinUbT.length) { box.style.display = 'none'; box.innerHTML = ''; return; }
  box.style.display = '';
  const pv = id => (S.proveedores || []).find(x => x.id === id) || {};
  const edita = puede('planificar');
  box.innerHTML = `<div class="hd"><div><h2>Órdenes de compra por recoger · ${esc(fechaLarga(F))}</h2><div class="sub">Solo las de las rutas que salen este día. Vienen de Zoho: proveedores con ruta en el campo «Rutas». Al generar la propuesta del día de su ruta entran solas como parada de recogida (desde su fecha de entrega). Sin ruta en el proveedor no entran.${otras.length ? ` <b>${otras.length} ${otras.length === 1 ? 'orden' : 'órdenes'} de otras rutas (${esc(rutasOtras)})</b> esperan el día de su ruta.` : ''}</div></div><span class="pill p-info nodot">${C.filter(c => c.estado === 'pendiente').length} pendientes · ${C.filter(c => c.estado === 'planificada').length} en viaje</span></div>
    <div class="tw"><table><thead><tr><th>Orden</th><th>Proveedor</th><th>Ruta</th><th>Entrega</th><th>Qué se recoge</th><th>Estado</th><th></th></tr></thead><tbody>${C.map(c => { const p = pv(c.proveedor_id); const r = ruta(c.ruta_id); const sinUb = p.lat == null;
      const est = c.estado === 'planificada' ? `<span class="pill p-ok nodot">En ${esc(r.codigo || 'viaje')}</span>` : c.fecha_entrega && c.fecha_entrega > F ? `<span class="pill p-mut nodot">Desde el ${esc(fmtFecha(c.fecha_entrega))}</span>` : `<span class="pill p-warn nodot">Pendiente</span>`;
      return `<tr><td class="code"><b>${esc(c.numero)}</b></td><td>${esc(c.proveedor || p.nombre || '')}${sinUb ? '<br><span class="pill p-crit nodot">sin ubicación</span>' : `<br><span class="mini">${esc(String(p.direccion || '').slice(0, 60))}</span>`}</td><td>${esc((zona(c.zona_codigo).nombre || c.zona_codigo || '').split(' ·')[0])}</td><td>${esc(fmtFecha(c.fecha_entrega || '—'))}</td><td class="mini">${(c.lineas || []).slice(0, 3).map(l => `${esc(String(l.cantidad))} ${esc(l.articulo || l.sku)}`).join('<br>')}${(c.lineas || []).length > 3 ? `<br>+${c.lineas.length - 3} más` : ''}</td><td>${est}</td><td>${edita && c.proveedor_id ? `<button class="btn xs sec" data-provubic="${c.proveedor_id}">${sinUb ? 'Fijar ubicación' : 'Ubicación'}</button>` : ''}</td></tr>`; }).join('')}</tbody></table></div>`;
  box.querySelectorAll('[data-provubic]').forEach(b => b.onclick = () => ubicarProveedor(b.dataset.provubic));
  if (sinUbT.length) { const d = document.createElement('div'); d.className = 'mini'; d.style.marginTop = '8px'; d.innerHTML = `${sinUbT.length} ${sinUbT.length === 1 ? 'orden' : 'órdenes'} sin ubicación del proveedor no ${sinUbT.length === 1 ? 'entra' : 'entran'} en la propuesta. <a href="#" id="cp-sinub">${S.verCompSinUb ? 'Ocultarlas' : 'Verlas y fijar la ubicación'}</a>`; box.appendChild(d); $('cp-sinub').onclick = e => { e.preventDefault(); S.verCompSinUb = !S.verCompSinUb; renderComprasPlan(); }; }
}
function ubicarProveedor(id) {
  const p = (S.proveedores || []).find(x => x.id === id); if (!p || !exige('planificar')) return;
  modal(`<h2>Ubicación de ${esc(p.nombre)}</h2><p class="mini" style="margin-top:0">Para que sus órdenes de compra entren en la ruta hace falta saber dónde se recogen. Pega la ubicación de Google Maps (latitud, longitud o enlace) o escribe la dirección.</p>
    <label class="f">Dirección<input id="pu-dir" value="${esc(p.direccion || '')}" maxlength="250"></label>
    <label class="f" style="margin-top:8px">Ubicación (latitud, longitud o enlace de Google Maps)<input id="pu-geo" value="${p.lat != null ? p.lat + ', ' + p.lng : ''}"></label>
    <div class="form-err" id="pu-err" hidden></div>
    <div class="row" style="justify-content:flex-end;margin-top:12px"><button class="btn sec" onclick="closeModal()">Cancelar</button><button class="btn" id="pu-ok">Guardar</button></div>`);
  $('pu-ok').onclick = async () => {
    const dir = $('pu-dir').value.trim(); const txt = $('pu-geo').value.trim();
    let g = txt && typeof excParseUbic === 'function' ? excParseUbic(txt) : null;
    if (txt && (!g || g.fuera)) return formError('pu-err', g && g.fuera ? 'Esa ubicación queda fuera de Panamá.' : 'No se entiende la ubicación: pega «8.98, -79.52» o el enlace de Google Maps.', 'pu-geo');
    if (!g && dir) { try { const r = await GEO.geocode(dir + ', Panamá'); if (r) g = { lat: r.lat, lng: r.lng, geo: true }; } catch (e) { } }
    if (!g) return formError('pu-err', 'Sin ubicación: pega la de Google Maps o escribe una dirección más precisa.', 'pu-geo');
    const patch = { direccion: dir || p.direccion, lat: g.lat, lng: g.lng, geo_estado: g.geo ? 'aproximada' : 'manual', geo_fuente: g.geo ? 'geocodificador' : 'manual', geo_detalle: `Fijada por ${ACTOR}`, updated_at: new Date().toISOString() };
    try { await DB.update('proveedores', { id }, patch); await DB.audit('proveedores', 'ubicacion', `${p.nombre}: ${g.lat.toFixed(5)}, ${g.lng.toFixed(5)}${g.geo ? ' (desde la dirección)' : ''}`, ACTOR, false, id); }
    catch (e) { return formError('pu-err', 'No se pudo guardar: ' + (e.message || e)); }
    closeModal(); toast(`${p.nombre}: ubicación guardada. Sus órdenes entran en la próxima propuesta.`); await loadAll(); render();
  };
}
