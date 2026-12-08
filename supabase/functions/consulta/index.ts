// DGP · Edge Function "consulta" (8-dic-2026): consultas puntuales para «Añadir parada» en Planificación. Solo lectura.
//   geocodificar_texto {nombre?, direccion} → coordenadas de una dirección escrita a mano (Google o Apps Script, como la función geo)
//   notas_credito {cliente_id}             → notas de crédito del cliente en Zoho (no anuladas, últimos 120 días)
//   nota_credito {id}                      → detalle (líneas) de una nota de crédito
// Permiso: planificar. verify_jwt activado. Secretos: los de zoho y geo.
import { createClient } from "npm:@supabase/supabase-js@2.117.3";
import { proveedor as geoProveedor, resolver } from "../geo/google.ts";

const env = (k: string, d = "") => Deno.env.get(k) || d;
const CORS = { "Access-Control-Allow-Origin": env("ALLOWED_ORIGINS", "*").split(",")[0].trim(), "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type", "Access-Control-Allow-Methods": "POST, OPTIONS" };
const json = (b: unknown, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { ...CORS, "content-type": "application/json" } });
const limpio = (s: unknown) => String(s ?? "").replace(/[<>]/g, "").replace(/\s+/g, " ").trim();
const dom = (dc: string) => ({ accounts: env("ZOHO_ACCOUNTS_URL", `https://accounts.zoho.${dc}`), api: env("ZOHO_API_URL", `https://www.zohoapis.${dc}`) });

async function token(db: any): Promise<{ t: string; api: string; org: string }> {
  const { data } = await db.rpc("zoho_token_get"); const c: any = data || {};
  const rt = c.refresh_token || env("ZOHO_REFRESH_TOKEN"), dc = c.dc || env("ZOHO_DC", "com"), org = c.org_id || env("ZOHO_ORG_ID");
  if (c.access_token && new Date(c.expira).getTime() > Date.now() + 60_000) return { t: c.access_token, api: c.api_domain || dom(dc).api, org };
  if (!rt) throw new Error("Zoho no está conectado");
  const q = new URLSearchParams({ refresh_token: rt, client_id: env("ZOHO_CLIENT_ID"), client_secret: env("ZOHO_CLIENT_SECRET"), grant_type: "refresh_token" });
  const r = await fetch(`${dom(dc).accounts}/oauth/v2/token?${q}`, { method: "POST" }); const j = await r.json().catch(() => ({}));
  if (!r.ok || !j.access_token) throw new Error(`Zoho OAuth: ${j.error || r.status}`);
  const api = j.api_domain || dom(dc).api;
  await db.rpc("zoho_token_set", { tok: j.access_token, exp: new Date(Date.now() + (Number(j.expires_in) || 3600) * 1000).toISOString(), dom: api });
  return { t: j.access_token, api, org };
}
async function zoho(db: any, app: "books" | "inventory", ruta: string, params: Record<string, string> = {}) {
  const { t, api, org } = await token(db);
  const o = app === "inventory" ? env("ZOHO_INVENTORY_ORG_ID", org) : org;
  const qs = new URLSearchParams({ ...(o ? { organization_id: o } : {}), ...params });
  const base = app === "books" ? `${api}/books/v3` : `${api}/inventory/v1`;
  const r = await fetch(`${base}${ruta}?${qs}`, { headers: { Authorization: `Zoho-oauthtoken ${t}` } });
  const j = await r.json().catch(() => ({}));
  if (!r.ok || (j.code !== undefined && j.code !== 0)) throw new Error(`Zoho ${app} ${ruta}: ${j.message || r.status}`);
  return j;
}
// Inventory primero (donde trabaja DGP); si su API no lo permite, Books (misma organización).
async function zohoAmbos(db: any, ruta: string, params: Record<string, string> = {}) {
  try { return await zoho(db, "inventory", ruta, params); } catch (e) { try { return await zoho(db, "books", ruta, params); } catch { throw e; } }
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  if (req.method !== "POST") return json({ error: "Método no permitido" }, 405);
  const yo = createClient(env("SUPABASE_URL"), env("SUPABASE_ANON_KEY"), { global: { headers: { Authorization: req.headers.get("authorization") || "" } }, auth: { persistSession: false } });
  const { data: perfil } = await yo.rpc("mi_perfil");
  if (!perfil || !perfil.activo) return json({ error: "Sin sesión" }, 401);
  if (!(perfil.permisos || []).includes("planificar")) return json({ error: "Tu rol no tiene permiso para esta acción" }, 403);
  let b: any; try { b = await req.json(); } catch { return json({ error: "Cuerpo inválido" }, 400); }
  const db = createClient(env("SUPABASE_URL"), env("SUPABASE_SERVICE_ROLE_KEY"), { auth: { persistSession: false } });
  try {
    if (b.accion === "geocodificar_texto") {
      const dir = limpio(b.direccion).slice(0, 300); if (dir.length < 5) return json({ error: "Dirección vacía" }, 400);
      if (!geoProveedor()) return json({ ok: false, motivo: "sin_proveedor" });
      const res = await resolver(limpio(b.nombre).slice(0, 120), dir);
      return json(res ? { ok: true, lat: res.lat, lng: res.lng, estado: res.estado, detalle: res.detalle, fuente: res.fuente } : { ok: false, motivo: "no_encontrada" });
    }
    if (b.accion === "notas_credito") {
      const { data: c } = await db.from("clientes").select("zoho_contact_id,nombre").eq("id", String(b.cliente_id || "")).maybeSingle();
      if (!c?.zoho_contact_id) return json({ ok: true, notas: [], aviso: "El cliente no viene de Zoho" });
      const j = await zohoAmbos(db, "/creditnotes", { customer_id: String(c.zoho_contact_id), per_page: "50", sort_column: "date", sort_order: "D" });
      const corte = new Date(Date.now() - 120 * 86400_000).toISOString().slice(0, 10);
      const notas = (j.creditnotes || []).filter((n: any) => !["void", "draft"].includes(String(n.status || "").toLowerCase()) && String(n.date || "9999") >= corte)
        .map((n: any) => ({ id: String(n.creditnote_id), numero: limpio(n.creditnote_number), fecha: n.date, estado: n.status, total: Number(n.total) || 0, saldo: Number(n.balance) || 0, referencia: limpio(n.reference_number), factura: limpio(n.invoice_number) }));
      return json({ ok: true, notas });
    }
    if (b.accion === "nota_credito") {
      const id = String(b.id || ""); if (!/^\d+$/.test(id)) return json({ error: "Nota de crédito no válida" }, 400);
      const n = (await zohoAmbos(db, `/creditnotes/${id}`)).creditnote || {};
      const factura = limpio(n.invoice_number || (n.invoices || n.invoices_credited || [])[0]?.invoice_number || n.reference_number);
      return json({ ok: true, numero: limpio(n.creditnote_number), fecha: n.date, estado: n.status, total: Number(n.total) || 0, factura,
        lineas: (n.line_items || []).map((l: any) => ({ sku: limpio(l.sku), articulo: limpio(l.name || l.description).slice(0, 120), cantidad: Number(l.quantity) || 0 })) });
    }
    return json({ error: "Acción desconocida" }, 400);
  } catch (e) { return json({ error: (e as any)?.message || String(e) }, 500); }
});
