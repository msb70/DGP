// DGP · utilidades comunes de las Edge Functions (8-dic-2026).
// B3: CORS que falla cerrado: solo orígenes de la lista (antes, sin el secreto, caía a "*").
//     ALLOWED_ORIGINS = lista separada por comas (p. ej. https://dgp.vercel.app,https://torre.dgp.com.pa).
//     Sin el secreto se usa el dominio de producción de Vercel (nunca "*").
export const ORIGEN_PRODUCCION = "https://dgp-liard.vercel.app";
export function origenes(): string[] {
  const l = (Deno.env.get("ALLOWED_ORIGINS") || "").split(",").map((s) => s.trim()).filter((s) => s && s !== "*");
  return l.length ? l : [ORIGEN_PRODUCCION];
}
export function cors(req: Request, extraHeaders = "", metodos = "POST, OPTIONS"): Record<string, string> {
  const o = req.headers.get("origin") || "";
  const h: Record<string, string> = { "Vary": "Origin", "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type" + (extraHeaders ? ", " + extraHeaders : ""), "Access-Control-Allow-Methods": metodos };
  if (o && origenes().includes(o)) h["Access-Control-Allow-Origin"] = o;
  return h;
}
export const jsonCon = (req: Request, extraHeaders = "", metodos = "POST, OPTIONS") => (b: unknown, s = 200) =>
  new Response(JSON.stringify(b), { status: s, headers: { ...cors(req, extraHeaders, metodos), "content-type": "application/json" } });

// N4: mensaje de error para el navegador sin detalles internos (rutas de la API, IDs, respuestas crudas de terceros).
// El detalle completo va al log de la función.
export function errorPublico(e: unknown, contexto: string): string {
  const m = (e as any)?.message || String(e);
  console.error(contexto, m);
  if (/no está conectado|vuelve a conectar|límite de tasa/i.test(m)) return m;
  if (/^Zoho/i.test(m)) return "Zoho no respondió como se esperaba. Inténtalo de nuevo; si sigue, avisa a soporte.";
  return "Error interno. Inténtalo de nuevo; si sigue, avisa a soporte.";
}
// Cabeceras CORS fijas para módulos que construyen las respuestas fuera del handler: primer origen permitido, nunca "*".
export function corsFijo(extraHeaders = "", metodos = "POST, OPTIONS"): Record<string, string> {
  return { "Access-Control-Allow-Origin": origenes()[0], "Vary": "Origin", "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type" + (extraHeaders ? ", " + extraHeaders : ""), "Access-Control-Allow-Methods": metodos };
}
