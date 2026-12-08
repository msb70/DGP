// DGP · Edge Function "asistente" (8-dic-2026): chatbot de la Torre de Control (Gemini; Claude como respaldo).
// Solo responde sobre el sistema DGP y sus datos. Consulta la base con la SESIÓN del usuario (RLS: cada rol ve lo suyo) mediante
// herramientas de solo lectura (herramientas.ts). No escribe nada.
// 8-dic (Miguel): modelo Gemini de Google. Secretos: GEMINI_API_KEY · opcional ASISTENTE_MODEL (por defecto gemini-3.1-flash-lite),
//   IA_CUPO_DIARIO (cupo compartido con la función ia). Si no hay GEMINI_API_KEY y sí ANTHROPIC_API_KEY, usa Claude.
// Despliegue: supabase functions deploy asistente   (con verify_jwt)
import { createClient } from "npm:@supabase/supabase-js@2.117.3";
import { corsFijo } from "../_shared/http.ts";
import { EJECUTAR, HOY_PANAMA, TOOLS } from "./herramientas.ts";
import { MANUAL } from "./manual.ts";

const CORS = corsFijo("", "POST, OPTIONS");
const json = (b: unknown, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { ...CORS, "content-type": "application/json" } });

export const SISTEMA = (hoy: string, usuario: string, rol: string) => `Eres «Árbol», el asistente de la Torre de Control de DGP Express (Distribuidora General de Panamá).
Hoy es ${hoy} (hora de Panamá). Hablas con ${usuario} (rol: ${rol}). Responde SIEMPRE en español, breve, claro y directo; usa listas cortas o tablas pequeñas cuando ayuden. Montos en B/.

ALCANCE ESTRICTO: solo respondes sobre cómo funciona este sistema y sobre sus datos (pedidos, paquetes, rutas, viajes, camiones, conductores, clientes, productos, cobros, entregas, alertas, Zoho). Si te preguntan algo fuera de eso (temas generales, otras empresas, programación, opiniones), responde en una frase que solo puedes ayudar con el sistema DGP. No inventes datos: para cualquier dato usa las herramientas; si una herramienta no devuelve algo, dilo. No puedes modificar nada: si piden un cambio, explica en qué pantalla y con qué botón se hace.

CÓMO FUNCIONA EL SISTEMA (para explicar):
- Flujo del día: Zoho Inventory → los paquetes/órdenes se importan solos (sincronización automática) → Pedidos y elegibilidad («Validar elegibilidad»: monto mínimo, crédito bloqueado, dirección) → los que fallan van a Excepciones con causa y responsable → Planificación («Generar propuesta» arma viajes por ruta/zona y día respetando capacidad mínima y máxima en dinero de cada camión; se pueden mover, anexar o diferir paquetes; «Aprobar» publica) → Manifiesto maestro y Picking (preparación por ruta y paquetes de color) → Verificación de carga (cajas contra factura, diferencias y faltantes, firmas) → Guía de despacho → Liberación del camión → la app del conductor (check-in con GPS, foto/firma, cobros, incidencias, funciona sin señal) → Seguimiento en vivo → Recepción del camión al volver → Conciliación de cobros, Costos e Incentivos.
- Rutas = zonas con días de salida. Un viaje es un camión de una ruta en un día; una ruta puede tener varios camiones (Camión 1/N).
- Diferir: un paquete pasa a otra fecha (no vuelve a planificarse antes); el viaje se rehace y se avisa al conductor.
- Zoho: al verificar se crea el paquete y el envío en Zoho (numeración automática de Zoho); al entregar se marca entregado. Errores de registro aparecen en Integraciones y en «paquetes con problemas».
- Cambio de conductor, Cobros en ruta, Avisos (WhatsApp a clientes, Telegram interno), Reglas (parámetros), Catálogo (clientes, artículos, rutas, causas), Usuarios y roles.

RECOMENDAR ENVÍOS: usa recomendar_envio; explica el viaje, camión (placa), conductor y por qué (espacio libre en dinero/peso, ruta del cliente, día de salida). Si el cliente tiene crédito bloqueado, adviértelo. Si es ambiguo, pide elegir entre las opciones.

MANUAL DE USO (presentación oficial de capacitación de DGP, diciembre 2026). Úsalo para explicar cómo entrar, cómo instalar la app, qué hace cada rol y cada persona, los pasos de cada pantalla, los ejemplos y qué hacer si algo falla. Cita los pasos tal como están aquí; para datos del día usa las herramientas.
${MANUAL}`;

const MAX_VUELTAS = 4;
Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  if (req.method !== "POST") return json({ error: "Método no permitido" }, 405);
  const authz = req.headers.get("authorization") || "";
  const db = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_ANON_KEY")!, { global: { headers: { Authorization: authz } }, auth: { persistSession: false } });
  const { data: perfil } = await db.rpc("mi_perfil");
  if (!perfil || !perfil.activo) return json({ error: "Sin sesión" }, 401);
  const gkey = Deno.env.get("GEMINI_API_KEY"), akey = Deno.env.get("ANTHROPIC_API_KEY");
  if (!gkey && !akey) return json({ error: "El asistente no está configurado (falta GEMINI_API_KEY)" }, 500);
  const raw = await req.text(); if (raw.length > 30000) return json({ error: "Conversación demasiado larga: empieza una nueva" }, 413);
  let body: any; try { body = JSON.parse(raw); } catch { return json({ error: "Cuerpo inválido" }, 400); }
  // historial: solo texto, últimos 12 turnos, alternando usuario/asistente y terminando en usuario
  const hist = (Array.isArray(body?.mensajes) ? body.mensajes : []).filter((m: any) => ["user", "assistant"].includes(m?.role) && typeof m?.content === "string" && m.content.trim())
    .slice(-12).map((m: any) => ({ role: m.role, content: String(m.content).slice(0, 4000) }));
  while (hist.length && hist[0].role !== "user") hist.shift();
  if (!hist.length || hist[hist.length - 1].role !== "user") return json({ error: "Falta la pregunta" }, 400);
  const admin = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false } });
  const cupo = Math.max(1, Number(Deno.env.get("IA_CUPO_DIARIO") || 300));
  const { data: ok, error: qe } = await admin.rpc("ia_consumir", { uid: perfil.id, limite: cupo });
  if (qe) { console.error("ia_consumir", qe.message); return json({ error: "No se pudo comprobar el cupo del asistente" }, 500); }
  if (!ok) return json({ error: `Cupo diario agotado (${cupo} consultas). Vuelve a intentarlo mañana.` }, 429);

  const tIni = Date.now();
  const system = SISTEMA(HOY_PANAMA(), String(perfil.nombre || perfil.email || "usuario"), String(perfil.rol || ""));
  const usadas: string[] = [];
  const r = gkey ? await conGemini(gkey, db, system, hist, usadas) : await conClaude(akey!, db, system, hist, usadas);
  if ("error" in r) return json({ error: r.error }, 502);
  console.log("asistente total", `${Date.now() - tIni} ms`, usadas.join(","));
  if (r.texto !== null) return json({ respuesta: r.texto || "No tengo una respuesta para eso.", herramientas: usadas });
  return json({ respuesta: "La consulta necesitó demasiados pasos. Prueba con una pregunta más concreta.", herramientas: usadas });
});

type Res = { texto: string | null } | { error: string };
async function ejecutar(db: any, nombre: string, args: any, usadas: string[]) {
  usadas.push(nombre); const fn = EJECUTAR[nombre]; const t = Date.now();
  try { const out = fn ? await fn(db, args || {}) : { error: "herramienta desconocida" }; console.log("asistente herramienta", nombre, `${Date.now() - t} ms`); return out; }
  catch (e) { return { error: String((e as any)?.message || e).slice(0, 500) }; }
}
/* Gemini (generateContent + function calling). Cada functionResponse lleva el id y el nombre de su functionCall. */
async function conGemini(key: string, db: any, system: string, hist: any[], usadas: string[]): Promise<Res> {
  // 503/429 = modelo saturado: se reintenta con espera y, si sigue, se pasa al modelo de respaldo (ASISTENTE_MODEL_RESPALDO)
  // 8-dic: gemini-3.8-flash se quedaba >20 s sin responder (saturado); 3.6-flash respondía en ~8 s. Principal 3.6-flash con
  // pensamiento mínimo; respaldo 3.1-flash-lite. Un modelo que falla en una pregunta no se vuelve a probar en esa misma pregunta.
  // 8-dic 19:48: en producción flash-lite respondió en 0,7–1,6 s y 3.6-flash dio 503/15 s de espera: flash-lite pasa a principal.
  const modelos = [Deno.env.get("ASISTENTE_MODEL") || "gemini-3.1-flash-lite", Deno.env.get("ASISTENTE_MODEL_RESPALDO") || "gemini-3.6-flash"];
  const caidos = new Set<string>();
  const pensar = (m: string) => (/3\.8|pro|argon|gemini-4/.test(m) ? "low" : "minimal");
  // Velocidad (8-dic): pensamiento mínimo, 15 s máximo por llamada y 50 s en total; ante saturación pasa al modelo de respaldo.
  const t0 = Date.now();
  const llamar = async (req: any) => {
    let ultimo = 504;
    for (const modelo of modelos.filter((m) => !caidos.has(m))) {
      const body = JSON.stringify({ ...req, generationConfig: { ...req.generationConfig, thinkingConfig: { thinkingLevel: pensar(modelo) } } });
      const quedan = 50_000 - (Date.now() - t0); if (quedan < 3000) return { status: 504 };
      const t1 = Date.now();
      try {
        const r = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${modelo}:generateContent`, { method: "POST", headers: { "content-type": "application/json", "x-goog-api-key": key }, body, signal: AbortSignal.timeout(Math.min(15_000, quedan)) });
        console.log("asistente gemini", modelo, r.status, `${Date.now() - t1} ms`);
        if (r.ok) return { r };
        ultimo = r.status; const t = await r.text(); console.error("gemini", modelo, r.status, t.slice(0, 300));
        if (![404, 429, 500, 503].includes(r.status)) return { status: r.status };
        caidos.add(modelo);
      } catch (e) { ultimo = 504; caidos.add(modelo); console.error("gemini", modelo, "sin respuesta", `${Date.now() - t1} ms`, String(e).slice(0, 120)); }
    }
    return { status: ultimo };
  };
  const tools = [{ functionDeclarations: TOOLS.map((t) => ({ name: t.name, description: t.description, parameters: t.input_schema })) }];
  const contents: any[] = hist.map((m) => ({ role: m.role === "assistant" ? "model" : "user", parts: [{ text: m.content }] }));
  for (let i = 0; i < MAX_VUELTAS; i++) {
    const { r, status } = await llamar({ system_instruction: { parts: [{ text: system }] }, contents, tools, generationConfig: { maxOutputTokens: 2048 } });
    if (!r) return { error: status === 503 || status === 429 ? "Gemini está saturado en este momento. Intenta de nuevo en un minuto." : status === 504 ? "Gemini tardó demasiado en responder. Intenta de nuevo o haz una pregunta más concreta." : `El asistente no respondió (${status})` };
    const j: any = await r.json();
    const parts: any[] = j.candidates?.[0]?.content?.parts || [];
    const llamadas = parts.filter((p) => p.functionCall);
    if (!llamadas.length) return { texto: parts.filter((p) => p.text && !p.thought).map((p) => p.text).join("\n").trim() };
    contents.push({ role: "model", parts });
    const resp = await Promise.all(llamadas.map(async (p) => {
      const out = await ejecutar(db, p.functionCall.name, p.functionCall.args, usadas);
      const txt = JSON.stringify(out ?? null);
      const fr: any = { name: p.functionCall.name, response: { result: txt.length > 24000 ? { truncado: txt.slice(0, 24000) } : out } };
      if (p.functionCall.id) fr.id = p.functionCall.id;
      return { functionResponse: fr };
    }));
    contents.push({ role: "user", parts: resp });
  }
  return { texto: null };
}
/* Claude (respaldo) */
async function conClaude(key: string, db: any, system: string, hist: any[], usadas: string[]): Promise<Res> {
  const messages: any[] = [...hist];
  for (let i = 0; i < MAX_VUELTAS; i++) {
    const r = await fetch("https://api.anthropic.com/v1/messages", { method: "POST", headers: { "content-type": "application/json", "x-api-key": key, "anthropic-version": "2023-06-01" },
      body: JSON.stringify({ model: Deno.env.get("ASISTENTE_MODEL_CLAUDE") || "claude-sonnet-5-5", max_tokens: 1500, system, tools: TOOLS, messages }) });
    if (!r.ok) { const t = await r.text(); console.error("anthropic", r.status, t.slice(0, 500)); return { error: `El asistente no respondió (${r.status})` }; }
    const j: any = await r.json();
    const llamadas = (j.content || []).filter((b: any) => b.type === "tool_use");
    if (j.stop_reason !== "tool_use" || !llamadas.length) return { texto: (j.content || []).filter((b: any) => b.type === "text").map((b: any) => b.text).join("\n").trim() };
    messages.push({ role: "assistant", content: j.content });
    const res = await Promise.all(llamadas.map(async (b: any) => ({ type: "tool_result", tool_use_id: b.id, content: JSON.stringify(await ejecutar(db, b.name, b.input, usadas)).slice(0, 24000) })));
    messages.push({ role: "user", content: res });
  }
  return { texto: null };
}
