// DGP · Edge Function "zoho-diag" (solo lectura, autorizada por Miguel el 7-dic-2026): diagnóstico de Zoho Inventory para soporte.
//   POST {numeros: ["1-OV-032205", …]}            → estados de la orden, facturas, paquetes, envíos, devoluciones y notas de crédito
//   POST {paquetes: {filtro?, pagina?, detalle?}}  → listado de paquetes (histograma de estados, campos, muestra y un detalle)
// Requiere x-dgp-cron (secreto del cron de Zoho). No escribe nada en Zoho.
import { createClient } from "npm:@supabase/supabase-js@2.117.3";
const env = (k: string, d = "") => Deno.env.get(k) || d;
const json = (b: unknown, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { "content-type": "application/json" } });
const db = () => createClient(env("SUPABASE_URL"), env("SUPABASE_SERVICE_ROLE_KEY"), { auth: { persistSession: false } });
async function token(d: any) {
  const { data: c } = await d.rpc("zoho_token_get"); const x: any = c || {};
  if (x.access_token && new Date(x.expira).getTime() > Date.now() + 60_000) return { t: x.access_token, api: x.api_domain || `https://www.zohoapis.${x.dc || "com"}`, org: x.org_id };
  const q = new URLSearchParams({ refresh_token: x.refresh_token, client_id: env("ZOHO_CLIENT_ID"), client_secret: env("ZOHO_CLIENT_SECRET"), grant_type: "refresh_token" });
  const r = await fetch(`https://accounts.zoho.${x.dc || "com"}/oauth/v2/token?${q}`, { method: "POST" }); const j = await r.json();
  if (!j.access_token) throw new Error("OAuth: " + (j.error || r.status));
  const api = j.api_domain || `https://www.zohoapis.${x.dc || "com"}`;
  await d.rpc("zoho_token_set", { tok: j.access_token, exp: new Date(Date.now() + 3500_000).toISOString(), dom: api });
  return { t: j.access_token, api, org: x.org_id };
}
Deno.serve(async (req) => {
  const d = db(); const xc = req.headers.get("x-dgp-cron") || "";
  const { data: ok } = await d.rpc("zoho_cron_valido", { t: xc }); if (!ok) return json({ error: "no autorizado" }, 401);
  const b = await req.json().catch(() => ({})); const tk = await token(d);
  const org = env("ZOHO_INVENTORY_ORG_ID", tk.org);
  const get = async (ruta: string, p: Record<string, string> = {}) => { const r = await fetch(`${tk.api}/inventory/v1${ruta}?${new URLSearchParams({ organization_id: org, ...p })}`, { headers: { Authorization: `Zoho-oauthtoken ${tk.t}` } }); return r.json(); };
  const pick = (o: any, ks: string[]) => Object.fromEntries(ks.filter((k) => o?.[k] !== undefined).map((k) => [k, o[k]]));
  if (b.paquetes) {
    const o = b.paquetes; const p: Record<string, string> = { per_page: "200", page: String(o.pagina || 1), sort_column: "date", sort_order: "D" };
    if (o.filtro) p.filter_by = o.filtro;
    const l = await get("/packages", p); const lst = l.packages || [];
    const hist: Record<string, number> = {}; for (const x of lst) { const k = `${x.status}|${x.shipment_status ?? x.detailed_status ?? ""}`; hist[k] = (hist[k] || 0) + 1; }
    let det: any = null;
    if (o.detalle !== false && lst[0]) { const dd = (await get(`/packages/${o.detalle_id || lst[0].package_id}`)).package || {}; det = { claves: Object.keys(dd), estado: pick(dd, ["package_number", "status", "shipment_order", "shipment_id", "shipment_number", "salesorder_number", "date", "total_quantity"]), lineas: (dd.line_items || []).slice(0, 3).map((li: any) => pick(li, ["sku", "name", "quantity", "so_line_item_id", "line_item_id", "item_id", "unit"])), envio: dd.shipment_order ? pick(dd.shipment_order, ["shipment_id", "shipment_number", "status", "shipment_date", "delivery_date"]) : null }; }
    // 7-dic: buscar paquetes por número (lista de package_number); se recorren hasta 10 páginas
    let buscados: any[] = [];
    if (Array.isArray(o.buscar) && o.buscar.length) {
      const q = new Set(o.buscar.map(String)); let todos = [...lst];
      for (let pg = 2; pg <= 10 && [...q].some((n) => !todos.some((x: any) => x.package_number === n)); pg++) { const m = await get("/packages", { ...p, page: String(pg) }); todos = todos.concat(m.packages || []); if (!m.page_context?.has_more_page) break; }
      buscados = todos.filter((x: any) => q.has(x.package_number)).map((x: any) => pick(x, ["package_number", "salesorder_number", "customer_name", "status", "shipment_status", "date", "delivery_method", "cf_rutas", "cf_estado", "cf_auxiliar_log_stico", "last_modified_time"]));
    }
    return json({ code: l.code, message: l.message, total: lst.length, mas: l.page_context?.has_more_page, histograma: hist, claves_lista: lst[0] ? Object.keys(lst[0]) : [], muestra: o.buscar ? [] : lst.slice(0, 4), detalle: o.buscar ? null : det, buscados });
  }
  const out: any[] = [];
  for (const n of (b.numeros || []).slice(0, 10)) {
    const l = await get("/salesorders", { salesorder_number: n }); const s = (l.salesorders || []).find((x: any) => x.salesorder_number === n) || (l.salesorders || [])[0];
    if (!s) { out.push({ numero: n, error: "no encontrada", resp: l.message }); continue; }
    const det = (await get(`/salesorders/${s.salesorder_id}`)).salesorder || {};
    out.push({
      numero: n, lista: pick(s, ["status", "order_status", "invoiced_status", "paid_status", "shipped_status", "quantity", "quantity_shipped", "quantity_invoiced", "quantity_packed"]),
      detalle: pick(det, ["status", "order_status", "current_sub_status", "invoiced_status", "paid_status", "shipped_status", "total"]),
      facturas: (det.invoices || []).map((i: any) => pick(i, ["invoice_number", "status", "total", "balance"])),
      paquetes: (det.packages || []).map((p: any) => pick(p, ["package_number", "status", "shipment_id", "shipment_number", "shipment_status", "shipment_date", "delivery_date", "detailed_status"])),
      envios: (det.shipments || det.shipment_orders || []).slice(0, 5).map((sh: any) => pick(sh, ["shipment_number", "status", "shipment_status", "delivery_date"])),
      devoluciones: (det.salesreturns || det.sales_returns || []).map((x: any) => pick(x, ["salesreturn_number", "status", "receive_status", "refund_status"])),
      notas_credito: (det.creditnotes || det.credit_notes || []).map((c: any) => pick(c, ["creditnote_number", "status", "total"])),
      claves_detalle: Object.keys(det).filter((k) => /status|ship|packag|invoice|credit|return/i.test(k)),
    });
  }
  return json({ ordenes: out });
});
