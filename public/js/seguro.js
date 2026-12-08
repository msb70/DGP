/* DGP · seguridad común del navegador (revisión 8-dic-2026: C1/A1). Se carga antes que el resto de scripts.
   · esc(): escapa texto para HTML (contenido y atributos con comillas dobles o simples).
   · colorOk(): solo colores hexadecimales; cualquier otra cosa (p. ej. «red;background:url(...)» o '"><img…') → color por defecto.
   · urlFoto(): solo fotos propias (data:image, blob:, almacenamiento de Supabase del proyecto).
   · Acciones delegadas: <button data-accion="cerrar"> en lugar de onclick="…". La CSP ya no permite JavaScript en línea
     (script-src 'self' sin 'unsafe-inline'), así que un texto con <img onerror=…> que llegue de Zoho o de un usuario no se ejecuta. */
(function () {
  const MAPA = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;', '`': '&#96;' };
  const esc = s => String(s ?? '').replace(/[&<>"'`]/g, c => MAPA[c]);
  const HEX = /^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{4}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/;
  const colorOk = (c, def = '#64748B') => (typeof c === 'string' && HEX.test(c.trim())) ? c.trim() : def;
  function urlFoto(u) {
    const s = String(u || '').trim(); if (!s) return '';
    if (/^data:image\/(png|jpe?g|webp|gif);base64,[A-Za-z0-9+/=\s]+$/i.test(s) || /^blob:/i.test(s)) return s;
    const base = ((window.DGP_CONFIG || {}).url || '').replace(/\/$/, '');
    if (base && s.startsWith(base + '/storage/v1/')) return s;
    return '';
  }
  window.esc = window.esc || esc;
  window.colorOk = colorOk; window.urlFoto = urlFoto; window.DGP_esc = esc;
  // Acciones delegadas (sustituyen a los onclick en línea de las plantillas)
  const ACCIONES = {
    cerrar: () => { if (typeof window.closeModal === 'function') window.closeModal(); },
    'cerrar-render': () => { if (typeof window.closeModal === 'function') window.closeModal(); if (typeof window.render === 'function') window.render(); },
    recargar: () => location.reload(),
  };
  document.addEventListener('click', e => {
    const el = e.target && e.target.closest ? e.target.closest('[data-accion]') : null; if (!el) return;
    const f = ACCIONES[el.getAttribute('data-accion')]; if (f) { e.preventDefault(); f(); }
  });
  // Antes era un <script> en línea de index.html y conductor.html: usar siempre la versión publicada (limpia la caché de la v1)
  try { if ('serviceWorker' in navigator) navigator.serviceWorker.getRegistrations().then(rs => rs.forEach(r => r.update())).catch(() => { }); } catch (e) { }
  try { if (window.caches) caches.keys().then(ks => ks.filter(k => k === 'dgp-conductor-v1').forEach(k => caches.delete(k))).catch(() => { }); } catch (e) { }
})();
