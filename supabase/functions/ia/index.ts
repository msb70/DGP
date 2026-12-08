// DGP · Edge Function "ia": proxy a la API de Anthropic. La clave queda en el servidor (secreto ANTHROPIC_API_KEY).
// v3: exige sesión (verify_jwt) y el permiso ia.usar; limita modelo, tokens y tamaño.
// v4 (8-dic-2026, B2): las instrucciones (system prompt) viven AQUÍ, no las manda el navegador. El cliente solo elige una tarea
//   conocida y manda sus datos; el servidor arma el mensaje. Cuota diaria por usuario (secreto IA_CUPO_DIARIO, por defecto 300)
//   contada en la base con la RPC dgp_private.ia_consumir (migración 2026-12-08b).
// Despliegue: supabase functions deploy ia   (SIN --no-verify-jwt)
// Secretos: ANTHROPIC_API_KEY · opcional IA_MODEL (por defecto claude-sonnet-4-5), IA_MAX_TOKENS (1500), IA_CUPO_DIARIO (300).
import { createClient } from "npm:@supabase/supabase-js@2.117.3";
import { corsFijo } from "../_shared/http.ts";
import { armarTarea } from "./tareas.ts";
const CORS = corsFijo("", "POST, OPTIONS");   // B3: nunca "*"
const json = (b: unknown, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { ...CORS, "content-type": "application/json" } });
Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  if (req.method !== "POST") return json({ error: "Método no permitido" }, 405);
  const authz = req.headers.get("authorization") || "";
  const sb = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_ANON_KEY")!, { global: { headers: { Authorization: authz } }, auth: { persistSession: false } });
  const { data: perfil } = await sb.rpc("mi_perfil");
  if (!perfil || !perfil.activo) return json({ error: "Sin sesión" }, 401);
  if (!(perfil.permisos || []).includes("ia.usar")) return json({ error: "Tu rol no usa la IA" }, 403);
  const key = Deno.env.get("ANTHROPIC_API_KEY");
  if (!key) return json({ error: "ANTHROPIC_API_KEY no configurada" }, 500);
  const raw = await req.text(); if (raw.length > 20000) return json({ error: "Solicitud demasiado grande" }, 413);
  let body: any; try { body = JSON.parse(raw); } catch { return json({ error: "Cuerpo inválido" }, 400); }
  const t = armarTarea(body);
  if ("error" in t) return json({ error: t.error }, 400);
  // Cuota diaria (atómica en la base; con service_role porque la tabla es privada)
  const admin = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false } });
  const cupo = Math.max(1, Number(Deno.env.get("IA_CUPO_DIARIO") || 300));
  const { data: ok, error: qe } = await admin.rpc("ia_consumir", { uid: perfil.id, limite: cupo });
  if (qe) { console.error("ia_consumir", qe.message); return json({ error: "No se pudo comprobar el cupo de la IA" }, 500); }
  if (!ok) return json({ error: `Cupo diario de la IA agotado (${cupo} consultas). Vuelve a intentarlo mañana.` }, 429);
  const max = Math.min(t.max_tokens, Number(Deno.env.get("IA_MAX_TOKENS") || 1500));
  const r = await fetch("https://api.anthropic.com/v1/messages", { method: "POST", headers: { "content-type": "application/json", "x-api-key": key, "anthropic-version": "2023-06-01" },
    body: JSON.stringify({ model: Deno.env.get("IA_MODEL") || "claude-sonnet-4-5", max_tokens: max, system: t.system, messages: [{ role: "user", content: t.user }] }) });
  if (!r.ok) { console.error("anthropic", r.status, (await r.text()).slice(0, 500)); return json({ error: `La IA no respondió (${r.status})` }, 502); }
  return new Response(await r.text(), { status: 200, headers: { ...CORS, "content-type": "application/json" } });
});
