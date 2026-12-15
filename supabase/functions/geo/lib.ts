// DGP · geo: funciones puras (probadas con deno test en tests/edge).
export const DENTRO_PANAMA = { low: { latitude: 7.0, longitude: -83.1 }, high: { latitude: 9.7, longitude: -77.1 } };
const limpio = (s: unknown) => (s == null ? "" : String(s)).replace(/[<>]/g, "").replace(/\s+/g, " ").trim();
const enPanama = (lat: number, lng: number) => lat >= 7 && lat <= 9.7 && lng >= -83.1 && lng <= -77.1;
// Tipos de Google que indican una zona y no un punto de entrega
const ZONA = new Set(["locality", "sublocality", "sublocality_level_1", "neighborhood", "administrative_area_level_1", "administrative_area_level_2", "administrative_area_level_3", "political", "country", "postal_code", "colloquial_area", "route"]);

// 15-dic-2026: limpia el texto de la dirección antes de buscar. Las direcciones de Zoho traen RUC («1725567-1-691286»),
// horarios («H: 8AM A 5PM», «Lunes a Viernes 8:00 a 4:00pm»), avisos («entregar antes de las 11:00a.m», «"Chaleco y bota"»)
// y teléfonos que confunden al geocodificador. Se quitan los tramos (separados por coma) que son solo eso.
const RUIDO = /(\b\d{1,2}(:\d{2})?\s*(a\.?\s?m\.?|p\.?\s?m\.?)|\bH\.?\s?E?\.?\s*:|\bH\.?\s?E\.?\s+\d|\b\d{1,2}:\d{2}\s*(a|-|–)\s*\d{1,2}|horario|\blunes\b|\bs[áa]bados?\b|\bdomingos?\b|entregar|para entrega|chaleco|bota de seguridad)/i;
const CODIGO = /^[\s\dA-Z]*\d[\dA-Z]*(-[\dA-Z]+){1,4}\s*$/;            // RUC / cédula / NT: 8-NT-1-22299, 155736739-2-2023
export function limpiarDireccion(direccion: string) {
  let d = limpio(direccion).replace(/"[^"]*"|“[^”]*”/g, " ").replace(/\(([^)]*)\)/g, (m, x) => RUIDO.test(x) ? " " : m);
  d = d.replace(/\bH\.?\s?E?\.?\s*:\s*[^,]*/gi, " ").replace(/\+?\d[\d\s-]{6,}\d(?=\s*(,|$))/g, (m) => /-\d+-/.test(m) || /\s/.test(m.trim()) || m.replace(/\D/g, "").length >= 7 ? " " : m);
  // cada tramo se corta donde empieza el ruido («Tumba Muerto … Do It Center Lunes a Viernes 8:00…» → «Tumba Muerto … Do It Center»)
  const corta = (t: string) => { const m = RUIDO.exec(t); return (m ? t.slice(0, m.index) : t).replace(/[\s.;:-]+$/, "").trim(); };
  const tramos = d.split(",").map((t) => corta(t.replace(/\s+/g, " ").trim())).filter((t) => t.length > 1 && !CODIGO.test(t));
  return [...new Set(tramos)].join(", ").replace(/\s+([.,])/g, "$1").replace(/\.,/g, ",").trim();
}
// Nombre del negocio sin forma jurídica ni notas: «Little Caesars Pizza S.A.» → «Little Caesars Pizza»
export function limpiarNombre(nombre: string) {
  return limpio(nombre).replace(/\((colaborador|cliente)[^)]*\)/gi, "").replace(/\*/g, "")
    .replace(/,?\s*\b(S\.?\s?A\.?|INC\.?|CORP\.?|S\.?\s?DE\.?\s?R\.?\s?L\.?|S\.?\s?R\.?\s?L\.?|LTDA\.?)(?=\s|$|\))/gi, "").replace(/\s+/g, " ").trim();
}
// "Nombre, dirección" con el texto limpio
export function consultaPlaces(nombre: string, direccion: string) {
  const n = limpiarNombre(nombre);
  const d = limpiarDireccion(direccion);
  const dir = n && d.toLowerCase().startsWith(n.toLowerCase()) ? d : [n, d].filter(Boolean).join(", ");
  return `${dir}, Panamá`.slice(0, 300);
}
// Resultado que solo ubica una zona (país, provincia, pueblo, barrio, código postal) o una calle sin número: no sirve como
// punto de entrega. 15-dic-2026: se guarda como «dudosa» (va a excepción y a «Direcciones por revisar»), no como «aproximada».
export const esGenerico = (tipos: string[]) => tipos.length > 0 && tipos.every((t) => ZONA.has(t));
export function clasificarPlace(p: any) {
  const lat = Number(p?.location?.latitude), lng = Number(p?.location?.longitude);
  if (!isFinite(lat) || !isFinite(lng) || !enPanama(lat, lng)) return null;
  const tipos: string[] = p.types || [];
  return { lat, lng, estado: esGenerico(tipos) ? "dudosa" : "automatica", fuente: "google_places", detalle: limpio(`${p.displayName?.text || ""} · ${p.formattedAddress || ""}`).slice(0, 300) };
}
export function clasificarGeocoding(g: any, fuente = "google_geocoding") {
  const lat = Number(g?.geometry?.location?.lat), lng = Number(g?.geometry?.location?.lng);
  if (!isFinite(lat) || !isFinite(lng) || !enPanama(lat, lng)) return null;
  const exacta = ["ROOFTOP", "RANGE_INTERPOLATED"].includes(g.geometry?.location_type) && !g.partial_match;
  const tipos: string[] = g.types || []; const zona = esGenerico(tipos);
  return { lat, lng, estado: zona ? "dudosa" : exacta ? "automatica" : "aproximada", fuente, detalle: limpio(g.formatted_address).slice(0, 300) };
}
