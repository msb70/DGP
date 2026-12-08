// DGP · Edge Function "asistente" (8-dic-2026): chatbot de la Torre de Control con Claude.
// Solo responde sobre el sistema DGP y sus datos. Consulta la base con la SESIÓN del usuario (RLS: cada rol ve lo suyo) mediante
// herramientas de solo lectura (herramientas.ts). No escribe nada.
// Secretos: ANTHROPIC_API_KEY (el mismo de la función ia) · opcional ASISTENTE_MODEL (por defecto claude-sonnet-5-5),
//   IA_CUPO_DIARIO (cupo compartido con la función ia).
// Despliegue: supabase functions deploy asistente   (con verify_jwt)
import { createClient } from "npm:@supabase/supabase-js@2.117.3";
import { corsFijo } from "../_shared/http.ts";
import { EJECUTAR, HOY_PANAMA, TOOLS } from "./herramientas.ts";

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

RECOMENDAR ENVÍOS: usa recomendar_envio; explica el viaje, camión (placa), conductor y por qué (espacio libre en dinero/peso, ruta del cliente, día de salida). Si el cliente tiene crédito bloqueado, adviértelo. Si es ambiguo, pide elegir entre las opciones.`;

const MAX_VUELTAS = 6;
Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  if (req.method !== "POST") return json({ error: "Método no permitido" }, 405);
  const authz = req.headers.get("authorization") || "";
  const db = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_ANON_KEY")!, { global: { headers: { Authorization: authz } }, auth: { persistSession: false } });
  const { data: perfil } = await db.rpc("mi_perfil");
  if (!perfil || !perfil.activo) return json({ error: "Sin sesión" }, 401);
  const key = Deno.env.get("ANTHROPIC_API_KEY"); if (!key) return json({ error: "El asistente no está configurado (falta ANTHROPIC_API_KEY)" }, 500);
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

  const system = SISTEMA(HOY_PANAMA(), String(perfil.nombre || perfil.email || "usuario"), String(perfil.rol || ""));
  const messages: any[] = [...hist]; const usadas: string[] = [];
  for (let i = 0; i < MAX_VUELTAS; i++) {
    const r = await fetch("https://api.anthropic.com/v1/messages", { method: "POST", headers: { "content-type": "application/json", "x-api-key": key, "anthropic-version": "2023-06-01" },
      body: JSON.stringify({ model: Deno.env.get("ASISTENTE_MODEL") || "claude-sonnet-5-5", max_tokens: 1500, system, tools: TOOLS, messages }) });
    if (!r.ok) { const t = await r.text(); console.error("anthropic", r.status, t.slice(0, 500)); return json({ error: `El asistente no respondió (${r.status})` }, 502); }
    const j: any = await r.json();
    const llamadas = (j.content || []).filter((b: any) => b.type === "tool_use");
    if (j.stop_reason !== "tool_use" || !llamadas.length) {
      const texto = (j.content || []).filter((b: any) => b.type === "text").map((b: any) => b.text).join("\n").trim();
      return json({ respuesta: texto || "No tengo una respuesta para eso.", herramientas: usadas });
    }
    messages.push({ role: "assistant", content: j.content });
    const res = await Promise.all(llamadas.map(async (b: any) => {
      usadas.push(b.name); const fn = EJECUTAR[b.name];
      try { const out = fn ? await fn(db, b.input || {}) : { error: "herramienta desconocida" }; return { type: "tool_result", tool_use_id: b.id, content: JSON.stringify(out).slice(0, 24000) }; }
      catch (e) { return { type: "tool_result", tool_use_id: b.id, is_error: true, content: String((e as any)?.message || e).slice(0, 500) }; }
    }));
    messages.push({ role: "user", content: res });
  }
  return json({ respuesta: "La consulta necesitó demasiados pasos. Prueba con una pregunta más concreta.", herramientas: usadas });
});
