/* Servicios geográficos gratuitos: OSRM (rutas por calle), Nominatim (geocodificación). Sin claves. */
window.GEO = (function () {
  const OSRM = 'https://router.project-osrm.org';
  const NOMINATIM = 'https://nominatim.openstreetmap.org';
  const km = (a, b) => { const R = 6371, dl = (b.lat - a.lat) * Math.PI / 180, dg = (b.lng - a.lng) * Math.PI / 180, x = Math.sin(dl / 2) ** 2 + Math.cos(a.lat * Math.PI / 180) * Math.cos(b.lat * Math.PI / 180) * Math.sin(dg / 2) ** 2; return 2 * R * Math.asin(Math.sqrt(x)); };
  const kmVia = (a, b) => km(a, b) * 1.35; // factor de sinuosidad urbana cuando no hay OSRM
  const metros = (a, b) => km(a, b) * 1000;
  /* Ruta por calle entre puntos ordenados. Devuelve {coords:[[lat,lng]...], legs:[{km,min}], km, min} o null. */
  async function route(points) {
    if (points.length < 2) return null;
    try {
      const c = points.map(p => `${p.lng},${p.lat}`).join(';');
      const r = await fetch(`${OSRM}/route/v1/driving/${c}?overview=full&geometries=geojson&steps=false`, { signal: AbortSignal.timeout(4000) });
      const j = await r.json(); if (j.code !== 'Ok') return null;
      const rt = j.routes[0];
      return { coords: rt.geometry.coordinates.map(([x, y]) => [y, x]), legs: rt.legs.map(l => ({ km: l.distance / 1000, min: l.duration / 60 })), km: rt.distance / 1000, min: rt.duration / 60 };
    } catch (e) { console.warn('OSRM no disponible', e); return null; }
  }
  /* Geocodificar una dirección en Panamá. */
  async function geocode(q) {
    try {
      const r = await fetch(`${NOMINATIM}/search?${new URLSearchParams({ q, format: 'json', limit: 1, countrycodes: 'pa' })}`, { headers: { 'Accept-Language': 'es' }, signal: AbortSignal.timeout(12000) });
      const j = await r.json(); if (!j.length) return null;
      return { lat: +j[0].lat, lng: +j[0].lon, display: j[0].display_name };
    } catch (e) { return null; }
  }
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  /* 15-dic-2026 (Miguel): texto de la dirección limpio para buscar o navegar. Misma regla que la función geo
     (supabase/functions/geo/lib.ts): fuera RUC, horarios, avisos («entregar antes de…», «"Chaleco y bota"») y teléfonos. */
  const RUIDO = /(\b\d{1,2}(:\d{2})?\s*(a\.?\s?m\.?|p\.?\s?m\.?)|\bH\.?\s?E?\.?\s*:|\bH\.?\s?E\.?\s+\d|\b\d{1,2}:\d{2}\s*(a|-|–)\s*\d{1,2}|horario|\blunes\b|\bs[áa]bados?\b|\bdomingos?\b|entregar|para entrega|chaleco|bota de seguridad)/i;
  const CODIGO = /^[\s\dA-Z]*\d[\dA-Z]*(-[\dA-Z]+){1,4}\s*$/;
  const limpio = s => (s == null ? '' : String(s)).replace(/[<>]/g, '').replace(/\s+/g, ' ').trim();
  function limpiarDireccion(direccion) {
    let d = limpio(direccion).replace(/"[^"]*"|“[^”]*”/g, ' ').replace(/\(([^)]*)\)/g, (m, x) => RUIDO.test(x) ? ' ' : m);
    d = d.replace(/\bH\.?\s?E?\.?\s*:\s*[^,]*/gi, ' ').replace(/\+?\d[\d\s-]{6,}\d(?=\s*(,|$))/g, m => /-\d+-/.test(m) || /\s/.test(m.trim()) || m.replace(/\D/g, '').length >= 7 ? ' ' : m);
    const corta = t => { const m = RUIDO.exec(t); return (m ? t.slice(0, m.index) : t).replace(/[\s.;:-]+$/, '').trim(); };
    const tramos = d.split(',').map(t => corta(t.replace(/\s+/g, ' ').trim())).filter(t => t.length > 1 && !CODIGO.test(t));
    return [...new Set(tramos)].join(', ').replace(/\s+([.,])/g, '$1').replace(/\.,/g, ',').trim();
  }
  const limpiarNombre = n => limpio(n).replace(/\((colaborador|cliente)[^)]*\)/gi, '').replace(/\*/g, '')
    .replace(/,?\s*\b(S\.?\s?A\.?|INC\.?|CORP\.?|S\.?\s?DE\.?\s?R\.?\s?L\.?|S\.?\s?R\.?\s?L\.?|LTDA\.?)(?=\s|$|\))/gi, '').replace(/\s+/g, ' ').trim();
  /* Ubicación confirmada: GPS de una entrega, confirmada en la torre, exacta del buscador o fijada a mano. El resto
     (aproximada, dudosa, pendiente, no_encontrada) es solo una referencia del buscador. */
  const confirmada = e => ['validada', 'automatica', 'manual'].includes(e);
  /* Destino del botón «Navegar» (Google Maps). Ubicación confirmada → el punto. Sin confirmar o sin punto → el TEXTO
     «negocio, dirección de la orden, Panamá», para que Google busque el lugar en vez de llevar a un punto que puede estar mal. */
  function destinoNavegar({ nombre, direccion, lat, lng, estado }) {
    const base = 'https://www.google.com/maps/dir/?api=1&destination=';
    if (lat != null && lng != null && confirmada(estado)) return { url: base + `${lat},${lng}`, modo: 'punto' };
    const n = limpiarNombre(nombre), d = limpiarDireccion(direccion);
    const texto = [n && !d.toLowerCase().startsWith(n.toLowerCase()) ? n : '', d].filter(Boolean).join(', ');
    if (!texto) return lat != null && lng != null ? { url: base + `${lat},${lng}`, modo: 'punto' } : null;
    return { url: base + encodeURIComponent(texto + ', Panamá'), modo: 'texto', texto,
      punto: lat != null && lng != null ? `https://www.google.com/maps/search/?api=1&query=${lat},${lng}` : null };
  }
  return { km, kmVia, metros, route, geocode, sleep, limpiarDireccion, limpiarNombre, confirmada, destinoNavegar };
})();
