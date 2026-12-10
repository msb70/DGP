/* DGP · Catálogo → «Encomiendas» (10-dic-2026, Miguel). Ruta 9 = encomiendas: la orden de venta de Zoho trae en «Método de
   entrega» el texto «Empresa de encomienda / Dirección» y el camión lleva el paquete a esa empresa, no al cliente.
   Cada empresa se registra una vez con su ubicación; el disparador tr_pedido_encomienda enlaza los paquetes por el nombre (sin
   tildes ni mayúsculas) y les pone el destino. Una empresa nueva en Zoho se crea sola aquí «sin ubicación»: hay que completarla
   para que sus paquetes salgan de la bandeja de excepciones. */
const encClave = t => String(t || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/ñ/g, 'n').replace(/[^a-z0-9]+/g, ' ').trim();
const encAbiertos = id => S.pedidos.filter(p => p.encomienda_id === id && !p.ruta_id && ['pendiente_validar', 'elegible', 'en_excepcion', 'diferido'].includes(p.estado)).length;
async function encCargar() { try { S.encomiendas = await DB.all('encomiendas', null, 'nombre'); } catch (e) { S.encomiendas = []; } }

async function renderEncomiendasCat() {
  if (!S.encomiendas) { $('cat-table').querySelector('tbody').innerHTML = '<tr><td class="empty">Cargando…</td></tr>'; await encCargar(); if (S.catTab !== 'encomiendas') return; }
  const ed = puede('catalogo.editar'); const L = S.encomiendas.slice().sort((a, b) => (b.activa !== false) - (a.activa !== false) || (a.lat == null) - (b.lat == null) || a.nombre.localeCompare(b.nombre, 'es'));
  const sinUb = L.filter(x => x.activa !== false && (x.lat == null || x.lng == null)).length;
  $('cat-note').innerHTML = `Ruta 9: el camión lleva el paquete a la empresa de encomienda. En Zoho, «Método de entrega» de la orden = <b>Empresa / Dirección</b>.${sinUb ? ` · <b style="color:#B45309">${sinUb} sin ubicación</b>: sus paquetes quedan en excepción` : ''}${ed ? ' · <button class="btn sm" id="enc-nueva">Nueva encomienda</button>' : ''}`;
  $('cat-table').querySelector('thead').innerHTML = '<tr><th>Empresa</th><th>Dirección</th><th>Ubicación</th><th>Teléfono</th><th class="num">Paquetes abiertos</th><th>Estado</th><th></th></tr>';
  $('cat-table').querySelector('tbody').innerHTML = L.map(x => `<tr style="${x.activa === false ? 'opacity:.55' : ''}"><td><b>${esc(x.nombre)}</b><div class="mini">Texto en Zoho: «${esc(x.clave)}»</div></td>
    <td>${esc(x.direccion || '—')}</td>
    <td>${x.lat != null && x.lng != null ? `<span class="code">${(+x.lat).toFixed(5)}, ${(+x.lng).toFixed(5)}</span>` : '<span class="pill p-warn">Sin ubicación</span>'}</td>
    <td>${esc(x.telefono || '')}</td><td class="num">${encAbiertos(x.id)}</td>
    <td>${x.activa === false ? '<span class="pill p-mut">Inactiva</span>' : '<span class="pill p-ok">Activa</span>'}</td>
    <td>${ed ? `<button class="btn sec sm" data-enc-ed="${x.id}">Editar</button>` : ''}</td></tr>`).join('') || '<tr><td colspan="7" class="empty">Aún no hay encomiendas. Se crean solas al sincronizar órdenes de la Ruta 9, o con «Nueva encomienda».</td></tr>';
  $('cat-mas').innerHTML = '';
  document.querySelectorAll('[data-enc-ed]').forEach(b => b.onclick = () => editarEncomienda(b.dataset.encEd));
  const nb = $('enc-nueva'); if (nb) nb.onclick = () => editarEncomienda(null);
}

function editarEncomienda(id) {
  if (!exige('catalogo.editar')) return;
  const nueva = !id; const x = nueva ? { nombre: '', direccion: '', telefono: '', notas: '', activa: true } : (S.encomiendas || []).find(e => e.id === id); if (!x) return;
  modal(`<h2 style="margin-bottom:4px">${nueva ? 'Nueva encomienda' : esc(x.nombre)}</h2>
    <p class="mini" style="margin-top:0">Los paquetes de la Ruta 9 cuyo «Método de entrega» en Zoho empieza con este nombre van a esta empresa. ${nueva ? 'Escribe el nombre tal como lo ponen en Zoho (tildes y mayúsculas no importan).' : 'El nombre visible se puede corregir; el enlace con Zoho sigue siendo «' + esc(x.clave) + '».'}</p>
    <div class="grid g2" style="gap:10px">
      <label class="mini" style="grid-column:1/-1">Empresa de encomienda<input id="en-nombre" value="${esc(x.nombre)}" placeholder="Uno Express" style="width:100%"></label>
      <label class="mini" style="grid-column:1/-1">Dirección<input id="en-dir" value="${esc(x.direccion || '')}" placeholder="Vía España, frente a…" style="width:100%"></label>
      <label class="mini" style="grid-column:1/-1">Ubicación: coordenadas «lat, lng» o enlace de Google Maps<input id="en-ub" value="${x.lat != null && x.lng != null ? `${x.lat}, ${x.lng}` : ''}" placeholder="8.9876, -79.5123  ·  o pega el enlace de Maps" style="width:100%;font-family:var(--mono)"></label>
      <label class="mini">Teléfono<input id="en-tel" value="${esc(x.telefono || '')}" style="width:100%"></label>
      <label class="mini">Estado<select id="en-activa" style="width:100%"><option value="1" ${x.activa !== false ? 'selected' : ''}>Activa</option><option value="0" ${x.activa === false ? 'selected' : ''}>Inactiva</option></select></label>
      <label class="mini" style="grid-column:1/-1">Notas (horario de recepción, a quién entregar…)<input id="en-notas" value="${esc(x.notas || '')}" style="width:100%"></label>
    </div>
    <div class="row" style="justify-content:flex-end;margin-top:14px"><button class="btn sec" data-accion="cerrar">Cancelar</button><button class="btn" id="en-ok">Guardar</button></div>`);
  document.querySelector('#modal [data-accion="cerrar"]').onclick = closeModal;
  $('en-ok').onclick = async () => {
    const nombre = $('en-nombre').value.trim(); if (nombre.length < 2) { toast('Escribe el nombre de la empresa'); return; }
    const ubTxt = $('en-ub').value.trim(); let lat = null, lng = null;
    if (ubTxt) { const u = typeof excParseUbic === 'function' ? excParseUbic(ubTxt) : null; if (!u) { toast('No entiendo la ubicación: pon «lat, lng» o un enlace de Google Maps'); return; } if (u.fuera) { toast('Esa ubicación está fuera de Panamá'); return; } lat = u.lat; lng = u.lng; }
    const row = { nombre: nombre.slice(0, 120), direccion: $('en-dir').value.trim().slice(0, 400) || null, telefono: $('en-tel').value.trim().slice(0, 60) || null, notas: $('en-notas').value.trim().slice(0, 400) || null,
      activa: $('en-activa').value === '1', lat, lng, geo_estado: lat != null ? 'manual' : 'pendiente', updated_at: new Date().toISOString() };
    try {
      if (nueva) { const clave = encClave(nombre); if ((S.encomiendas || []).some(e => e.clave === clave)) { toast('Ya existe una encomienda con ese nombre'); return; } await DB.insert('encomiendas', [Object.assign({ clave }, row)]); }
      else await DB.update('encomiendas', { id: x.id }, row);
      await DB.audit('encomiendas', nueva ? 'crear' : 'editar', `Encomienda ${nombre}${lat != null ? ' con ubicación' : ' sin ubicación'}`, ACTOR, false, x.id || null);
      closeModal(); toast(`Encomienda ${nombre} guardada${lat != null && !nueva && encAbiertos(x.id) ? ': sus paquetes toman la ubicación nueva; valida de nuevo para sacarlos de excepción' : ''}`);
      S.encomiendas = null; await loadAll(); renderEncomiendasCat();
    } catch (e) { toast('No se pudo guardar: ' + (e.message || e)); }
  };
}
