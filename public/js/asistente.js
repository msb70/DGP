/* DGP · Asistente «Árbol» (8-dic-2026): chatbot de la Torre de Control con Gemini (Edge Function «asistente»).
   Solo responde sobre el sistema y sus datos, con los permisos del usuario conectado. El árbol del logo se dibuja en 3D
   (capas apiladas en profundidad con CSS 3D) y se mueve: flota, gira y «piensa» mientras espera la respuesta. */
(function () {
  const ARBOL = 'img/arbol-192.png';
  const CAPAS = 9;   // grosor del árbol 3D
  const SUGERENCIAS = [
    '¿Qué paquetes tienen problemas hoy?',
    '¿Cuántos clientes le faltan a cada camión?',
    'Si envío 5 cajas a un cliente, ¿en qué camión, ruta y chofer va?',
    '¿Cómo funciona diferir un paquete?',
  ];
  const H = []; let abierto = false, ocupado = false;
  /* 10-dic-2026: el botón se puede minimizar a una pestaña pegada al borde derecho para dejar espacio de trabajo.
     La preferencia queda guardada en este navegador. */
  const K_MIN = 'dgp_asistente_min';
  let minimo = (() => { try { return localStorage.getItem(K_MIN) === '1'; } catch (x) { return false; } })();
  const e = t => String(t ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  /* Markdown mínimo y seguro: se escapa todo y luego se dan formato a **negritas**, `código`, listas y tablas simples. */
  function md(t) {
    const L = e(t).split('\n'); let html = '', lista = false, tabla = [];
    const inl = s => s.replace(/\*\*(.+?)\*\*/g, '<b>$1</b>').replace(/`([^`]+)`/g, '<code>$1</code>');
    const cierraTabla = () => { if (!tabla.length) return; const filas = tabla.filter(r => !/^\s*\|?\s*:?-{2,}/.test(r)).map(r => r.replace(/^\s*\||\|\s*$/g, '').split('|').map(c => inl(c.trim())));
      html += '<div class="as-tw"><table>' + filas.map((f, i) => '<tr>' + f.map(c => i ? `<td>${c}</td>` : `<th>${c}</th>`).join('') + '</tr>').join('') + '</table></div>'; tabla = []; };
    for (const l of L) {
      if (/^\s*\|.*\|\s*$/.test(l)) { if (lista) { html += '</ul>'; lista = false; } tabla.push(l); continue; } cierraTabla();
      const m = l.match(/^\s*(?:[-*•]|\d+\.)\s+(.*)$/);
      if (m) { if (!lista) { html += '<ul>'; lista = true; } html += `<li>${inl(m[1])}</li>`; continue; }
      if (lista) { html += '</ul>'; lista = false; }
      const hh = l.match(/^#{1,4}\s+(.*)$/); html += hh ? `<p><b>${inl(hh[1])}</b></p>` : l.trim() ? `<p>${inl(l)}</p>` : '';
    }
    cierraTabla(); if (lista) html += '</ul>'; return html;
  }
  const arbol3d = (cls) => `<div class="as-arbol ${cls || ''}" aria-hidden="true"><div class="as-gira">${Array.from({ length: CAPAS }, (_, i) =>
    `<img src="${ARBOL}" alt="" style="transform:translateZ(${(CAPAS / 2 - i) * 1.4}px);filter:brightness(${i === 0 ? 1 : Math.max(.45, .85 - i * .04)})">`).join('')}</div><div class="as-sombra"></div></div>`;

  function montar() {
    if (document.getElementById('as-fab')) return;
    const fab = document.createElement('button'); fab.id = 'as-fab'; fab.type = 'button'; fab.title = 'Asistente DGP'; fab.setAttribute('aria-label', 'Abrir el asistente DGP');
    fab.innerHTML = arbol3d() + '<span class="as-fab-txt">Pregúntame</span>';
    const pan = document.createElement('section'); pan.id = 'as-panel'; pan.setAttribute('role', 'dialog'); pan.setAttribute('aria-label', 'Asistente DGP'); pan.hidden = true;
    pan.innerHTML = `<header class="as-hd">${arbol3d('as-mini')}<div><b>Árbol · Asistente DGP</b><small>Responde sobre el sistema y sus datos</small></div>
        <button type="button" class="as-x" id="as-tam"></button><button type="button" class="as-x" id="as-nuevo" title="Nueva conversación">↺</button><button type="button" class="as-x" id="as-cerrar" title="Cerrar">✕</button></header>
      <div class="as-msgs" id="as-msgs" aria-live="polite"></div>
      <form class="as-form" id="as-form"><textarea id="as-in" rows="1" maxlength="1500" placeholder="Pregunta sobre pedidos, rutas, camiones, choferes…"></textarea><button class="as-env" id="as-env" type="submit" aria-label="Enviar">➤</button></form>`;
    const min = document.createElement('button'); min.id = 'as-min'; min.type = 'button'; min.title = 'Minimizar el botón del asistente'; min.setAttribute('aria-label', 'Minimizar el botón del asistente'); min.textContent = '–';
    document.body.append(fab, min, pan);
    fab.onclick = () => alternar(!abierto);
    min.onclick = ev => { ev.stopPropagation(); minimizar(true); };
    pan.querySelector('#as-tam').onclick = () => minimizar(!minimo);
    minimizar(minimo);
    pan.querySelector('#as-cerrar').onclick = () => alternar(false);
    pan.querySelector('#as-nuevo').onclick = () => { H.length = 0; pintar(); };
    pan.querySelector('#as-form').onsubmit = ev => { ev.preventDefault(); enviar(); };
    const ta = pan.querySelector('#as-in');
    ta.addEventListener('keydown', ev => { if (ev.key === 'Enter' && !ev.shiftKey) { ev.preventDefault(); enviar(); } if (ev.key === 'Escape') alternar(false); });
    ta.addEventListener('input', () => { ta.style.height = 'auto'; ta.style.height = Math.min(120, ta.scrollHeight) + 'px'; });
    pan.addEventListener('click', ev => { const s = ev.target.closest('[data-as-sug]'); if (s) { ta.value = s.dataset.asSug; ta.focus(); } });
    pintar();
  }
  function minimizar(v) {
    minimo = v; try { localStorage.setItem(K_MIN, v ? '1' : '0'); } catch (x) { }
    document.body.classList.toggle('as-minimo', v);
    const fab = document.getElementById('as-fab'); fab.title = v ? 'Asistente DGP (Pregúntame)' : 'Asistente DGP';
    const t = document.getElementById('as-tam'); t.textContent = v ? '⤢' : '–'; t.title = v ? 'Mostrar el botón «Pregúntame» completo' : 'Minimizar el botón «Pregúntame»';
  }
  function alternar(v) { abierto = v; const p = document.getElementById('as-panel'); p.hidden = !v; document.getElementById('as-fab').classList.toggle('on', v); if (v) setTimeout(() => document.getElementById('as-in').focus(), 30); }
  function pintar() {
    const box = document.getElementById('as-msgs'); if (!box) return;
    box.innerHTML = (H.length ? '' : `<div class="as-bienv">${arbol3d('as-grande')}<p>Hola, soy <b>Árbol</b>. Te ayudo con el sistema: dónde va un envío, qué paquetes tienen problemas, cuántos clientes le faltan a un camión o cómo se hace algo.</p>
        <div class="as-sugs">${SUGERENCIAS.map(s => `<button type="button" data-as-sug="${e(s)}">${e(s)}</button>`).join('')}</div></div>`)
      + H.map(m => `<div class="as-m ${m.role === 'user' ? 'yo' : 'bot'}${m.error ? ' err' : ''}">${m.role === 'user' ? `<p>${e(m.content).replace(/\n/g, '<br>')}</p>` : md(m.content)}</div>`).join('')
      + (ocupado ? `<div class="as-m bot as-pensando"><span></span><span></span><span></span></div>` : '');
    box.scrollTop = box.scrollHeight;
    document.getElementById('as-fab').classList.toggle('piensa', ocupado); document.querySelectorAll('#as-panel .as-arbol').forEach(a => a.classList.toggle('piensa', ocupado));
  }
  async function enviar() {
    const ta = document.getElementById('as-in'); const q = ta.value.trim(); if (!q || ocupado) return;
    ta.value = ''; ta.style.height = 'auto'; H.push({ role: 'user', content: q }); ocupado = true; pintar();
    try {
      if (!window.DB || DB.getMode() !== 'supabase') throw new Error('El asistente necesita la conexión a Supabase (inicia sesión).');
      // 8-dic: el servidor corta a los 50 s; aquí a los 60 s por si la red se queda colgada
      const r = await Promise.race([DB.fn('asistente', { mensajes: H.filter(m => !m.error).map(m => ({ role: m.role, content: m.content })) }),
        new Promise((_, no) => setTimeout(() => no(new Error('el asistente tardó demasiado; intenta de nuevo')), 60000))]);
      H.push({ role: 'assistant', content: (r && r.respuesta) || 'Sin respuesta.' });
    } catch (err) { H.push({ role: 'assistant', content: 'No pude responder: ' + (err.message || err), error: true }); }
    ocupado = false; pintar();
  }
  window.ASISTENTE = { montar, abrir: () => alternar(true), minimizar };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', montar); else montar();
})();
