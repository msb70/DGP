// DGP · tareas de IA permitidas (B2, 8-dic-2026). Funciones puras: probadas en tests/edge.
// El navegador manda {tarea, datos}; aquí se arman las instrucciones y el mensaje. Ninguna tarea acepta texto libre como instrucción.
const SYS_DIR = `Eres un especialista en direcciones de la República de Panamá para una empresa de distribución. Recibes el nombre de un cliente y su dirección tal como está en el CRM (a veces con referencias como "frente a", "al lado de", "vía", "PH", "local"). Devuelve SOLO un JSON con:
{"direccion_normalizada": "dirección estructurada y completa en una línea", "corregimiento": "", "distrito": "", "provincia": "", "referencia": "referencia útil para el conductor o vacío", "consulta_geocodificacion": "texto corto y preciso para buscar en OpenStreetMap/Nominatim (nombre del negocio + vía o corregimiento + ciudad)", "confianza": 0.0-1.0, "notas": "qué asumiste o qué falta"}. No inventes números de calle. Si la dirección es ambigua, baja la confianza y explica en notas.`;
const txt = (v: unknown, n: number) => String(v ?? "").replace(/[\u0000-\u001f]/g, " ").replace(/\s+/g, " ").trim().slice(0, n);
const num = (v: unknown) => (v === null || v === undefined || v === "" || !Number.isFinite(Number(v))) ? "—" : String(Number(v));
export type Tarea = { system: string; user: string; max_tokens: number } | { error: string };
export function armarTarea(b: any): Tarea {
  if (!b || typeof b !== "object") return { error: "Cuerpo inválido" };
  if (b.tarea === "normalizar_direccion") {
    const d = b.datos || {};
    if (!txt(d.nombre, 200)) return { error: "Falta el nombre del cliente" };
    return { system: SYS_DIR, max_tokens: 900,
      user: `Cliente: ${txt(d.nombre, 200)}\nZona operativa: ${txt(d.zona, 120)}\nDirección en CRM: ${txt(d.direccion, 500) || "(vacía)"}\nCoordenada actual (estado ${txt(d.geo_estado, 30) || "—"}): ${num(d.lat)}, ${num(d.lng)}` };
  }
  return { error: "Tarea de IA desconocida" };
}
