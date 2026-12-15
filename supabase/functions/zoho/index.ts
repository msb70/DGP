// DGP · Edge Function "zoho": integración con Zoho Inventory + Books (por defecto) o solo Books (US: zoho.com por defecto).
// Producto: secreto ZOHO_PRODUCTO = inventory (por defecto: clientes de Books, artículos/órdenes/envíos de Inventory) | books.
// Acciones (POST {accion}):
//   estado                         → secretos presentes, conexión, token y organizaciones     (ver.integraciones)
//   conectar {codigo}              → canjea el código del Self Client (o el self_client.json pegado) por el refresh
//                                    token y lo guarda en dgp_private.zoho_token; detecta centro de datos y organización (integraciones.gestionar)
//   elegir_org {org_id}            → fija la organización si la cuenta ve varias                                  (integraciones.gestionar)
//   sync_clientes  {desde?,pagina?} → contactos cliente        → clientes   · por tramos de 4 páginas; devuelve `siguiente` (integraciones.gestionar)
//   sync_articulos {desde?,pagina?} → artículos activos        → articulos  · ídem
//   completar_direcciones {lote?}  → pide a Zoho el detalle de los clientes sin dirección (el listado no la trae); por lotes (integraciones.gestionar)
//   sync_pedidos   {desde?,pagina?} → órdenes de venta abiertas → pedidos + pedido_lineas · por tramos de 25; devuelve `siguiente` (integraciones.gestionar)
//                                    7-dic: con config.unidad_planificacion="paquete", un pedido por PAQUETE de Zoho sin entregar (syncPaquetes)
//                                    + ruta preestablecida (campo «Rutas») y dirección de envío de cada orden: la dirección se
//                                    guarda en cliente_direcciones y, si es nueva, se geocodifica en ese momento (Google o Apps Script)
//                                    (hasta 15 por llamada; el resto lo termina «Calcular coordenadas» de la función geo).
//   registrar_envio {paquete_id}   → Inventory: paquete (cantidades verificadas) + envío
//                                    solo Books: comentario de despacho en la orden (+ campo personalizado opcional)   (verificar)
//   sync_paquetes_delta            → 10-dic: solo los paquetes modificados en Zoho desde la última pasada (cron cada 15 min: cron_delta) (planificar o integraciones.gestionar)
//   importar_entregados {fecha?}  → 7-dic: paquetes entregados ese día en Zoho que no están en la plataforma → pedidos «entregado_zoho» (registro)
//   desmarcar_entregado {pedido_ids, motivo} → 15-dic: deshace en Zoho una entrega que no lo fue (Mesa de despacho)
//   sonda_undelivered {shipment_id?} → 15-dic: comprueba sin efectos si Zoho acepta «undelivered» en un envío
//   marcar_entregados {limite?}    → 27-nov: el envío de cada factura entregada (total o parcial) pasa a «Entregado» en Zoho
//                                    Inventory; solo Books: comentario «Entregado» en la orden. La evidencia queda en DGP.
//                                    También lo lanza el cron (cron_entregados) cada 15 min.               (verificar | integraciones.gestionar)
// Despliegue: supabase functions deploy zoho   (verify_jwt activado)
// Secretos: ZOHO_CLIENT_ID, ZOHO_CLIENT_SECRET (Self Client de la cuenta de DGP). El refresh token, el centro de datos y la
//           organización se obtienen con "conectar" (scopes ZohoBooks.fullaccess.all,ZohoInventory.fullaccess.all) y viven en la base.
//           Respaldo opcional por secretos: ZOHO_REFRESH_TOKEN, ZOHO_ORG_ID, ZOHO_DC (com|eu|in|com.au|jp|ca|sa|uk), ZOHO_INVENTORY_ORG_ID.
import { createClient } from "npm:@supabase/supabase-js@2.117.3";
import { corsFijo } from "../_shared/http.ts";
import { oauthToken } from "../_shared/zoho_oauth.ts";
import { ordenEntregada, ordenDevuelta, mapPaquete, paqueteFuera, compraAbierta, coordenadaGuardada, direccionConCoordenadas, mapCompra, mapProveedor, ACTUALIZABLE, buscarComentarioDespacho, buscarPaquete, comentarioEnvio, metodoEntrega, diagnosticoLineas, direccionDeContacto, direccionEntrega, dominios, mapArticulo, mapCliente, mapPedido, paqueteZoho, rutaDeOrden } from "./mapeo.ts";
import { esCorte, patchGeo, proveedor as geoProveedor, resolver } from "../geo/google.ts";

const env = (k: string, d = "") => Deno.env.get(k) || d;
const CORS = corsFijo("", "POST, OPTIONS");   // B3: nunca "*"
const json = (b: unknown, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { ...CORS, "content-type": "application/json" } });
const admin = () => createClient(env("SUPABASE_URL"), env("SUPABASE_SERVICE_ROLE_KEY"), { auth: { persistSession: false } });
const D = (dc?: string) => { const d = dominios(dc || env("ZOHO_DC", "com")); return { accounts: env("ZOHO_ACCOUNTS_URL", d.accounts), api: env("ZOHO_API_URL", d.api) }; };  // *_URL solo para pruebas
const DCS = ["com", "eu", "in", "com.au", "jp", "ca", "sa", "uk"];
const PROD = (): "books" | "inventory" => env("ZOHO_PRODUCTO", "inventory").toLowerCase() === "books" ? "books" : "inventory";
const hoyPanama = () => new Intl.DateTimeFormat("en-CA", { timeZone: "America/Panama" }).format(new Date());   // COD-06: fecha operativa
const SIS = () => PROD() === "inventory" ? "zoho_inventory" : "zoho_books";
// Conexión: la guardada en la base (botón "Conectar") manda; los secretos son respaldo.
async function conexion(db: any) {
  const { data } = await db.rpc("zoho_token_get"); const c: any = data || {};
  return { ...c, rt: c.refresh_token || env("ZOHO_REFRESH_TOKEN"), dc: c.dc || env("ZOHO_DC", "com"), org: c.org_id || env("ZOHO_ORG_ID"), origen: c.refresh_token ? "plataforma" : env("ZOHO_REFRESH_TOKEN") ? "secretos" : null };
}
const sinCliente = () => ["ZOHO_CLIENT_ID", "ZOHO_CLIENT_SECRET"].filter((k) => !env(k));
const faltan = (c: any) => [...sinCliente(), ...(c.rt ? [] : ["conexión (código del Self Client)"]), ...(c.org ? [] : ["organización"])];

async function token(db: any): Promise<{ t: string; api: string; org: string }> {
  const c = await conexion(db);
  if (c.access_token && new Date(c.expira).getTime() > Date.now() + 60_000) return { t: c.access_token, api: c.api_domain || D(c.dc).api, org: c.org };
  if (!c.rt) throw new Error("Zoho no está conectado: pega el código del Self Client en Integraciones → Conectar con Zoho.");
  // A2: secretos en el cuerpo del POST, no en la URL
  const { r, j } = await oauthToken(D(c.dc).accounts, { refresh_token: c.rt, client_id: env("ZOHO_CLIENT_ID"), client_secret: env("ZOHO_CLIENT_SECRET"), grant_type: "refresh_token" });
  if (!r.ok || !j.access_token) throw new Error(`Zoho OAuth: ${j.error || r.status}. La conexión ya no es válida (token revocado, usuario desactivado o client cambiado): vuelve a conectar con un código nuevo.`);
  const api = j.api_domain || D(c.dc).api;
  await db.rpc("zoho_token_set", { tok: j.access_token, exp: new Date(Date.now() + (Number(j.expires_in) || 3600) * 1000).toISOString(), dom: api });
  return { t: j.access_token, api, org: c.org };
}

// Canje del código del Self Client (un solo uso, caduca en minutos). Acepta el código o el self_client.json completo.
async function conectar(db: any, actor: string, entrada: unknown) {
  if (sinCliente().length) throw new Error(`Faltan secretos de la función: ${sinCliente().join(", ")}`);
  let code = String(entrada ?? "").trim();
  if (code.startsWith("{")) {
    let j: any; try { j = JSON.parse(code); } catch { throw new Error("No se pudo leer el JSON pegado: pega el contenido completo de self_client.json o solo el código."); }
    if (j.client_id && String(j.client_id) !== env("ZOHO_CLIENT_ID")) throw new Error("Ese self_client.json es de otro Self Client: su client_id no coincide con ZOHO_CLIENT_ID.");
    code = String(j.code || "").trim();
  }
  if (!code || /\s/.test(code) || code.length < 20) throw new Error("Código vacío o incompleto. Copia el código entero (empieza por 1000.).");
  const dcs = env("ZOHO_DC") ? [env("ZOHO_DC")] : DCS;
  let res: any = null, dc = "", err = "";
  for (const d of dcs) {
    const { r, j } = await oauthToken(D(d).accounts, { grant_type: "authorization_code", client_id: env("ZOHO_CLIENT_ID"), client_secret: env("ZOHO_CLIENT_SECRET"), code });   // A2
    if (j.access_token) { res = j; dc = d; break; }
    err = j.error || String(r.status);
    if (err !== "invalid_client") break;                       // invalid_client = el client no existe en ese centro de datos: probar el siguiente
  }
  if (!res) throw new Error(err === "invalid_code" ? "Zoho rechazó el código: caducó o ya se usó. Generad uno nuevo (Self Client → Generate Code) y pegadlo enseguida."
    : err === "invalid_client" ? "ZOHO_CLIENT_ID / ZOHO_CLIENT_SECRET no corresponden a ningún Self Client de Zoho: revisa que sean los del Self Client de la cuenta de DGP."
    : `Zoho OAuth: ${err}`);
  if (!res.refresh_token) throw new Error("Zoho no devolvió refresh token (el código ya se había canjeado). Generad un código nuevo.");
  const api = res.api_domain || D(dc).api; const auth = { Authorization: `Zoho-oauthtoken ${res.access_token}` };
  const leer = async (ruta: string) => { const r = await fetch(`${api}${ruta}`, { headers: auth }); const j = await r.json().catch(() => ({})); return r.ok && (j.code === undefined || j.code === 0) ? j : null; };
  const books = await leer("/books/v3/organizations"); const inv = await leer("/inventory/v1/organizations");
  const orgs = ((books || inv)?.organizations || []).map((o: any) => ({ id: String(o.organization_id), nombre: o.name, moneda: o.currency_code }));
  const avisos: string[] = [];
  if (!books) avisos.push("Sin acceso a Zoho Books: falta el scope ZohoBooks.fullaccess.all o el usuario no tiene Books (los clientes no se podrán sincronizar).");
  if (!inv && PROD() === "inventory") avisos.push("Sin acceso a Zoho Inventory: falta el scope ZohoInventory.fullaccess.all o el usuario no tiene Inventory (artículos, órdenes y envíos fallarán).");
  if (!orgs.length) avisos.push("El usuario que generó el código no ve ninguna organización.");
  const org = orgs.length === 1 ? orgs[0].id : (env("ZOHO_ORG_ID") && orgs.some((o: any) => o.id === env("ZOHO_ORG_ID")) ? env("ZOHO_ORG_ID") : null);
  const { error: ge } = await db.rpc("zoho_conexion_set", { rt: res.refresh_token, dcx: dc, orgs, org, actor });
  if (ge) throw new Error(`Zoho aceptó el código pero no se pudo guardar la conexión: ${ge.message}. Genera un código nuevo y reintenta.`);
  await db.rpc("zoho_token_set", { tok: res.access_token, exp: new Date(Date.now() + (Number(res.expires_in) || 3600) * 1000).toISOString(), dom: api });
  const nombre = orgs.find((o: any) => o.id === org)?.nombre;
  await db.from("integraciones").update({ estado: org && !avisos.length ? "conectado" : "error", ultimo_ok: new Date().toISOString(), detalle: nombre ? `Conectado a ${nombre} (zoho.${dc})` : "Conectado: falta elegir organización" }).in("sistema", ["zoho_books", "zoho_inventory"]);
  await db.from("auditoria").insert({ entidad: "integraciones", accion: "zoho_conectado", detalle: `Conexión con Zoho (zoho.${dc})${nombre ? " · " + nombre : ""}${avisos.length ? " · avisos: " + avisos.length : ""}`, actor, automatico: false });
  return { ok: true, dc, organizaciones: orgs, org, avisos };
}

// Llamada con reintento ante límite de tasa (Zoho: ~100 req/min por organización)
async function zoho(db: any, app: "books" | "inventory", ruta: string, init: RequestInit = {}, params: Record<string, string> = {}) {
  const { t, api, org: o } = await token(db);
  const org = app === "inventory" ? env("ZOHO_INVENTORY_ORG_ID", o) : o;
  const qs = new URLSearchParams({ ...(org ? { organization_id: org } : {}), ...params });
  const base = app === "books" ? `${api}/books/v3` : `${api}/inventory/v1`;
  for (let i = 0; i < 4; i++) {
    const r = await fetch(`${base}${ruta}${ruta.includes("?") ? "&" : "?"}${qs}`, { ...init, headers: { Authorization: `Zoho-oauthtoken ${t}`, "content-type": "application/json", ...(init.headers || {}) } });
    if (r.status === 429) { await new Promise((s) => setTimeout(s, 2000 * (i + 1))); continue; }
    const j = await r.json().catch(() => ({}));
    if (!r.ok || (j.code !== undefined && j.code !== 0)) throw new Error(`Zoho ${app} ${ruta}: ${j.message || r.status}`);
    return j;
  }
  throw new Error("Zoho: límite de tasa excedido, reintenta en un minuto");
}
async function paginar(db: any, app: "books" | "inventory", ruta: string, clave: string, params: Record<string, string> = {}, maxPag = 50) {
  const out: any[] = [];
  for (let page = 1; page <= maxPag; page++) {
    const j = await zoho(db, app, ruta, {}, { ...params, page: String(page), per_page: "200" });
    out.push(...(j[clave] || []));
    if (!j.page_context?.has_more_page) break;
  }
  return out;
}

async function conLog(db: any, sistema: string, entidad: string, direccion: string, actor: string, fn: (log: any) => Promise<void>) {
  const { data: fila } = await db.from("sync_log").insert({ sistema, entidad, direccion, actor }).select("id").single();
  const log: any = { leidos: 0, creados: 0, actualizados: 0, errores: 0, detalle: [] as string[] };
  try {
    await fn(log);
    const { siguiente, quedan, limite, sin_direccion, sin_ruta, direcciones_nuevas, geocodificadas, ...guardar } = log;
    await db.from("sync_log").update({ ...guardar, detalle: log.detalle.slice(0, 200), estado: log.errores ? "parcial" : "ok", fin: new Date().toISOString(), mensaje: `${log.leidos} leídos · ${log.creados} nuevos · ${log.actualizados} actualizados · ${log.errores} con error` }).eq("id", fila.id);
    await db.from("integraciones").update({ estado: "conectado", ultimo_ok: new Date().toISOString(), detalle: `${entidad}: ${log.leidos} leídos` }).eq("sistema", sistema);
    return { ok: true, ...log, detalle: log.detalle.slice(0, 30) };
  } catch (e) {
    const m = (e as any)?.message || String(e);
    const { siguiente: _s, quedan: _q, limite: _l, sin_direccion: _d, sin_ruta: _r, direcciones_nuevas: _n, geocodificadas: _g, ...guardar } = log;
    await db.from("sync_log").update({ ...guardar, detalle: log.detalle.slice(0, 200), estado: "error", fin: new Date().toISOString(), mensaje: m }).eq("id", fila.id);
    await db.from("integraciones").update({ estado: "error", ultimo_error: new Date().toISOString(), detalle: m }).eq("sistema", sistema);
    throw e;
  }
}
const cfgDe = async (db: any, sistema: string) => ((await db.from("integraciones").select("config").eq("sistema", sistema).maybeSingle()).data?.config) || {};
// Filtro incremental en cliente (las listas traen last_modified_time); evita depender de parámetros distintos por módulo
const recientes = (l: any[], desde?: string) => desde ? l.filter((x) => !x.last_modified_time || String(x.last_modified_time).slice(0, 10) >= desde) : l;

// Lectura completa de una tabla local en bloques de 1000 (PostgREST corta en 1000 filas por consulta).
async function todos(db: any, tabla: string, cols: string, filtro?: (q: any) => any) {
  const out: any[] = [];
  for (let desde = 0; ; desde += 1000) {
    let q = db.from(tabla).select(cols).order("id").range(desde, desde + 999); if (filtro) q = filtro(q);
    const { data, error } = await q; if (error) throw new Error(`${tabla}: ${error.message}`);
    out.push(...(data || [])); if (!data || data.length < 1000) return out;
  }
}
const igual = (local: any, m: any) => Object.keys(m).every((k) => String(local?.[k] ?? "") === String(m[k] ?? ""));
async function enParalelo<T>(xs: T[], n: number, f: (x: T) => Promise<void>) { for (let i = 0; i < xs.length; i += n) await Promise.all(xs.slice(i, i + n).map(f)); }
const PAGS_POR_LLAMADA = Number(Deno.env.get("ZOHO_PAGS_POR_LLAMADA")) || 4;   // 800 registros por invocación: cabe holgado en el límite de CPU/tiempo de la Edge Function
const ORDENES_POR_LLAMADA = Number(Deno.env.get("ZOHO_ORDENES_POR_LLAMADA")) || 25;
const PRESUPUESTO_MS = Number(Deno.env.get("ZOHO_PRESUPUESTO_MS")) || 45_000;   // F4: tiempo máximo de trabajo por llamada   // detalle de cada orden + dirección + coordenadas

// Sincronización por tramos de páginas de Zoho. Solo escribe lo nuevo (inserción en bloque) y lo que cambió (en paralelo);
// lo idéntico no se toca. Devuelve `siguiente` (página por la que seguir) hasta que no queda nada: la pantalla repite la llamada.
async function syncTramo(db: any, actor: string, o: { sistema: string; entidad: string; app: "books" | "inventory"; ruta: string; clave: string; params: Record<string, string>;
  tabla: string; idZ: string; alt: string; mapear: (x: any) => any; alInsertar?: Record<string, unknown>; conFecha?: boolean }, desde?: string, pagina = 1) {
  return conLog(db, o.sistema, o.entidad, "entrada", actor, async (log) => {
    const lista: any[] = []; let siguiente: number | null = null;
    for (let page = pagina; page < pagina + PAGS_POR_LLAMADA; page++) {
      const j = await zoho(db, o.app, o.ruta, {}, { ...o.params, page: String(page), per_page: "200" });
      lista.push(...(j[o.clave] || []));
      if (!j.page_context?.has_more_page) { siguiente = null; break; }
      siguiente = page + 1;
    }
    const filas = recientes(lista, desde).map(o.mapear);
    log.leidos = filas.length; log.detalle.push(`páginas ${pagina}–${siguiente ? siguiente - 1 : "fin"} de Zoho`);
    const locales = await todos(db, o.tabla, "*");
    const porZ = new Map(locales.filter((x: any) => x[o.idZ]).map((x: any) => [String(x[o.idZ]), x]));
    const porAlt = new Map(locales.map((x: any) => [String(x[o.alt]), x]));
    const nuevos: any[] = [], cambios: { id: string; m: any }[] = [];
    for (const m of filas) {
      const ex: any = porZ.get(String(m[o.idZ])) || porAlt.get(String(m[o.alt]));
      if (!ex) nuevos.push({ ...m, ...(o.alInsertar || {}) });
      else if (!igual(ex, m)) cambios.push({ id: ex.id, m: o.conFecha ? { ...m, updated_at: new Date().toISOString() } : m });
    }
    // Inserción en bloque, agrupando por conjunto de columnas (PostgREST rellena con NULL las que faltan en un lote mixto)
    const grupos = new Map<string, any[]>(); for (const n of nuevos) { const k = Object.keys(n).sort().join(","); grupos.set(k, [...(grupos.get(k) || []), n]); }
    for (const g of grupos.values()) for (let i = 0; i < g.length; i += 200) {
      const lote = g.slice(i, i + 200); const { error } = await db.from(o.tabla).insert(lote);
      if (!error) { log.creados += lote.length; continue; }
      for (const n of lote) { const { error: e1 } = await db.from(o.tabla).insert(n); if (e1) { log.errores++; log.detalle.push(`${n[o.alt]}: ${e1.message}`); } else log.creados++; }
    }
    await enParalelo(cambios, 8, async (c) => {
      const { error } = await db.from(o.tabla).update(c.m).eq("id", c.id);
      if (error) { log.errores++; log.detalle.push(`${c.m[o.alt]}: ${error.message}`); } else log.actualizados++;
    });
    log.siguiente = siguiente;
  });
}
async function syncClientes(db: any, actor: string, desde?: string, pagina = 1) {
  const cfg = await cfgDe(db, "zoho_books");
  return syncTramo(db, actor, { sistema: "zoho_books", entidad: "clientes", app: "books", ruta: "/contacts", clave: "contacts", params: { contact_type: "customer" },
    tabla: "clientes", idZ: "zoho_contact_id", alt: "codigo", mapear: (c) => {
      // El listado de contactos de Zoho NO trae la dirección (se pide de la ficha con completar_direcciones): un campo vacío
      // del listado no debe pisar lo que ya está guardado (16-nov-2026 borró 2.951 direcciones así).
      const m: any = mapCliente(c, cfg);
      for (const k of ["direccion", "telefono", "contacto", "ejecutivo"]) if (m[k] == null || m[k] === "") delete m[k];
      return m;
    }, alInsertar: { geo_estado: "pendiente" }, conFecha: true }, desde, pagina);
}
async function syncArticulos(db: any, actor: string, desde?: string, pagina = 1) {
  return syncTramo(db, actor, { sistema: SIS(), entidad: "articulos", app: PROD(), ruta: "/items", clave: "items", params: { filter_by: "Status.Active" },
    tabla: "articulos", idZ: "zoho_item_id", alt: "sku", mapear: (i) => {
      const m: any = mapArticulo(i);
      for (const k of ["peso_kg", "volumen_m3", "codigo_barras", "categoria"]) if (m[k] == null) delete m[k];   // no borrar datos logísticos cargados a mano
      return m;
    } }, desde, pagina);
}
// Direcciones: el listado de contactos de Zoho no las incluye, hay que pedir el detalle de cada uno. Por lotes (40 por llamada,
// 4 en paralelo) para respetar el límite de ~100 peticiones/min; la pantalla repite hasta que `quedan` = 0. Reanudable: solo toma
// clientes sin dirección y sin la marca geo_estado = 'sin_direccion' (Zoho tampoco la tiene en el detalle).
async function completarDirecciones(db: any, actor: string, lote = 40) {
  return conLog(db, "zoho_books", "direcciones", "entrada", actor, async (log) => {
    const base = () => db.from("clientes").select("id,codigo,nombre,zoho_contact_id,telefono,lat", { count: "exact" }).not("zoho_contact_id", "is", null)
      .is("direccion", null).or("geo_estado.is.null,geo_estado.neq.sin_direccion");
    const { data: pend, error } = await base().order("codigo").limit(Math.min(Math.max(lote, 1), 80));
    if (error) throw new Error(error.message);
    log.leidos = (pend || []).length; log.sin_direccion = 0; let limite = "";
    await enParalelo(pend || [], 4, async (c: any) => {
      if (limite) return;
      try {
        const det = (await zoho(db, "books", `/contacts/${c.zoho_contact_id}`)).contact || {};
        const dir = direccionDeContacto(det);
        const tel = c.telefono || (String(det.mobile || det.phone || (det.contact_persons || []).map((p: any) => p.mobile || p.phone).find(Boolean) || "").replace(/[<>]/g, "").trim() || null);
        const patch: any = dir ? (c.lat == null ? { direccion: dir, geo_estado: "pendiente" } : { direccion: dir }) : { geo_estado: "sin_direccion" };
        if (tel && !c.telefono) patch.telefono = tel;
        const { error: ue } = await db.from("clientes").update({ ...patch, updated_at: new Date().toISOString() }).eq("id", c.id);
        if (ue) { log.errores++; log.detalle.push(`${c.codigo}: ${ue.message}`); } else if (dir) log.actualizados++; else { log.sin_direccion++; log.detalle.push(`${c.nombre}: Zoho no tiene dirección`); }
      } catch (e) {
        const m = (e as any)?.message || String(e); log.errores++; log.detalle.push(`${c.codigo}: ${m}`);
        if (/l[ií]mite|limit|exceed/i.test(m)) limite = m;          // límite diario/por minuto de la API: parar el lote
      }
    });
    const { count, data: resto } = await base().limit(1);
    log.quedan = count ?? (resto || []).length;   // sin conteo exacto, al menos indica si queda alguno
    log.limite = limite || null;
  });
}
/* 7-dic-2026: los pedidos abiertos en la plataforma (sin viaje) cuya orden ya está ENTREGADA en Zoho (su envío entregado) se
   cierran como «entregado_zoho». Se consulta Zoho por ID (salesorder_ids, de 100 en 100): una orden entregada deja de salir en el
   filtro de abiertas. Una orden con envío creado pero sin entregar sigue en pedidos. */
async function cerrarEntregadas(db: any, log: any) {
  const abiertos = await todos(db, "pedidos", "id,zoho_salesorder_id,numero_so,estado,ruta_id", (q) => q.not("zoho_salesorder_id", "is", null).in("estado", [...ACTUALIZABLE]).is("ruta_id", null));
  let cerrados = 0; const ej: string[] = [];
  for (let i = 0; i < abiertos.length; i += 100) {
    const grupo = abiertos.slice(i, i + 100); const ids = grupo.map((p: any) => String(p.zoho_salesorder_id));
    const j = await zoho(db, PROD(), "/salesorders", {}, { salesorder_ids: ids.join(","), per_page: "200" });
    const porId = new Map<string, any>((j.salesorders || []).map((s: any) => [String(s.salesorder_id), s]));
    for (const p of grupo) {
      const s = porId.get(String(p.zoho_salesorder_id)); if (!s) continue;      // no vino: no se toca (no hay certeza)
      const motivo = ordenEntregada(s); if (!motivo) continue;
      const { error } = await db.from("pedidos").update({ estado: "entregado_zoho", causa: `Orden ${motivo}: no se planifica`, updated_at: new Date().toISOString() }).eq("id", p.id).in("estado", [...ACTUALIZABLE]).is("ruta_id", null);
      if (!error) { cerrados++; if (ej.length < 5) ej.push(p.numero_so); } else log.errores++;
    }
  }
  log.detalle.push(`${cerrados} pedidos abiertos cerrados porque su orden ya está entregada en Zoho${ej.length ? ` (p. ej. ${ej.join(", ")})` : ""} · revisados ${abiertos.length}`);
}
/* Ruta preestablecida + dirección de entrega (cliente_direcciones, coordenadas si es nueva) + guardado atómico (RPC).
   Común a órdenes (unidad «orden») y paquetes (unidad «paquete»). det = detalle de la orden de venta. */
async function guardarPedidoZoho(db: any, det: any, m: any, cid: string, c: { zonas: any[]; nomCli: Map<string, string>; cfgR: any; geo: any; log: any }, fuenteRuta: any = null) {
  const { zonas, nomCli, cfgR, geo, log } = c;
  if (m.omitidas?.length) log.detalle.push(`${m.pedido.numero_so}: ${m.omitidas.length} línea(s) sin artículo en Zoho omitidas (${m.omitidas.join(", ")})`);
  // Ruta preestablecida. 7-dic (Miguel, CD-PQT-55802): el paquete tiene su propio campo «Rutas» y manda sobre el de la orden
  // (la orden puede decir Ruta 1 y el paquete salir por Ruta 2). Si el paquete no trae ruta reconocible, se usa la de la orden.
  const rp = fuenteRuta ? rutaDeOrden(fuenteRuta, zonas, cfgR) : null;
  const ru = rp && rp.zona_codigo ? rp : rutaDeOrden(det, zonas, cfgR);
  Object.assign(m.pedido, { ruta_zoho: ru.ruta_zoho, zona_codigo: ru.zona_codigo });
  if (!ru.zona_codigo) { log.sin_ruta++; log.detalle.push(`${m.pedido.numero_so}: ${ru.ruta_zoho ? `ruta «${ru.ruta_zoho}» no reconocida` : "sin ruta en Zoho"}`); }
  else if (ru.varias.length > 1) log.detalle.push(`${m.pedido.numero_so}: tiene ${ru.varias.length} rutas en Zoho, se tomó «${ru.ruta_zoho}»`);
  // Dirección de entrega de esta orden → cliente_direcciones (+ coordenadas si es nueva)
  const de = direccionEntrega(det, cfgR);
  if (!de) { log.sin_direccion++; log.detalle.push(`${m.pedido.numero_so}: la orden no trae dirección de envío`); }
  else {
    const { data: dir, error: de1 } = await db.rpc("zoho_guardar_direccion", { cliente: cid, d: de });
    if (de1 || !dir) { log.errores++; log.detalle.push(`${m.pedido.numero_so}: dirección no guardada (${de1?.message || "sin respuesta"})`); }
    else {
      (m.pedido as any).direccion_id = dir.id; (m.pedido as any).direccion_entrega = dir.direccion;
      if (dir.nueva) log.direcciones_nuevas++;
      const zona = zonas.find((z: any) => z.codigo === ru.zona_codigo);
      const retiro = ru.zona_codigo === "R9" || zona?.tipo === "retiro";       // retiro en bodega: no hace falta coordenada
      if (dir.lat == null && dir.geo_estado === "pendiente" && !retiro && geoProveedor() && !geo.corte && geo.hechas < geo.cupo) {
        geo.hechas++;
        try {
          const res = await resolver(dir.atencion || nomCli.get(cid) || "", dir.direccion);
          const { error: ge2 } = await db.from("cliente_direcciones").update({ ...patchGeo(res), geo_at: new Date().toISOString(), updated_at: new Date().toISOString() }).eq("id", dir.id);
          if (!ge2) log.geocodificadas++;
        } catch (e) { const msg = (e as any)?.message || String(e); log.detalle.push(`${m.pedido.numero_so}: coordenadas ${msg}`); if (esCorte(msg)) geo.corte = msg; }
      }
    }
  }
  // ZOH-001: cabecera + líneas en una transacción (RPC). Si algo falla, la orden queda como estaba (o no se crea).
  const { data: g, error: ge } = await db.rpc("zoho_guardar_pedido", { pedido: m.pedido, lineas: m.lineas.map(({ conocido: _c, ...l }: any) => l) });
  if (ge) { log.errores++; log.detalle.push(`${m.pedido.numero_so}: ${ge.message} (no se modificó nada)`); return; }
  g?.nuevo ? log.creados++ : log.actualizados++;
  // 10-dic-2026 (Miguel): «Método de entrega» de la ORDEN DE VENTA. En la Ruta 9 trae «Empresa de encomienda / Dirección» y el
  // disparador tr_pedido_encomienda pone el destino del paquete en esa encomienda (catálogo «encomiendas»).
  const met = String(det?.delivery_method ?? "").replace(/\s+/g, " ").trim().slice(0, 500) || null;
  if (g?.id) { const { error: me } = await db.from("pedidos").update({ metodo_entrega_orden: met }).eq("id", g.id); if (me) log.detalle.push(`${m.pedido.numero_so}: método de entrega no guardado (${me.message})`); }
  if (ru.zona_codigo === "R9" && !(met && met.includes("/"))) log.detalle.push(`${m.pedido.numero_so}: Ruta 9 sin «Empresa de encomienda / Dirección» en el método de entrega de la orden${met ? ` (trae «${met.slice(0, 60)}»)` : " (vacío en Zoho)"}`);
  // Ya trae la encomienda: si estaba en excepción por faltarle, vuelve a «por validar» (la validación automática lo procesa)
  if (g?.id && ru.zona_codigo === "R9" && met && met.includes("/")) {
    const { data: lib } = await db.from("pedidos").update({ estado: "pendiente_validar", causa: null, updated_at: new Date().toISOString() }).eq("id", g.id).eq("estado", "en_excepcion").is("ruta_id", null).like("causa", "Ruta 9 (encomiendas)%").select("id");
    if (lib?.length) log.detalle.push(`${m.pedido.numero_so}: Ruta 9 con encomienda «${met.slice(0, 60)}»: sale de excepción y queda por validar`);
  }
}
/* F6 (8-dic-2026): un cliente nuevo en Zoho (p. ej. creado hoy) no estaba en la plataforma hasta la próxima sincronización de
   clientes y su orden/paquete fallaba («cliente no sincronizado»). Ahora se trae su ficha en ese momento y se crea. */
async function clienteBajoDemanda(db: any, customerId: string, cli: Map<string, string>, nomCli: Map<string, string>, log: any): Promise<string | null> {
  if (!customerId) return null;
  try {
    const c = (await zoho(db, "books", `/contacts/${customerId}`))?.contact; if (!c || String(c.contact_id) !== String(customerId) || !(c.contact_name || c.company_name)) return null;
    const m: any = mapCliente(c, await cfgDe(db, "zoho_books")); const dir = direccionDeContacto(c); if (dir) m.direccion = dir;
    // Puede existir ya por código (cargado a mano o de otra corrida): se enlaza en vez de duplicar.
    const { data: ya } = await db.from("clientes").select("id,nombre").or(`zoho_contact_id.eq.${m.zoho_contact_id},codigo.eq.${String(m.codigo).replace(/[,()]/g, "")}`).limit(1).maybeSingle();
    const { data, error } = ya
      ? await db.from("clientes").update({ ...m, updated_at: new Date().toISOString() }).eq("id", ya.id).select("id,nombre").single()
      : await db.from("clientes").insert({ ...m, geo_estado: "pendiente" }).select("id,nombre").single();
    if (error || !data) { log.detalle.push(`cliente ${customerId}: no se pudo crear (${error?.message || "sin respuesta"})`); return null; }
    cli.set(String(customerId), String(data.id)); nomCli.set(String(data.id), String(data.nombre || "")); log.detalle.push(`cliente ${data.nombre} traído de Zoho al importar su orden`);
    return String(data.id);
  } catch (e) { log.detalle.push(`cliente ${customerId}: ${(e as any)?.message || e}`); return null; }
}
async function syncPedidos(db: any, actor: string, desde?: string, pagina = 1) {
  const cfg = await cfgDe(db, SIS());
  if (PROD() === "inventory" && String(cfg.unidad_planificacion || "") === "paquete") return syncPaquetes(db, actor, cfg, pagina);
  return conLog(db, SIS(), "pedidos", "entrada", actor, async (log) => {
    // Inventory: Status.Confirmed (la facturación no cambia el estado de la orden). Solo Books: Status.Open, configurable con
    // config.filtros_pedidos = ["Status.Open","Status.PartiallyInvoiced","Status.Invoiced"] si facturan antes de despachar.
    const filtros: string[] = PROD() === "inventory" ? ["Status.Confirmed"] : (Array.isArray(cfg.filtros_pedidos) && cfg.filtros_pedidos.length ? cfg.filtros_pedidos : ["Status.Open"]);
    const corte = new Date(Date.now() - (Number(cfg.dias_pedidos) || 30) * 86400_000).toISOString().slice(0, 10);   // no traer órdenes viejas olvidadas
    const vistos = new Set<string>(); const lista: any[] = []; let omitidas = 0; const estados: Record<string, number> = {};
    // 7-dic: en Inventory también las órdenes con envío creado y aún sin entregar (Status.Shipped / PartiallyShipped). Si Zoho no
    // acepta alguno de esos filtros se ignora (el de confirmadas es el que manda).
    const extra = PROD() === "inventory" ? ["Status.Shipped", "Status.PartiallyShipped"] : [];
    const listas: any[][] = [];
    for (const f of filtros) listas.push(await paginar(db, PROD(), "/salesorders", "salesorders", { filter_by: f }, 20));
    for (const f of extra) { try { listas.push(await paginar(db, PROD(), "/salesorders", "salesorders", { filter_by: f }, 20)); } catch (e) { log.detalle.push(`filtro ${f} no disponible en Zoho: ${(e as any)?.message || e}`); } }
    for (const s of recientes(listas.flat(), desde)) {
      const st = String(s.status || "?"); estados[st] = (estados[st] || 0) + 1;
      if (ordenEntregada(s)) { omitidas++; continue; }                   // ya entregada en Zoho: no se planifica
      if (!vistos.has(String(s.salesorder_id)) && String(s.date || "9999") >= corte) { vistos.add(String(s.salesorder_id)); lista.push(s); }
    }
    if (pagina === 1) {
      log.detalle.push(`estados en Zoho: ${Object.entries(estados).map(([k, v]) => `${k} ${v}`).join(", ") || "—"} · ${omitidas} ya entregadas (no se traen)`);
      await cerrarEntregadas(db, log);
    }
    // Por tramos (como clientes y artículos): cada llamada procesa ORDENES_POR_LLAMADA órdenes y devuelve `siguiente`;
    // la pantalla repite. Una sola llamada con >100 órdenes nuevas + coordenadas superaba el límite de la Edge Function.
    lista.sort((a, b) => String(a.salesorder_id).localeCompare(String(b.salesorder_id)));
    const total = lista.length, ini = (Math.max(1, pagina) - 1) * ORDENES_POR_LLAMADA;
    const tramo = lista.slice(ini, ini + ORDENES_POR_LLAMADA);
    log.siguiente = ini + ORDENES_POR_LLAMADA < total ? pagina + 1 : null;
    log.leidos = tramo.length; log.detalle.push(`órdenes ${total ? ini + 1 : 0}–${ini + tramo.length} de ${total}`);
    const [clientes, arts, existentes, zonas] = await Promise.all([      // lectura completa: con más de 1000 clientes la consulta simple se cortaba
      todos(db, "clientes", "id,zoho_contact_id,nombre", (q) => q.not("zoho_contact_id", "is", null)), todos(db, "articulos", "id,sku,peso_kg,volumen_m3,unidades_por_caja"),
      todos(db, "pedidos", "id,zoho_salesorder_id,estado,ruta_id", (q) => q.not("zoho_salesorder_id", "is", null)), todos(db, "zonas", "id,codigo,zoho_valor,tipo,activa")]);
    const cli = new Map<string, string>((clientes || []).map((c: any) => [String(c.zoho_contact_id), String(c.id)]));
    const nomCli = new Map<string, string>((clientes || []).map((c: any) => [String(c.id), String(c.nombre || "")]));
    const cfgB = await cfgDe(db, "zoho_books");                            // campo_ruta / campo_direccion_entrega pueden vivir en cualquiera de las dos
    const cfgR = { ...cfgB, ...cfg };
    const geo = { cupo: Math.min(Number(cfgR.geo_por_sync ?? 15), 15), hechas: 0, corte: "" };   // el resto: «Calcular coordenadas»
    log.sin_ruta = 0; log.sin_direccion = 0; log.direcciones_nuevas = 0; log.geocodificadas = 0;
    const art: Record<string, any> = {}; (arts || []).forEach((a: any) => art[a.sku] = a);
    const ex = new Map((existentes || []).map((p: any) => [p.zoho_salesorder_id, p]));
    for (const s of tramo) {
      const prev: any = ex.get(String(s.salesorder_id));
      if (prev && !ACTUALIZABLE.has(prev.estado)) continue;              // ya planificado o en ruta: manda la operación
      const cid = cli.get(String(s.customer_id)) || await clienteBajoDemanda(db, String(s.customer_id || ""), cli, nomCli, log);
      if (!cid) { log.errores++; log.detalle.push(`${s.salesorder_number}: cliente ${s.customer_name} no sincronizado (ejecuta clientes primero)`); continue; }
      const det = (await zoho(db, PROD(), `/salesorders/${s.salesorder_id}`)).salesorder;
      const fuera = ordenDevuelta(det) || ordenEntregada(det);               // 7-dic: devuelta, nota de crédito o enviada y pagada
      if (fuera) {
        if (prev) { const { error: fe } = await db.from("pedidos").update({ estado: "entregado_zoho", causa: `Orden ${fuera}: no se planifica`, updated_at: new Date().toISOString() }).eq("id", prev.id).in("estado", [...ACTUALIZABLE]).is("ruta_id", null); if (!fe) log.actualizados++; }
        log.detalle.push(`${s.salesorder_number}: ${fuera}, fuera de planificación`); continue;
      }
      const m = mapPedido(det, cid, art, cfg);
      if (m.desconocidos.length) { log.errores++; log.detalle.push(`${m.pedido.numero_so}: artículos sin sincronizar ${m.desconocidos.join(", ")}`); continue; }
      await guardarPedidoZoho(db, det, m, cid, { zonas, nomCli, cfgR, geo, log });
    }
  });
}
/* ===================== PAQUETES (7-dic-2026, Miguel: «la unidad es por paquete») =====================
   Con integraciones.zoho_inventory.config.unidad_planificacion = "paquete": cada paquete de Zoho (CD-PQT-…) cuyo envío NO esté
   entregado es un pedido DGP (numero_so «OV · PQT», líneas = cantidades empacadas). Ver mapPaquete / paqueteFuera.
   1) Listado de paquetes de los últimos dias_pedidos días (más recientes primero; se corta al pasar la fecha).
   2) Tramo 1: cierra los pedidos abiertos cuyo paquete ya se entregó o quedó fuera (anulada / pagada con envío despachado, por
      lote de órdenes), y las órdenes antiguas (unidad «orden», sin paquete) que ya no tienen paquete pendiente.
   3) Por tramos de ORDENES_POR_LLAMADA: paquetes nuevos o modificados en Zoho → detalle del paquete + de la orden → guardar.
      Una orden ya planificada como orden (en viaje o entregada) no se duplica con sus paquetes. */
async function listarPaquetes(db: any, corte: string) {
  const out: any[] = [];
  for (let page = 1; page <= 30; page++) {
    const j = await zoho(db, "inventory", "/packages", {}, { page: String(page), per_page: "200", sort_column: "date", sort_order: "D" });
    const l = j.packages || []; out.push(...l);
    if (!j.page_context?.has_more_page || !l.length || String(l[l.length - 1].date || "") < corte) break;
  }
  return out.filter((x) => String(x.date || "") >= corte);
}
async function syncPaquetes(db: any, actor: string, cfg: any, pagina = 1) {
  return conLog(db, "zoho_inventory", "pedidos", "entrada", actor, async (log) => {
    const corte = new Date(Date.now() - (Number(cfg.dias_pedidos) || 30) * 86400_000).toISOString().slice(0, 10);
    const lista = await listarPaquetes(db, corte);
    const ahora = () => new Date().toISOString();
    const existentes = await todos(db, "pedidos", "id,zoho_salesorder_id,zoho_package_id,zoho_modificado,estado,ruta_id,numero_so,zona_codigo,encomienda_id", (q) => q.not("zoho_salesorder_id", "is", null));
    const porPkg = new Map<string, any>(existentes.filter((p: any) => p.zoho_package_id).map((p: any) => [String(p.zoho_package_id), p]));
    const soloOrden = existentes.filter((p: any) => !p.zoho_package_id);
    const ordenPlanificada = new Set(soloOrden.filter((p: any) => !ACTUALIZABLE.has(p.estado) && p.estado !== "entregado_zoho").map((p: any) => String(p.zoho_salesorder_id)));
    const cerrar = async (id: string, causa: string) => { const { error } = await db.from("pedidos").update({ estado: "entregado_zoho", causa, updated_at: ahora() }).eq("id", id).in("estado", [...ACTUALIZABLE]).is("ruta_id", null); return !error; };
    const vivos = lista.filter((x: any) => String(x.status || "").toLowerCase() !== "delivered" && !ordenPlanificada.has(String(x.salesorder_id)));
    if (pagina === 1) {
      const hist: Record<string, number> = {}; lista.forEach((x: any) => hist[x.status] = (hist[x.status] || 0) + 1);
      log.detalle.push(`paquetes en Zoho desde ${corte}: ${Object.entries(hist).map(([k, v]) => `${k} ${v}`).join(", ") || "—"}`);
      let cerrados = 0;
      // a) paquetes entregados en Zoho
      const enLista = new Map<string, any>(lista.map((x: any) => [String(x.package_id), x]));
      for (const p of porPkg.values()) {
        if (!ACTUALIZABLE.has(p.estado) || p.ruta_id) continue;
        const x = enLista.get(String(p.zoho_package_id));
        if (x && String(x.status).toLowerCase() === "delivered" && await cerrar(p.id, `Paquete entregado en Zoho: no se planifica`)) cerrados++;
      }
      // b) anulada o pagada con envío despachado: estado de la orden por lote (salesorder_ids, de 100 en 100)
      const abiertos = [...porPkg.values()].filter((p: any) => ACTUALIZABLE.has(p.estado) && !p.ruta_id);
      const sos = [...new Set(abiertos.map((p: any) => String(p.zoho_salesorder_id)))];
      const ord = new Map<string, any>();
      for (let i = 0; i < sos.length; i += 100) { const j = await zoho(db, "inventory", "/salesorders", {}, { salesorder_ids: sos.slice(i, i + 100).join(","), per_page: "200" }); (j.salesorders || []).forEach((o: any) => ord.set(String(o.salesorder_id), o)); }
      for (const p of abiertos) {
        const o = ord.get(String(p.zoho_salesorder_id)); const x = enLista.get(String(p.zoho_package_id)); if (!o || !x) continue;
        const f = paqueteFuera(x, o); if (f && await cerrar(p.id, `Paquete fuera de planificación: ${f}`)) cerrados++;
      }
      // c) órdenes importadas como orden (antes del 7-dic) que ya no tienen paquete pendiente
      const soVivos = new Set(vivos.map((x: any) => String(x.salesorder_id)));
      for (const p of soloOrden) if (ACTUALIZABLE.has(p.estado) && !p.ruta_id && !soVivos.has(String(p.zoho_salesorder_id)) && await cerrar(p.id, "La orden no tiene paquete pendiente de entregar en Zoho (se planifica por paquete)")) cerrados++;
      log.detalle.push(`${cerrados} pedidos abiertos cerrados (entregados o fuera de planificación en Zoho)`);
    }
    // Solo paquetes nuevos o modificados en Zoho (o aún sin pedido); el resto ya está al día.
    // Se pagina sobre la lista estable de paquetes vivos (ordenada por id); en cada tramo solo se procesan los que cambiaron.
    // (Paginar sobre «pendientes» saltaba paquetes: la lista se encoge a medida que se guardan.)
    // 10-dic-2026: un paquete de la Ruta 9 sin encomienda se relee siempre: el «Método de entrega» se corrige en la ORDEN y eso
    // no cambia la fecha de modificación del paquete (CD-PQT-56125 quedó sin releer).
    const aldia = (x: any) => { const p = porPkg.get(String(x.package_id)); return !!p && (!ACTUALIZABLE.has(p.estado) || (String(p.zoho_modificado || "") === String(x.last_modified_time || "") && !(p.zona_codigo === "R9" && !p.encomienda_id && !p.ruta_id))); };
    vivos.sort((a: any, b: any) => String(a.package_id).localeCompare(String(b.package_id)));
    const total = vivos.length, ini = (Math.max(1, pagina) - 1) * ORDENES_POR_LLAMADA;
    const tramo = vivos.slice(ini, ini + ORDENES_POR_LLAMADA).filter((x: any) => !aldia(x));
    log.siguiente = ini + ORDENES_POR_LLAMADA < total ? pagina + 1 : null;
    log.leidos = tramo.length; log.detalle.push(`paquetes pendientes de entregar: ${total} · tramo ${total ? ini + 1 : 0}–${Math.min(ini + ORDENES_POR_LLAMADA, total)} · por actualizar ${tramo.length}`);
    if (!tramo.length) return;
    const r = await procesarPaquetes(db, log, tramo, porPkg, cfg, cerrar);
    if (r.agotado) log.siguiente = r.hechos ? pagina : log.siguiente;
  });
}
/* Guarda los paquetes de `tramo` (nuevos o modificados en Zoho): detalle del paquete + de la orden → pedido DGP. Lo usan la
   sincronización completa (syncPaquetes, por páginas) y la ligera (syncPaquetesDelta, 10-dic). Corta al pasar PRESUPUESTO_MS. */
async function procesarPaquetes(db: any, log: any, tramo: any[], porPkg: Map<string, any>, cfg: any, cerrar: (id: string, causa: string) => Promise<boolean>) {
    const [clientes, arts, zonas, cfgB] = await Promise.all([todos(db, "clientes", "id,zoho_contact_id,nombre", (q) => q.not("zoho_contact_id", "is", null)), todos(db, "articulos", "id,sku,peso_kg,volumen_m3,unidades_por_caja"), todos(db, "zonas", "id,codigo,zoho_valor,tipo,activa"), cfgDe(db, "zoho_books")]);
    const cli = new Map<string, string>(clientes.map((c: any) => [String(c.zoho_contact_id), String(c.id)]));
    const nomCli = new Map<string, string>(clientes.map((c: any) => [String(c.id), String(c.nombre || "")]));
    const art: Record<string, any> = {}; arts.forEach((a: any) => art[a.sku] = a);
    const cfgR = { ...cfgB, ...cfg }; const geo = { cupo: Math.min(Number(cfgR.geo_por_sync ?? 15), 15), hechas: 0, corte: "" };
    log.sin_ruta = 0; log.sin_direccion = 0; log.direcciones_nuevas = 0; log.geocodificadas = 0;
    const ordenes = new Map<string, any>();
    // F4 (8-dic-2026): presupuesto de tiempo. Una Edge Function se corta a los ~150 s (546) y en promedio la llamada tardaba 15 s
    // con picos de 67–84 s. Al pasar PRESUPUESTO_MS se deja el resto del tramo para la siguiente llamada (misma página: los ya
    // guardados quedan al día y se saltan). Si en esta llamada no avanzó ninguno, se pasa de página para no quedar en bucle.
    const t0 = Date.now(); let hechos = 0;
    for (const x of tramo) {
      if (Date.now() - t0 > PRESUPUESTO_MS) { log.detalle.push(`tiempo agotado tras ${hechos} paquete(s): el resto sigue en la próxima llamada`); return { hechos, agotado: true }; }
      const etq = `${x.salesorder_number} · ${x.package_number}`;
      const cid = cli.get(String(x.customer_id)) || await clienteBajoDemanda(db, String(x.customer_id || ""), cli, nomCli, log);
      if (!cid) { log.errores++; log.detalle.push(`${etq}: cliente ${x.customer_name} no sincronizado (ejecuta clientes primero)`); continue; }
      try {
        if (!ordenes.has(String(x.salesorder_id))) ordenes.set(String(x.salesorder_id), (await zoho(db, "inventory", `/salesorders/${x.salesorder_id}`)).salesorder);
        const det = ordenes.get(String(x.salesorder_id));
        const pk = (await zoho(db, "inventory", `/packages/${x.package_id}`)).package;
        const fuera = paqueteFuera(pk, det);
        if (fuera) { const p = porPkg.get(String(x.package_id)); if (p && await cerrar(p.id, `Paquete fuera de planificación: ${fuera}`)) log.actualizados++; log.detalle.push(`${etq}: ${fuera}, fuera de planificación`); continue; }
        const m = mapPaquete(det, { ...x, ...pk, last_modified_time: x.last_modified_time }, cid, art, cfg);
        if (m.desconocidos.length) { log.errores++; log.detalle.push(`${etq}: artículos sin sincronizar ${m.desconocidos.join(", ")}`); continue; }
        if (!m.lineas.length) { log.errores++; log.detalle.push(`${etq}: el paquete no trae líneas`); continue; }
        await guardarPedidoZoho(db, det, m, cid, { zonas, nomCli, cfgR, geo, log }, { ...pk, ...x }); hechos++;
      } catch (e) { log.errores++; log.detalle.push(`${etq}: ${(e as any)?.message || e}`); }
    }
    return { hechos, agotado: false };
}
/* ===================== SINCRONIZACIÓN LIGERA DE PAQUETES (10-dic-2026, fase 3 · F6) =====================
   La completa (clientes → artículos → paquetes → compras → coordenadas) tarda 5–6 min y lista todos los paquetes de 30 días.
   Esta solo pide a Zoho los paquetes modificados desde la última pasada correcta (menos 10 min de solape), ordenados por
   last_modified_time, y procesa los que cambiaron: nuevos, modificados o entregados. Si Zoho no respeta el orden pedido, revisa
   la lista completa (más lento, pero no pierde cambios). Queda en sync_log con sistema «zoho_delta» (no se mezcla con la
   completa ni con el botón «Actualizar de Zoho»). La completa sigue corriendo dos veces al día como red de seguridad: lo que
   cambia solo en la orden (p. ej. una nota de crédito sin tocar el paquete) lo recoge ella. */
const fechaZ = (x: any) => { const t = Date.parse(String(x || "").replace(/([+-]\d{2})(\d{2})$/, "$1:$2")); return isNaN(t) ? 0 : t; };
async function syncPaquetesDelta(db: any, actor: string, cfg: any) {
  return conLog(db, "zoho_delta", "paquetes", "entrada", actor, async (log) => {
    const { data: ult } = await db.from("sync_log").select("inicio").eq("sistema", "zoho_delta").eq("estado", "ok").not("fin", "is", null).order("inicio", { ascending: false }).limit(1);
    const desdeMs = Math.max(ult && ult[0] ? Date.parse(ult[0].inicio) - 10 * 60_000 : 0, Date.now() - 24 * 3600_000);
    const corte = new Date(Date.now() - (Number(cfg.dias_pedidos) || 30) * 86400_000).toISOString().slice(0, 10);
    let cambiados: any[] = [], ordenado = true, prev = Infinity, paginas = 0;
    for (let page = 1; page <= 10; page++) {
      const j = await zoho(db, "inventory", "/packages", {}, { page: String(page), per_page: "200", sort_column: "last_modified_time", sort_order: "D" }); paginas++;
      const l = j.packages || [];
      for (const x of l) { const t = fechaZ(x.last_modified_time); if (t > prev + 1000) ordenado = false; prev = Math.min(prev, t); if (t >= desdeMs) cambiados.push(x); }
      if (!ordenado || !j.page_context?.has_more_page || !l.length || fechaZ(l[l.length - 1].last_modified_time) < desdeMs) break;
    }
    if (!ordenado) {
      log.detalle.push("Zoho no devolvió los paquetes ordenados por última modificación: se revisa la lista completa de la ventana");
      cambiados = (await listarPaquetes(db, corte)).filter((x: any) => fechaZ(x.last_modified_time) >= desdeMs);
    }
    cambiados = cambiados.filter((x: any) => String(x.date || "") >= corte);
    log.detalle.push(`cambios desde ${new Date(desdeMs).toISOString()}: ${cambiados.length} paquete(s) · ${paginas} página(s) leídas`);
    if (!cambiados.length) return;
    const ids = [...new Set(cambiados.map((x: any) => String(x.package_id)))], sos = [...new Set(cambiados.map((x: any) => String(x.salesorder_id)))];
    const existentes: any[] = [], soloOrden: any[] = [];
    for (let i = 0; i < ids.length; i += 150) { const { data } = await db.from("pedidos").select("id,zoho_salesorder_id,zoho_package_id,zoho_modificado,estado,ruta_id,numero_so").in("zoho_package_id", ids.slice(i, i + 150)); existentes.push(...(data || [])); }
    for (let i = 0; i < sos.length; i += 150) { const { data } = await db.from("pedidos").select("id,zoho_salesorder_id,estado").in("zoho_salesorder_id", sos.slice(i, i + 150)).is("zoho_package_id", null); soloOrden.push(...(data || [])); }
    const porPkg = new Map<string, any>(existentes.map((p: any) => [String(p.zoho_package_id), p]));
    const ordenPlanificada = new Set(soloOrden.filter((p: any) => !ACTUALIZABLE.has(p.estado) && p.estado !== "entregado_zoho").map((p: any) => String(p.zoho_salesorder_id)));
    const cerrar = async (id: string, causa: string) => { const { error } = await db.from("pedidos").update({ estado: "entregado_zoho", causa, updated_at: new Date().toISOString() }).eq("id", id).in("estado", [...ACTUALIZABLE]).is("ruta_id", null); return !error; };
    let cerrados = 0;
    for (const x of cambiados) {   // entregados en Zoho: se cierran si siguen abiertos y sin camión
      if (String(x.status || "").toLowerCase() !== "delivered") continue;
      const p = porPkg.get(String(x.package_id)); if (p && ACTUALIZABLE.has(p.estado) && !p.ruta_id && await cerrar(p.id, "Paquete entregado en Zoho: no se planifica")) cerrados++;
    }
    if (cerrados) { log.actualizados += cerrados; log.detalle.push(`${cerrados} pedido(s) cerrados: entregados en Zoho`); }
    // 10-dic-2026: un paquete de la Ruta 9 sin encomienda se relee siempre: el «Método de entrega» se corrige en la ORDEN y eso
    // no cambia la fecha de modificación del paquete (CD-PQT-56125 quedó sin releer).
    const aldia = (x: any) => { const p = porPkg.get(String(x.package_id)); return !!p && (!ACTUALIZABLE.has(p.estado) || (String(p.zoho_modificado || "") === String(x.last_modified_time || "") && !(p.zona_codigo === "R9" && !p.encomienda_id && !p.ruta_id))); };
    const tramo = cambiados.filter((x: any) => String(x.status || "").toLowerCase() !== "delivered" && !ordenPlanificada.has(String(x.salesorder_id)) && !aldia(x));
    log.leidos = tramo.length; log.detalle.push(`por crear o actualizar: ${tramo.length}`);
    if (!tramo.length) return;
    const r = await procesarPaquetes(db, log, tramo, porPkg, cfg, cerrar);
    if (r.agotado) { log.errores++; log.detalle.push(`quedan ${tramo.length - r.hechos} paquete(s) para la próxima pasada (se repiten: esta no cuenta como correcta)`); }
  });
}
/* 7-dic-2026 (Miguel): «agrega al sistema todos los paquetes que fueron entregados hoy en Zoho y no están en la plataforma».
   Para registro: se importan como cualquier paquete (cliente, líneas, ruta y dirección) y quedan directamente «entregado_zoho»
   (no se planifican). Entregado ese día = paquete «delivered» cuya fecha de entrega del envío (o, sin ella, su última
   modificación) es la fecha pedida (hora de Panamá). Idempotente: un paquete que ya está en la plataforma no se toca. */
async function importarEntregados(db: any, actor: string, fecha: string) {
  const cfg = await cfgDe(db, "zoho_inventory");
  return conLog(db, "zoho_inventory", "pedidos", "entrada", actor, async (log) => {
    const corte = new Date(Date.parse(fecha + "T12:00:00Z") - 30 * 86400_000).toISOString().slice(0, 10);
    const lista = (await listarPaquetes(db, corte)).filter((x: any) => String(x.status || "").toLowerCase() === "delivered"
      && (String(x.shipment_date || "") === fecha || String(x.last_modified_time || "").slice(0, 10) === fecha));
    const ya = new Set((await todos(db, "pedidos", "zoho_package_id", (q) => q.not("zoho_package_id", "is", null))).map((p: any) => String(p.zoho_package_id)));
    const nuevos = lista.filter((x: any) => !ya.has(String(x.package_id)));
    log.detalle.push(`paquetes entregados con movimiento el ${fecha}: ${lista.length} · ya en la plataforma ${lista.length - nuevos.length} · por revisar ${nuevos.length}`);
    if (!nuevos.length) return;
    const [clientes, arts, zonas, cfgB] = await Promise.all([todos(db, "clientes", "id,zoho_contact_id,nombre", (q) => q.not("zoho_contact_id", "is", null)), todos(db, "articulos", "id,sku,peso_kg,volumen_m3,unidades_por_caja"), todos(db, "zonas", "id,codigo,zoho_valor,tipo,activa"), cfgDe(db, "zoho_books")]);
    const cli = new Map<string, string>(clientes.map((c: any) => [String(c.zoho_contact_id), String(c.id)]));
    const nomCli = new Map<string, string>(clientes.map((c: any) => [String(c.id), String(c.nombre || "")]));
    const art: Record<string, any> = {}; arts.forEach((a: any) => art[a.sku] = a);
    const cfgR = { ...cfgB, ...cfg }; const geo = { cupo: 0, hechas: 0, corte: "no geocodificar: paquete ya entregado" };
    log.sin_ruta = 0; log.sin_direccion = 0; log.direcciones_nuevas = 0; log.geocodificadas = 0;
    const ordenes = new Map<string, any>(); let omitidos = 0;
    for (const x of nuevos.slice(0, 60)) {
      const etq = `${x.salesorder_number} · ${x.package_number}`;
      const cid = cli.get(String(x.customer_id)) || await clienteBajoDemanda(db, String(x.customer_id || ""), cli, nomCli, log);
      if (!cid) { log.errores++; log.detalle.push(`${etq}: cliente ${x.customer_name} no sincronizado`); continue; }
      try {
        const pk = (await zoho(db, "inventory", `/packages/${x.package_id}`)).package || {};
        const entrega = String(pk.shipment_delivered_date || pk.shipment_order?.shipment_delivered_date || "").slice(0, 10);
        if (entrega && entrega !== fecha) { omitidos++; continue; }               // se entregó otro día (solo se modificó hoy)
        if (!ordenes.has(String(x.salesorder_id))) ordenes.set(String(x.salesorder_id), (await zoho(db, "inventory", `/salesorders/${x.salesorder_id}`)).salesorder);
        const det = ordenes.get(String(x.salesorder_id));
        const m = mapPaquete(det, { ...x, ...pk, last_modified_time: x.last_modified_time }, cid, art, cfg);
        if (m.desconocidos.length) { log.errores++; log.detalle.push(`${etq}: artículos sin sincronizar ${m.desconocidos.join(", ")}`); continue; }
        if (!m.lineas.length) { log.errores++; log.detalle.push(`${etq}: el paquete no trae líneas`); continue; }
        const antes = log.creados + log.actualizados; await guardarPedidoZoho(db, det, m, cid, { zonas, nomCli, cfgR, geo, log }, { ...pk, ...x });
        if (log.creados + log.actualizados > antes) {
          const { error } = await db.from("pedidos").update({ estado: "entregado_zoho", envio_estado: "delivered", causa: `Entregado en Zoho el ${entrega || fecha} (${limpioTxt(pk.shipment_number || pk.shipment_order?.shipment_number || "")} · ${limpioTxt(pk.delivery_method || pk.shipment_order?.delivery_method || "")}): importado para registro, no se planifica`, updated_at: new Date().toISOString() }).eq("zoho_package_id", String(x.package_id)).in("estado", [...ACTUALIZABLE]).is("ruta_id", null);
          if (error) { log.errores++; log.detalle.push(`${etq}: importado pero no se pudo cerrar (${error.message})`); } else log.detalle.push(`${etq}: importado como entregado`);
        }
      } catch (e) { log.errores++; log.detalle.push(`${etq}: ${(e as any)?.message || e}`); }
    }
    if (omitidos) log.detalle.push(`${omitidos} entregados otro día (solo se modificaron el ${fecha}): no se importan`);
    if (nuevos.length > 60) { log.siguiente = 2; log.detalle.push(`quedan ${nuevos.length - 60}: vuelve a ejecutar`); }
    log.leidos = Math.min(nuevos.length, 60);
  });
}
const limpioTxt = (s: unknown) => String(s ?? "").replace(/[<>]/g, "").replace(/\s+/g, " ").trim();
/* ===================== COMPRAS (3-dic-2026) =====================
   1) Proveedores con su ruta (campo «Rutas» del contacto en Zoho). 2) Órdenes de compra abiertas de los proveedores con ruta de
   camión → compras (pendiente). Planificación las mete solas como parada de recogida en el viaje de esa ruta. Una orden que se
   recibió en Zoho sin pasar por aquí se cierra. Por tramos: el detalle de cada orden es una llamada; COMPRAS_POR_LLAMADA por vez. */
async function syncCompras(db: any, actor: string, pagina = 1) {
  const { data: rg } = await db.from("reglas").select("valor").eq("clave", "compras").maybeSingle();
  const regla: any = rg?.valor || {}; if (regla.activo === false) return { ok: true, leidos: 0, mensaje: "Compras automáticas apagadas (regla compras)" };
  const cfg = { ...(await cfgDe(db, "zoho_books")), ...(await cfgDe(db, SIS())) };
  return conLog(db, SIS(), "compras", "entrada", actor, async (log) => {
    const { data: zonas } = await db.from("zonas").select("codigo,zoho_valor,tipo,activa");
    // 1. Proveedores (el listado ya trae cf_rutas)
    const vend = (await paginar(db, PROD(), "/contacts", "contacts", { contact_type: "vendor" }, 25)).filter((c: any) => !c.contact_type || c.contact_type === "vendor");
    const filas = vend.map((c: any) => mapProveedor(c, zonas || [], cfg)).filter((x: any) => x.nombre);
    for (let i = 0; i < filas.length; i += 200) {
      const { error } = await db.from("proveedores").upsert(filas.slice(i, i + 200).map((x: any) => ({ ...x, updated_at: new Date().toISOString() })), { onConflict: "zoho_contact_id" });
      if (error) throw new Error("proveedores: " + error.message);
    }
    const { data: provs } = await db.from("proveedores").select("id,zoho_contact_id,nombre,zona_codigo,direccion,lat,geo_estado");
    const pv = new Map((provs || []).map((x: any) => [x.zoho_contact_id, x]));
    log.detalle.push(`${(provs || []).filter((x: any) => x.zona_codigo).length} proveedores con ruta de camión en Zoho`);
    // 2. Órdenes de compra recientes (de la más nueva a la más vieja, hasta «dias» atrás)
    const corte = new Date(Date.now() - (Number(regla.dias) || 30) * 86400_000).toISOString().slice(0, 10);
    const pos: any[] = [];
    for (let page = 1; page <= 20; page++) {
      const j = await zoho(db, PROD(), "/purchaseorders", {}, { page: String(page), per_page: "200", sort_column: "date", sort_order: "D" });
      const L = j.purchaseorders || []; pos.push(...L.filter((p: any) => String(p.date || "") >= corte));
      if (!j.page_context?.has_more_page || L.some((p: any) => String(p.date || "") < corte)) break;
    }
    log.leidos = pos.length;
    const { data: ya } = await db.from("compras").select("id,zoho_purchaseorder_id,estado,zoho_modificado");
    const ex = new Map((ya || []).map((x: any) => [x.zoho_purchaseorder_id, x]));
    // 2a. Recibidas o canceladas en Zoho que seguían pendientes aquí → cerradas
    for (const p of pos.filter((p: any) => !compraAbierta(p))) {
      const e: any = ex.get(String(p.purchaseorder_id));
      if (e && e.estado === "pendiente") { await db.from("compras").update({ estado: "cerrada", zoho_estado: String(p.status || ""), nota: `Cerrada en Zoho (${p.status})`, updated_at: new Date().toISOString() }).eq("id", e.id); log.actualizados++; }
    }
    // 2b. Abiertas de proveedores con ruta de camión; las demás no entran
    const abiertas = pos.filter((p: any) => compraAbierta(p));
    const conRuta = abiertas.filter((p: any) => (pv.get(String(p.vendor_id)) as any)?.zona_codigo);
    log.sin_ruta = abiertas.length - conRuta.length; if (log.sin_ruta) log.detalle.push(`${log.sin_ruta} órdenes abiertas de proveedores sin ruta: no entran`);
    const porHacer = conRuta.filter((p: any) => { const e: any = ex.get(String(p.purchaseorder_id)); return !e || (e.estado === "pendiente" && e.zoho_modificado !== String(p.last_modified_time || "")); });
    const N = Math.max(1, Math.min(Number(env("ZOHO_COMPRAS_POR_LLAMADA", "25")), 60));
    const tramo = porHacer.slice((pagina - 1) * N, pagina * N);
    const geoHechos = new Set<string>();
    for (const p of tramo) {
      try {
        const det = (await zoho(db, PROD(), `/purchaseorders/${p.purchaseorder_id}`)).purchaseorder || p;
        const prov: any = pv.get(String(p.vendor_id));
        const fila: any = { ...mapCompra(det, prov), zoho_modificado: String(p.last_modified_time || det.last_modified_time || ""), updated_at: new Date().toISOString() };
        const e: any = ex.get(String(p.purchaseorder_id));
        if (e) { const { error } = await db.from("compras").update(fila).eq("id", e.id); if (error) throw new Error(error.message); log.actualizados++; }
        else { const { error } = await db.from("compras").insert(fila); if (error) throw new Error(error.message); log.creados++; }
        // ubicación del proveedor (una vez): dirección de su ficha + coordenadas
        if (prov && prov.lat == null && !prov.geo_estado && !geoHechos.has(prov.id)) {
          geoHechos.add(prov.id);
          const c = (await zoho(db, PROD(), `/contacts/${p.vendor_id}`)).contact || {};
          const dir = direccionDeContacto(c);
          let patch: any = dir ? { direccion: dir } : { geo_estado: "sin_direccion", geo_detalle: "El proveedor no tiene dirección en Zoho" };
          if (dir && geoProveedor()) { try { patch = { ...patch, ...patchGeo(await resolver(prov.nombre, dir)) }; } catch (ge) { log.detalle.push(`${prov.nombre}: coordenadas ${(ge as any).message}`); } }
          await db.from("proveedores").update({ ...patch, updated_at: new Date().toISOString() }).eq("id", prov.id);
        }
      } catch (e) { log.errores++; log.detalle.push(`${p.purchaseorder_number}: ${(e as any)?.message || e}`); }
    }
    if (pagina * N < porHacer.length) log.siguiente = pagina + 1;
  });
}

/* ===================== COORDENADAS A ZOHO (3-dic-2026) =====================
   Escribe latitude/longitude en la dirección del contacto de Zoho (envío, facturación o adicional) y RELEE el contacto para
   comprobar que Zoho la guardó. Solo coordenadas precisas (regla coordenadas_zoho.estados): las aproximadas no se envían. */
async function syncCoordenadas(db: any, actor: string, lote = 20) {
  return conLog(db, SIS(), "coordenadas", "salida", actor, async (log) => {
    const { data: pend, error } = await db.rpc("coordenadas_pendientes", { lote });
    if (error) throw new Error(error.message);
    log.leidos = (pend || []).length;
    for (const d of pend || []) {
      const ahora = new Date().toISOString();
      try {
        const c = (await zoho(db, PROD(), `/contacts/${d.zoho_contact_id}`)).contact || {};
        const e = direccionConCoordenadas(c, d.zoho_address_id, d.lat, d.lng);
        if (!e) throw new Error("la dirección ya no existe en el contacto de Zoho");
        const ruta = e.via === "contacto" ? `/contacts/${d.zoho_contact_id}` : `/contacts/${d.zoho_contact_id}/address/${d.zoho_address_id}`;
        await zoho(db, PROD(), ruta, { method: "PUT", body: JSON.stringify(e.body) });
        const c2 = (await zoho(db, PROD(), `/contacts/${d.zoho_contact_id}`)).contact || {};
        if (!coordenadaGuardada(c2, d.zoho_address_id, d.lat, d.lng)) throw new Error("Zoho respondió bien pero no guardó la coordenada en la dirección");
        await db.from("cliente_direcciones").update({ zoho_geo_lat: d.lat, zoho_geo_lng: d.lng, zoho_geo_at: ahora, zoho_geo_error: null }).eq("id", d.id);
        log.actualizados++;
      } catch (e) {
        const m = (e as any)?.message || String(e); log.errores++; log.detalle.push(`${d.cliente} · ${String(d.direccion || "").slice(0, 60)}: ${m}`);
        await db.from("cliente_direcciones").update({ zoho_geo_error: m.slice(0, 300), zoho_geo_at: ahora }).eq("id", d.id);
        if (/límite de tasa|rate/i.test(m)) break;
      }
    }
    if ((pend || []).length === lote && log.actualizados > 0) log.siguiente = 2;   // quedan más: la pantalla / el cron repiten
  });
}
// ZOH-002: tras un efecto en Zoho, cada escritura local se comprueba. Si falla, se informa error (no éxito); el reintento
// reconcilia con lo que ya existe en Zoho (paquete por package_number, comentario por "DESPACHO DGP <número>") y no duplica.
async function guardarLocal(q: PromiseLike<{ error: any }>, que: string) {
  const { error } = await q;
  if (error) throw new Error(`Zoho registró ${que}, pero no se pudo guardar en DGP (${error.message}). Reintenta: no se duplicará en Zoho.`);
}
/* F2 (20-nov): devolución de venta en Zoho Inventory por cada factura con mercancía devuelta en la recepción del camión.
   Se crea la devolución (RMA) enlazada a la orden de venta, SIN recibirla en inventario y SIN nota de crédito: DGP la revisa,
   registra la recepción de la mercancía y emite la nota de crédito en Zoho (equivale a dejarla «en borrador»).
   Idempotente: una fila por (recepción, pedido) en devoluciones_zoho; si ya está «creada» no se repite. */
/* 11-dic-2026 (DGP): las fotos que el conductor toma al entregar (o al no poder entregar) se suben a Zoho. La API de Zoho no
   permite adjuntar archivos a un ENVÍO, así que van a la ORDEN DE VENTA del paquete (Miguel). Las firmas NO se suben. Solo las
   paradas cerradas desde la puesta en marcha (las anteriores quedan con fotos_zoho = 'previa'). Por lotes y con reintento. */
async function subirArchivoZoho(db: any, ruta: string, nombre: string, bytes: Uint8Array, tipo: string) {
  const { t, api, org } = await token(db);
  const url = `${api}/books/v3${ruta}?organization_id=${encodeURIComponent(org)}`;
  for (let i = 0; i < 4; i++) {
    const fd = new FormData(); fd.append("attachment", new Blob([bytes as unknown as BlobPart], { type: tipo }), nombre); fd.append("can_send_in_mail", "false");
    const r = await fetch(url, { method: "POST", headers: { Authorization: `Zoho-oauthtoken ${t}` }, body: fd });
    if (r.status === 429) { await new Promise((ok) => setTimeout(ok, 2000 * (i + 1))); continue; }
    const j = await r.json().catch(() => ({}));
    if (!r.ok || (j.code !== undefined && j.code !== 0)) throw new Error(`Zoho ${ruta}: ${j.message || r.status}`);
    return j;
  }
  throw new Error("Zoho: límite de tasa excedido, reintenta en un minuto");
}
async function subirFotos(db: any, actor: string, limite = 8) {
  const { data: pend, error } = await db.from("paradas").select("id,ruta_id,secuencia,estado,foto,fotos,pedido_id,checkout_at")
    .is("fotos_zoho", null).in("estado", ["atendida", "parcial", "no_entregada"]).eq("tipo", "entrega").order("checkout_at", { ascending: true }).limit(limite);
  if (error) throw new Error(error.message);
  // reintento: las que fallaron hace más de 30 min, hasta 3 intentos
  if ((pend || []).length < limite) {
    const { data: rep } = await db.from("paradas").select("id,ruta_id,secuencia,estado,foto,fotos,pedido_id,checkout_at,fotos_zoho_intentos").eq("fotos_zoho", "error")
      .lt("fotos_zoho_intentos", 3).lt("fotos_zoho_at", new Date(Date.now() - 30 * 60_000).toISOString()).limit(limite - (pend || []).length);
    (pend || []).push(...(rep || []));
  }
  if (!pend?.length) return { ok: true, subidas: 0, mensaje: "sin fotos pendientes" };
  return conLog(db, "zoho_books", "fotos_entrega", "salida", actor, async (log) => {
    for (const s of pend) {
      log.leidos++;
      const fotos: string[] = (Array.isArray(s.fotos) ? s.fotos : s.foto ? [s.foto] : []).filter((x: any) => typeof x === "string" && /^data:image\/(jpeg|jpg|png|webp);base64,/.test(x));
      const marca = async (estado: string, extra: any = {}) => { await db.from("paradas").update({ fotos_zoho: estado, fotos_zoho_at: new Date().toISOString(), ...extra }).eq("id", s.id); };
      if (!fotos.length) { await marca("sin_fotos"); continue; }
      const { data: p } = await db.from("pedidos").select("numero_so,numero_envio,zoho_salesorder_id").eq("id", s.pedido_id).maybeSingle();
      if (!p?.zoho_salesorder_id) { await marca("sin_orden", { fotos_zoho_error: "el paquete no viene de una orden de Zoho" }); continue; }
      const pqt = String(p.numero_so || "").split("·").pop()?.trim().replace(/[^A-Za-z0-9-]/g, "") || "paquete";
      const env = String(p.numero_envio || "").replace(/[^A-Za-z0-9-]/g, "");
      const tipo = s.estado === "no_entregada" ? "no_entrega" : s.estado === "parcial" ? "entrega_parcial" : "entrega";
      try {
        let k = 0;
        for (const f of fotos) {
          k++; const [cab, b64] = f.split(","); const mime = (cab.match(/^data:([^;]+)/) || [])[1] || "image/jpeg";
          const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
          const ext = mime.includes("png") ? "png" : mime.includes("webp") ? "webp" : "jpg";
          await subirArchivoZoho(db, `/salesorders/${p.zoho_salesorder_id}/attachment`, `${pqt}${env ? "_" + env : ""}_${tipo}_${k}.${ext}`, bytes, mime);
        }
        await marca("subida", { fotos_zoho_error: null }); log.creados++; log.detalle.push(`${pqt}: ${fotos.length} foto(s) de ${tipo.replace("_", " ")} en la orden`);
      } catch (e) {
        const m = (e as any)?.message || String(e); log.errores++; log.detalle.push(`${pqt}: ${m}`);
        await marca("error", { fotos_zoho_error: m.slice(0, 500), fotos_zoho_intentos: (Number((s as any).fotos_zoho_intentos) || 0) + 1 });
      }
    }
  });
}
async function crearDevoluciones(db: any, actor: string, recId: string) {
  if (PROD() !== "inventory") throw new Error("Las devoluciones de venta se crean en Zoho Inventory y la conexión está en modo solo Books");
  const { data: rec } = await db.from("recepciones").select("id,ruta_id,ruta_codigo,ruta_fecha,devoluciones").eq("id", recId).maybeSingle();
  if (!rec) throw new Error("Recepción no encontrada");
  // 11-dic-2026: lo que vuelve de un paquete NO ENTREGADO no es una devolución de venta (en Zoho nunca se entregó): no se envía.
  // Se reconoce por la marca de la recepción o, en recepciones anteriores, por la parada no entregada del viaje.
  const { data: noEnt } = await db.from("paradas").select("pedido_id").eq("ruta_id", rec.ruta_id).eq("estado", "no_entregada");
  const sinEntregar = new Set((noEnt || []).map((x: any) => x.pedido_id).filter(Boolean));
  const devs = (rec.devoluciones || []).filter((d: any) => Number(d.recibido) > 0 && !d.no_entregado && !(d.pedido_id && sinEntregar.has(d.pedido_id)));
  if (!devs.length) return { ok: true, creadas: 0, mensaje: "La recepción no tiene mercancía devuelta" };
  const { data: peds } = await db.from("pedidos").select("id,numero_factura,numero_so,zoho_salesorder_id,ruta_id").eq("ruta_id", rec.ruta_id);
  const { data: hechas } = await db.from("devoluciones_zoho").select("*").eq("recepcion_id", rec.id);
  const grupos = new Map<string, { p: any; lineas: Map<string, number> }>(); const sinPedido: string[] = [];
  for (const d of devs) {
    const p = (peds || []).find((x: any) => (d.pedido_id && x.id === d.pedido_id) || x.numero_factura === d.factura || x.numero_so === d.factura);
    if (!p) { sinPedido.push(`${d.factura} ${d.sku}`); continue; }
    const g = grupos.get(p.id) || { p, lineas: new Map() }; const k = String(d.sku).trim(); g.lineas.set(k, (g.lineas.get(k) || 0) + Number(d.recibido)); grupos.set(p.id, g);
  }
  const res: any[] = [];
  const out = await conLog(db, "zoho_inventory", "devoluciones", "salida", actor, async (log) => {
    for (const { p, lineas } of grupos.values()) {
      const lin = [...lineas.entries()].map(([sku, cantidad]) => ({ sku, cantidad }));
      const prev = (hechas || []).find((h: any) => h.pedido_id === p.id);
      if (prev?.estado === "creada") { res.push({ factura: p.numero_factura, estado: "creada", numero: prev.zoho_numero, ya: true }); continue; }
      log.leidos++;
      const ref = `DGP-REC ${rec.ruta_codigo} ${rec.ruta_fecha} ${String(rec.id).slice(0, 8)}`;
      try {
        if (!p.zoho_salesorder_id) throw new Error(`la factura ${p.numero_factura || p.numero_so} no viene de Zoho`);
        const so = (await zoho(db, "inventory", `/salesorders/${p.zoho_salesorder_id}`)).salesorder;
        // reconciliación: si un intento anterior ya la creó (misma referencia en el motivo), se reutiliza
        let ya: any = null;
        try { const l = (await zoho(db, "inventory", "/salesreturns", {}, { salesorder_id: String(p.zoho_salesorder_id) })).salesreturns || []; ya = l.find((x: any) => String(x.reason || "").includes(ref)); } catch { /* listado opcional */ }
        let sr: any = ya;
        if (!ya) {
          const items = lin.map((l) => { const li = (so.line_items || []).find((x: any) => String(x.sku || "").trim() === l.sku);
            if (!li) throw new Error(`el SKU ${l.sku} no está en la orden ${so.salesorder_number}`);
            const it: any = { item_id: String(li.item_id), salesorder_item_id: String(li.line_item_id), quantity: Math.min(Number(l.cantidad), Number(li.quantity) || Number(l.cantidad)) };
            if (li.location_id) it.location_id = String(li.location_id); else if (li.warehouse_id) it.warehouse_id = String(li.warehouse_id);
            return it; });
          const r = await zoho(db, "inventory", "/salesreturns", { method: "POST", body: JSON.stringify({ date: new Date().toISOString().slice(0, 10), reason: `${ref} · ${p.numero_factura || ""}: mercancía devuelta contada en bodega al recibir el camión`, line_items: items }) }, { salesorder_id: String(p.zoho_salesorder_id) });
          sr = r.salesreturn || {};
        }
        const fila = { recepcion_id: rec.id, pedido_id: p.id, factura: p.numero_factura, lineas: lin, estado: "creada", zoho_salesreturn_id: String(sr.salesreturn_id || ""), zoho_numero: String(sr.salesreturn_number || ""), error: null, creado_por: actor };
        await db.from("devoluciones_zoho").upsert(fila, { onConflict: "recepcion_id,pedido_id" });
        log.creados++; log.detalle.push(`${p.numero_factura}: devolución ${fila.zoho_numero}${ya ? " (ya existía)" : ""}`); res.push({ factura: p.numero_factura, estado: "creada", numero: fila.zoho_numero, ya: !!ya });
      } catch (e) {
        const m = (e as any)?.message || String(e); log.errores++; log.detalle.push(`${p.numero_factura}: ${m}`);
        await db.from("devoluciones_zoho").upsert({ recepcion_id: rec.id, pedido_id: p.id, factura: p.numero_factura, lineas: lin, estado: "error", error: m, creado_por: actor }, { onConflict: "recepcion_id,pedido_id" });
        res.push({ factura: p.numero_factura, estado: "error", error: m });
      }
    }
    if (sinPedido.length) log.detalle.push(`sin factura en la ruta: ${sinPedido.join(", ")}`);
  });
  return { ...out, devoluciones: res, sin_pedido: sinPedido };
}
/* 27-nov: al cerrar la entrega en la app del conductor, el envío queda «Entregado» en Zoho (antes se hacía a mano).
   Pendientes = paquetes con envío real registrado, sin marcar, cuyo pedido quedó entregado o parcial. Idempotente:
   si Zoho responde que ya estaba entregado, se toma como hecho. Los paquetes vinculados a un empacado hecho fuera de DGP
   (ZOHO-EMPACADO-…) no tienen id de envío: se marcan como «sin envío en Zoho» para no reintentarlos cada vez. */
async function marcarEntregados(db: any, actor: string, limite = 40) {
  const { data: pend, error } = await db.from("paquetes").select("id,numero,pedido_id,books_shipment_id,zoho_entregado_at,pedidos!inner(estado,numero_so,numero_factura,zoho_salesorder_id)")
    .is("zoho_entregado_at", null).not("books_shipment_id", "is", null).in("pedidos.estado", ["entregado", "parcial"]).limit(400);
  if (error) throw new Error(`paquetes pendientes: ${error.message}`);
  const todos = (pend || []).filter((q: any) => !String(q.books_shipment_id).startsWith("SIM-"));
  if (!todos.length) return { ok: true, leidos: 0, creados: 0, actualizados: 0, errores: 0, detalle: ["Nada pendiente"] };
  const { data: paradas } = await db.from("paradas").select("pedido_id,ruta_id,checkout_at,receptor,estado").in("pedido_id", todos.map((q: any) => q.pedido_id)).in("estado", ["atendida", "parcial"]);
  const par = new Map((paradas || []).map((x: any) => [x.pedido_id, x]));
  // 15-dic-2026 (Miguel): Zoho se entera de la entrega cuando el camión ya fue RECIBIDO en bodega, no al cerrar la parada.
  // Mientras el camión está en la calle, la oficina puede deshacer o corregir un cierre del chofer sin tocar Zoho.
  const rids = [...new Set((paradas || []).map((x: any) => x.ruta_id).filter(Boolean))];
  const { data: recs } = rids.length ? await db.from("recepciones").select("ruta_id").in("ruta_id", rids) : { data: [] as any[] };
  const recibidas = new Set((recs || []).map((x: any) => x.ruta_id));
  const lista = todos.filter((q: any) => { const pa: any = par.get(q.pedido_id); return pa && recibidas.has(pa.ruta_id); }).slice(0, Math.min(Math.max(limite, 1), 100));
  const esperan = todos.filter((q: any) => { const pa: any = par.get(q.pedido_id); return !(pa && recibidas.has(pa.ruta_id)); }).length;
  if (!lista.length) return { ok: true, leidos: 0, creados: 0, actualizados: 0, errores: 0, detalle: [esperan ? `${esperan} entrega(s) esperan la recepción de su camión` : "Nada pendiente"] };
  return conLog(db, SIS(), "entregas", "salida", actor, async (log) => {
    for (const q of lista) {
      log.leidos++; const sid = String(q.books_shipment_id); const pd = q.pedidos || {}; const pa: any = par.get(q.pedido_id) || {};
      const fecha = pa.checkout_at ? new Intl.DateTimeFormat("en-CA", { timeZone: "America/Panama" }).format(new Date(pa.checkout_at)) : hoyPanama();
      const ok = async (ref: string) => { await guardarLocal(db.from("paquetes").update({ zoho_entregado_at: new Date().toISOString(), zoho_entregado_ref: ref, zoho_entregado_error: null }).eq("id", q.id), "la entrega"); };
      try {
        if (sid.startsWith("FALTANTE-")) { await ok("faltante de entrega parcial: sin envío propio en Zoho"); log.detalle.push(`${q.numero}: faltante de entrega parcial, no se marca en Zoho`); continue; }
        if (PROD() === "books") {
          if (!pd.zoho_salesorder_id) throw new Error("la orden no viene de Zoho");
          const txt = `DGP · ENTREGADO ${pd.estado === "parcial" ? "PARCIAL " : ""}${q.numero} · ${fecha}${pa.receptor ? " · recibió " + pa.receptor : ""} · evidencia (firma y fotos) en la plataforma DGP`;
          const c = await zoho(db, "books", `/salesorders/${pd.zoho_salesorder_id}/comments`, { method: "POST", body: JSON.stringify({ description: txt }) });
          await ok(`BOOKS-C${c.comment?.comment_id || "ok"}`); log.actualizados++; log.detalle.push(`${q.numero}: comentario de entrega en la orden`); continue;
        }
        if (!/^\d+$/.test(sid)) { await ok(`sin envío en Zoho (${sid.slice(0, 40)})`); log.detalle.push(`${q.numero}: ${sid} no es un envío de Zoho, no se marca`); continue; }
        try { await zoho(db, "inventory", `/shipmentorders/${sid}/status/delivered`, { method: "POST", body: JSON.stringify({ delivered_date: fecha }) }); }
        catch (e) { const m = (e as any).message || ""; if (!/deliver|entreg/i.test(m)) throw e; log.detalle.push(`${q.numero}: Zoho dice ${m} (se da por entregado)`); }
        await ok(sid); log.actualizados++; log.detalle.push(`${q.numero}: envío ${sid} → Entregado`);
      } catch (e) {
        const m = (e as any)?.message || String(e); log.errores++; log.detalle.push(`${q.numero}: ${m}`);
        await db.from("paquetes").update({ zoho_entregado_error: m.slice(0, 500) }).eq("id", q.id);
      }
    }
  });
}
/* 15-dic-2026 (Mesa de despacho): una entrega ya avisada a Zoho resultó no serlo (el chofer la cerró por error). Antes de
   corregirla en DGP se deshace en Zoho: el envío deja de estar «Entregado» y queda un comentario en la orden. Si Zoho no deja
   desmarcarlo, se devuelve el error y la corrección NO sigue (los dos sistemas no deben quedar distintos); si alguien ya lo
   desmarcó a mano en Zoho, se toma como hecho. Solo toca paquetes que esta plataforma marcó (zoho_entregado_ref). */
async function estadoEnvio(db: any, sid: string): Promise<string> {
  try { const j = await zoho(db, "inventory", `/shipmentorders/${sid}`); return String(j.shipmentorder?.status || j.shipment_order?.status || j.shipmentorder?.shipment_status || "").toLowerCase(); }
  catch (_) { return ""; }
}
async function desmarcarEntregado(db: any, actor: string, pedidoIds: unknown, motivo: unknown) {
  const ids = (Array.isArray(pedidoIds) ? pedidoIds : []).map(String).filter((x) => /^[0-9a-f-]{36}$/i.test(x)).slice(0, 50);
  const mot = String(motivo || "").replace(/[<>]/g, "").trim().slice(0, 200);
  if (!ids.length) return { ok: true, desmarcados: 0, detalle: ["Sin paquetes"] };
  const { data, error } = await db.from("paquetes").select("id,numero,pedido_id,zoho_entregado_at,zoho_entregado_ref,pedidos!inner(numero_so,numero_factura,zoho_salesorder_id)").in("pedido_id", ids).not("zoho_entregado_at", "is", null);
  if (error) throw new Error(`paquetes: ${error.message}`);
  const lista = (data || []).filter((q: any) => /^\d+$/.test(String(q.zoho_entregado_ref || "")) || String(q.zoho_entregado_ref || "").startsWith("BOOKS-C"));
  if (!lista.length) return { ok: true, desmarcados: 0, detalle: ["Zoho no tenía estas entregas marcadas"] };
  let desmarcados = 0;
  const r = await conLog(db, SIS(), "entregas", "salida", actor, async (log) => {
    for (const q of lista) {
      log.leidos++; const pd = q.pedidos || {}; const ref = String(q.zoho_entregado_ref);
      if (/^\d+$/.test(ref)) {
        const st = await estadoEnvio(db, ref);
        if (st && st !== "delivered") log.detalle.push(`${q.numero}: el envío ${ref} ya no figuraba entregado en Zoho (${st})`);
        else {
          try { await zoho(db, "inventory", `/shipmentorders/${ref}/status/undelivered`, { method: "POST" }); }
          catch (e) { throw new Error(`Zoho no dejó desmarcar el envío de ${q.numero} (${(e as any)?.message || e}). Desmárcalo en Zoho («Mark as Undelivered») y repite la corrección`); }
          log.detalle.push(`${q.numero}: envío ${ref} → ya no está Entregado`);
        }
      }
      if (pd.zoho_salesorder_id) {
        const txt = `DGP · CORRECCIÓN ${q.numero}: la entrega registrada no era correcta (${actor})${mot ? " · " + mot : ""}`.slice(0, 480);
        try { await zoho(db, PROD() === "books" ? "books" : "inventory", `/salesorders/${pd.zoho_salesorder_id}/comments`, { method: "POST", body: JSON.stringify({ description: txt }) }); }
        catch (e) { log.detalle.push(`${q.numero}: sin comentario en la orden (${(e as any)?.message || e})`); }
      }
      await guardarLocal(db.from("paquetes").update({ zoho_entregado_at: null, zoho_entregado_ref: null, zoho_entregado_error: null }).eq("id", q.id), "la corrección de la entrega");
      log.actualizados++; desmarcados++;
    }
  });
  return { ...r, desmarcados };
}
/* Sonda sin efectos: pregunta a Zoho si acepta «undelivered» sobre un envío que NO está entregado. Si la ruta no existe, Zoho
   responde «Invalid URL»; si existe, responde un error de negocio (o lo acepta sin cambiar nada). No toca la base local. */
async function sondaUndelivered(db: any, shipmentId: unknown) {
  let sid = String(shipmentId || "");
  if (!/^\d+$/.test(sid)) {
    const { data } = await db.from("paquetes").select("books_shipment_id").not("books_shipment_id", "is", null).is("zoho_entregado_at", null).order("created_at", { ascending: false }).limit(40);
    sid = String(((data || []).find((x: any) => /^\d+$/.test(String(x.books_shipment_id))) || {}).books_shipment_id || "");
  }
  if (!/^\d+$/.test(sid)) return { ok: false, error: "No hay ningún envío real de Zoho para probar" };
  const antes = await estadoEnvio(db, sid);
  if (antes === "delivered") return { ok: false, envio: sid, antes, error: "Ese envío está entregado: la sonda solo se hace sobre uno sin entregar" };
  let respuesta = "aceptado sin error";
  try { await zoho(db, "inventory", `/shipmentorders/${sid}/status/undelivered`, { method: "POST" }); } catch (e) { respuesta = String((e as any)?.message || e); }
  return { ok: true, envio: sid, antes, despues: await estadoEnvio(db, sid), respuesta, ruta_existe: !/invalid url|invalid method|no encontr|not found|\b404\b|\b405\b/i.test(respuesta) };
}
/* F1 (8-dic-2026): DGP tiene la numeración automática de envíos activada en Zoho (SHP-…). Mandar un número propio (ENV-…) hacía
   que Zoho rechazara TODOS los envíos («El número introducido no coincide con el número generado automáticamente»).
   Ahora: 1) sin shipment_number → Zoho asigna el siguiente SHP; nuestro número viaja en tracking_number (trazabilidad).
   2) Plan B, si esa organización exige el número: se manda ENV-… pidiendo a Zoho que no aplique su numeración automática. */
const ERR_NUMERO = /shipment.?number|n[uú]mero (de env[ií]o|introducido)|auto.?generat|generado autom/i;
async function crearEnvio(db: any, q: any, packageIds: string, salesorderId: string, log: any) {
  // 9-dic-2026: transportista = conductor del camión del viaje (con su placa); sin conductor, «Flota DGP»
  let conductor = "", placa = "", codigo = "";
  if (q.ruta_id) {
    const { data: r } = await db.from("rutas").select("codigo,conductor,vehiculo_id").eq("id", q.ruta_id).maybeSingle();
    conductor = r?.conductor || ""; codigo = r?.codigo || "";
    if (r?.vehiculo_id) { const { data: v } = await db.from("vehiculos").select("placa").eq("id", r.vehiculo_id).maybeSingle(); placa = v?.placa || ""; }
  }
  const metodo = metodoEntrega(conductor);
  if (metodo === "Flota DGP") log.detalle.push(`${q.numero}: el viaje ${codigo || ""} no tiene conductor; transportista «Flota DGP»`);
  const base = { date: hoyPanama(), delivery_method: metodo, tracking_number: q.numero, notes: `Ruta ${q.color_nombre || ""}${codigo ? " · viaje " + codigo : ""}${conductor ? " · conductor " + conductor : ""}${placa ? " · camión " + placa : ""} · paquete DGP ${q.numero}` };
  const params = { package_ids: packageIds, salesorder_id: salesorderId };
  try { return await zoho(db, "inventory", "/shipmentorders", { method: "POST", body: JSON.stringify(base) }, params); }
  catch (e) {
    const m = (e as any)?.message || String(e);
    if (!ERR_NUMERO.test(m)) throw e;
    log.detalle.push(`${q.numero}: Zoho pide número de envío (${m.slice(0, 120)}); se reintenta con ENV-${q.numero}`);
    return await zoho(db, "inventory", "/shipmentorders", { method: "POST", body: JSON.stringify({ ...base, shipment_number: `ENV-${q.numero}` }) }, { ...params, ignore_auto_number_generation: "true" });
  }
}
/* F1: reintenta los envíos que fallaron (books_error y sin envío). Cron o integraciones.gestionar; {paquete_id} para uno solo. */
async function reintentarEnvios(db: any, actor: string, paqueteId?: string, limite = 10) {
  let q = db.from("paquetes").select("id,numero,books_shipment_id,books_error").not("books_error", "is", null).limit(Math.min(Math.max(limite, 1), 25));
  if (paqueteId) q = db.from("paquetes").select("id,numero,books_shipment_id,books_error").eq("id", paqueteId);
  const { data, error } = await q; if (error) throw new Error(error.message);
  const pend = (data || []).filter((x: any) => !x.books_shipment_id || String(x.books_shipment_id).startsWith("SIM-"));
  const res: any[] = [];
  for (const x of pend) {
    try { const r: any = await registrarEnvio(db, actor, x.id); res.push({ numero: x.numero, ok: r?.ok !== false, shipment_id: r?.shipment_id || null, detalle: (r?.detalle || []).slice(0, 3) }); }
    catch (e) { const m = (e as any)?.message || String(e); await db.from("paquetes").update({ books_error: m.slice(0, 500) }).eq("id", x.id); res.push({ numero: x.numero, ok: false, error: m.slice(0, 300) }); }
  }
  return { ok: true, revisados: pend.length, resultados: res };
}
async function registrarEnvio(db: any, actor: string, paqueteId: string) {
  const { data: q } = await db.from("paquetes").select("*").eq("id", paqueteId).single();
  if (!q) throw new Error("Paquete no encontrado");
  if (q.books_shipment_id && !String(q.books_shipment_id).startsWith("SIM-")) return { ok: true, ya: true, shipment_id: q.books_shipment_id };
  const { data: p } = await db.from("pedidos").select("id,zoho_salesorder_id,zoho_package_id,numero_so,origen").eq("id", q.pedido_id).single();
  // 14-dic-2026: el faltante de una entrega parcial sale con el envío que ya existe en Zoho (paquete original): no se registra otro.
  if (p?.origen === "faltante") {
    const ref = `FALTANTE-${q.numero}`;
    await guardarLocal(db.from("paquetes").update({ books_shipment_id: ref, books_registrado_at: new Date().toISOString(), books_registrado_por: actor, books_error: null }).eq("id", q.id), "el faltante");
    return { ok: true, ya: true, shipment_id: ref, detalle: [`${q.numero}: faltante de entrega parcial, su envío ya está en Zoho (no se registra otro)`] };
  }
  if (!p?.zoho_salesorder_id) throw new Error(`El pedido ${p?.numero_so || ""} no viene de Zoho (sin salesorder_id)`);
  // FUN-05: solo una ejecución a la vez por paquete. Reclamo atómico en la base; otro intento simultáneo no llama a Zoho.
  const { data: reclamado, error: re } = await db.rpc("zoho_reclamar_paquete", { pid: q.id });
  if (re) throw new Error(`No se pudo reservar el paquete para Zoho: ${re.message}`);
  if (!reclamado) {
    const { data: ahora } = await db.from("paquetes").select("books_shipment_id").eq("id", q.id).single();
    if (ahora?.books_shipment_id && !String(ahora.books_shipment_id).startsWith("SIM-")) return { ok: true, ya: true, shipment_id: ahora.books_shipment_id };
    return { ok: false, en_curso: true, error: "Este paquete ya se está registrando en Zoho. Espera unos segundos y actualiza." };
  }
  try { return await registrarEnvioReclamado(db, actor, q, p); }
  finally { await db.from("paquetes").update({ zoho_bloqueo_at: null }).eq("id", q.id); }
}
async function registrarEnvioReclamado(db: any, actor: string, q: any, p: any) {
  if (PROD() === "books") return conLog(db, "zoho_books", "envios", "salida", actor, async (log) => {
    log.leidos = 1;
    const so = (await zoho(db, "books", `/salesorders/${p.zoho_salesorder_id}`)).salesorder;
    const { data: ruta } = q.ruta_id ? await db.from("rutas").select("codigo,conductor").eq("id", q.ruta_id).maybeSingle() : { data: null };
    const texto = comentarioEnvio(so, q, { conductor: ruta?.conductor, ruta: ruta?.codigo || q.color_nombre, actor });
    // Reconciliación Books: si un intento anterior ya dejó el comentario de este paquete, se reutiliza
    const previos = (await zoho(db, "books", `/salesorders/${p.zoho_salesorder_id}/comments`)).comments || [];
    const ya = buscarComentarioDespacho(previos, q.numero);
    let cid = ya ? String(ya.comment_id) : "";
    if (ya) log.detalle.push(`${q.numero}: comentario ya existía en Zoho (${cid}), reutilizado`);
    else { const c = await zoho(db, "books", `/salesorders/${p.zoho_salesorder_id}/comments`, { method: "POST", body: JSON.stringify({ description: texto }) }); cid = String(c.comment?.comment_id || c.comment_id || "ok"); }
    // Opcional: marcar un campo personalizado de la orden (config.campo_despacho_id = customfield_id; valor = config.valor_despacho o "Despachado")
    const cfg = await cfgDe(db, "zoho_books");
    if (cfg.campo_despacho_id) {
      try { await zoho(db, "books", `/salesorder/${p.zoho_salesorder_id}/customfields`, { method: "PUT", body: JSON.stringify([{ customfield_id: String(cfg.campo_despacho_id), value: cfg.valor_despacho || "Despachado" }]) }); }
      catch (e) { log.errores++; log.detalle.push(`campo personalizado no actualizado: ${(e as any).message}`); }
    }
    const ref = `BOOKS-SO-${p.zoho_salesorder_id}-C${cid}`;
    await guardarLocal(db.from("paquetes").update({ books_shipment_id: ref, books_registrado_at: new Date().toISOString(), books_registrado_por: actor, books_error: null }).eq("id", q.id), "el comentario de despacho");
    log.creados = 1; log.detalle.push(`${q.numero} → comentario de despacho en ${so.salesorder_number}`);
  });
  return conLog(db, "zoho_inventory", "envios", "salida", actor, async (log) => {
    log.leidos = 1;
    // 7-dic: pedido = paquete de Zoho (unidad «paquete»). El paquete ya existe: no se crea otro. Se usa su envío o, si aún no
    // tiene, se crea el envío de ese paquete. Las cantidades verificadas en DGP quedan en la plataforma (acta / devoluciones).
    if (p.zoho_package_id) {
      const pk = (await zoho(db, "inventory", `/packages/${p.zoho_package_id}`)).package || {};
      let sid = String(pk.shipment_id || pk.shipment_order?.shipment_id || "");
      if (sid) log.detalle.push(`${q.numero}: paquete ${pk.package_number} ya tiene envío ${pk.shipment_number || pk.shipment_order?.shipment_number || sid} en Zoho, se vincula`);
      else {
        const sh = await crearEnvio(db, q, String(p.zoho_package_id), String(p.zoho_salesorder_id), log);
        sid = String(sh.shipmentorder?.shipment_id || sh.shipment_order?.shipment_id || "");
        log.creados = 1; log.detalle.push(`${q.numero} → envío ${sid} del paquete ${pk.package_number}`);
      }
      await guardarLocal(db.from("paquetes").update({ zoho_package_id: String(p.zoho_package_id), books_shipment_id: sid, books_registrado_at: new Date().toISOString(), books_registrado_por: actor, books_error: null }).eq("id", q.id), `el envío ${sid}`);
      await db.from("pedidos").update({ zoho_shipment_id: sid }).eq("id", p.id);
      return;
    }
    const so = (await zoho(db, "inventory", `/salesorders/${p.zoho_salesorder_id}`)).salesorder;
    let pkgId = q.zoho_package_id; let sid = "";
    // Reconciliación: antes de crear nada se mira qué existe ya en Zoho para esta orden. Se reutiliza el paquete (mismo id o
    // mismo package_number) y su envío si lo tiene: un intento anterior pudo crearlos y perder la respuesta o el guardado local.
    // 7-dic: Zoho ignora salesorder_id en el listado de paquetes y devolvía TODOS los de la organización: cada orden quedaba
    // vinculada al mismo paquete/envío ajeno. Se usan los paquetes de la propia orden (detalle) o el listado filtrado por orden.
    const lista = (await zoho(db, "inventory", "/packages", {}, { salesorder_id: String(p.zoho_salesorder_id) })).packages || [];
    const previos = Array.isArray(so.packages) && so.packages.length ? so.packages : lista.filter((x: any) => String(x.salesorder_id || "") === String(p.zoho_salesorder_id));
    const ya = buscarPaquete(previos, pkgId, q.numero);
    if (ya) {
      sid = String(ya.shipment_id || "");
      if (!pkgId) { pkgId = String(ya.package_id); await guardarLocal(db.from("paquetes").update({ zoho_package_id: pkgId }).eq("id", q.id), "el paquete"); log.detalle.push(`${q.numero}: paquete ya existía en Zoho (${pkgId}), reutilizado`); }
      if (sid) log.detalle.push(`${q.numero}: envío ya existía en Zoho (${sid}), reutilizado`);
    }
    if (!pkgId) {
      const cuerpo = paqueteZoho(so, q);
      if (!cuerpo.line_items.length) {
        // Nada pendiente de empacar: la orden ya se empacó en Zoho (fuera de DGP). No se crea nada: se vincula a lo existente.
        const otros = previos.filter((x: any) => String(x.package_number) !== String(q.numero));
        const conEnvio = otros.find((x: any) => x.shipment_id);
        const ref = conEnvio ? String(conEnvio.shipment_id) : `ZOHO-EMPACADO-${otros.map((x: any) => x.package_number).join(",") || so.salesorder_number}`;
        await guardarLocal(db.from("paquetes").update({ books_shipment_id: ref, books_registrado_at: new Date().toISOString(), books_registrado_por: actor, books_error: null, zoho_package_id: otros[0] ? String(otros[0].package_id) : null }).eq("id", q.id), "el vínculo con el paquete de Zoho");
        log.creados = 0; log.actualizados = 1;
        log.detalle.push(`${q.numero}: la orden ${so.salesorder_number} ya estaba empacada en Zoho (${otros.map((x: any) => x.package_number + (x.shipment_id ? " · envío " + x.shipment_id : " · sin envío")).join("; ") || "sin paquetes listados"}); se vincula sin crear paquete ni envío`);
        return;
      }
      let pk: any;
      try { pk = await zoho(db, "inventory", "/packages", { method: "POST", body: JSON.stringify(cuerpo) }, { salesorder_id: String(p.zoho_salesorder_id) }); }
      catch (e) { throw new Error(`${(e as any).message} · Orden ${so.salesorder_number}: ${diagnosticoLineas(so, q)} · DGP intentó empacar ${cuerpo.line_items.map((x: any) => x.quantity).join("+")}`); }
      pkgId = String(pk.package.package_id); await guardarLocal(db.from("paquetes").update({ zoho_package_id: pkgId }).eq("id", q.id), `el paquete ${pkgId}`); }
    if (!sid) {
      const sh = await crearEnvio(db, q, String(pkgId), String(p.zoho_salesorder_id), log);
      sid = String(sh.shipmentorder?.shipment_id || sh.shipment_order?.shipment_id || "");
    }
    await guardarLocal(db.from("paquetes").update({ books_shipment_id: sid, books_registrado_at: new Date().toISOString(), books_registrado_por: actor, books_error: null }).eq("id", q.id), `el envío ${sid}`);
    log.creados = 1; log.detalle.push(`${q.numero} → paquete ${pkgId}, envío ${sid}`);
  });
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  if (req.method !== "POST") return json({ error: "Método no permitido" }, 405);
  // A1 (20-nov): sincronización automática. pg_cron → dgp_private.zoho_cron_lanzar → aquí con x-dgp-cron (secreto en la base).
  // Cadena: clientes → artículos (cambios de los últimos 3 días) → órdenes por tramos; cada tramo pide el siguiente a la base.
  const xc = req.headers.get("x-dgp-cron") || "";
  if (xc) {
    const db = admin(); const { data: valido } = await db.rpc("zoho_cron_valido", { t: xc });
    if (!valido) return json({ error: "Cron no autorizado" }, 401);
    let b: any = {}; try { b = await req.json(); } catch { /* cuerpo vacío */ }
    if (!["cron_pedidos", "cron_entregados", "importar_entregados", "reintentar_envios", "cron_delta", "cron_fotos"].includes(b.accion)) return json({ error: "Acción no permitida para el cron" }, 400);
    const c = await conexion(db); if (faltan(c).length) return json({ error: `Zoho no está listo: falta ${faltan(c).join(", ")}` }, 400);
    if (b.accion === "reintentar_envios") { try { return json(await reintentarEnvios(db, "Reintento de envíos", b.paquete_id ? String(b.paquete_id) : undefined, Number(b.limite) || 10)); } catch (e) { return json({ error: (e as any)?.message || String(e) }, 500); } }
    if (b.accion === "importar_entregados") { try { return json(await importarEntregados(db, "Importación de entregados", /^\d{4}-\d{2}-\d{2}$/.test(String(b.fecha)) ? String(b.fecha) : hoyPanama())); } catch (e) { return json({ error: (e as any)?.message || String(e) }, 500); } }
    if (b.accion === "cron_fotos") { try { return json(await subirFotos(db, "Fotos de entrega a Zoho")); } catch (e) { return json({ error: (e as any)?.message || String(e) }, 500); } }
    if (b.accion === "cron_entregados") { try { return json(await marcarEntregados(db, "Entregas automáticas")); } catch (e) { return json({ error: (e as any)?.message || String(e) }, 500); } }
    // 10-dic (F6): sincronización ligera de paquetes cada 15 min. Si la completa está en curso, no se pisa con ella.
    if (b.accion === "cron_delta") {
      const { data: viva } = await db.from("sync_log").select("id").in("sistema", ["zoho_books", "zoho_inventory"]).is("fin", null).gte("inicio", new Date(Date.now() - 3 * 60_000).toISOString()).limit(1);
      if (viva && viva.length) return json({ ok: true, omitido: "sincronización completa en curso" });
      const cfgI = await cfgDe(db, "zoho_inventory"); if (cfgI.unidad_planificacion !== "paquete") return json({ ok: true, omitido: "la planificación no es por paquete" });
      try { return json(await syncPaquetesDelta(db, "Sincronización ligera", cfgI)); } catch (e) { return json({ error: (e as any)?.message || String(e) }, 500); }
    }
    const paso = ["clientes", "articulos", "pedidos", "compras", "coordenadas"].includes(b.paso) ? b.paso : "pedidos"; const pagina = Math.max(1, Number(b.pagina) || 1);
    const CADENA: Record<string, string | null> = { clientes: "articulos", articulos: "pedidos", pedidos: "compras", compras: "coordenadas", coordenadas: null };   // 3-dic: + compras y coordenadas
    const actor = "Sincronización automática"; const desde = new Date(Date.now() - 3 * 86400_000).toISOString().slice(0, 10);
    try {
      const r: any = paso === "clientes" ? await syncClientes(db, actor, desde, pagina) : paso === "articulos" ? await syncArticulos(db, actor, desde, pagina)
        : paso === "compras" ? await syncCompras(db, actor, pagina) : paso === "coordenadas" ? await syncCoordenadas(db, actor, 20) : await syncPedidos(db, actor, undefined, pagina);
      const sig = r?.siguiente ? { paso, pagina: r.siguiente } : CADENA[paso] ? { paso: CADENA[paso] as string, pagina: 1 } : null;
      if (sig) await db.rpc("zoho_cron_siguiente", { t: xc, paso: sig.paso, pagina: sig.pagina });
      return json({ ok: true, paso, pagina, siguiente: sig, leidos: r?.leidos, creados: r?.creados, actualizados: r?.actualizados, errores: r?.errores });
    } catch (e) {
      // un paso que falla no detiene la cadena: clientes/artículos con error siguen con las órdenes
      const sig = CADENA[paso];
      if (sig) await db.rpc("zoho_cron_siguiente", { t: xc, paso: sig, pagina: 1 });
      return json({ error: (e as any)?.message || String(e), paso, pagina }, 500);
    }
  }
  const authz = req.headers.get("authorization") || "";
  const yo = createClient(env("SUPABASE_URL"), env("SUPABASE_ANON_KEY"), { global: { headers: { Authorization: authz } }, auth: { persistSession: false } });
  const { data: perfil } = await yo.rpc("mi_perfil");
  if (!perfil || !perfil.activo) return json({ error: "Sin sesión" }, 401);
  const p: string[] = perfil.permisos || []; const actor = perfil.nombre || perfil.email;
  let b: any; try { b = await req.json(); } catch { return json({ error: "Cuerpo inválido" }, 400); }
  const necesita = b.accion === "estado" ? ["ver.integraciones", "integraciones.gestionar"] : b.accion === "registrar_envio" ? ["verificar"] : b.accion === "marcar_entregados" ? ["verificar", "integraciones.gestionar", "recepcion.registrar"] : b.accion === "crear_devoluciones" ? ["recepcion.registrar", "integraciones.gestionar"] : b.accion === "desmarcar_entregado" ? ["mesa.operar"] : b.accion === "sync_compras" || b.accion === "sync_paquetes_delta" ? ["integraciones.gestionar", "planificar"] : ["integraciones.gestionar"];
  if (!necesita.some((x) => p.includes(x))) return json({ error: "Tu rol no tiene permiso para esta acción" }, 403);
  const db = admin();
  try {
    if (b.accion === "conectar") return json(await conectar(db, actor, b.codigo));
    if (b.accion === "elegir_org") {
      const c = await conexion(db); const o = (c.organizaciones || []).find((x: any) => x.id === String(b.org_id || ""));
      if (!o) return json({ error: "Organización no válida para esta conexión" }, 400);
      const { error: oe } = await db.rpc("zoho_org_set", { org: o.id }); if (oe) return json({ error: oe.message }, 500);
      await db.from("integraciones").update({ estado: "conectado", ultimo_ok: new Date().toISOString(), detalle: `Conectado a ${o.nombre}` }).in("sistema", ["zoho_books", "zoho_inventory"]);
      await db.from("auditoria").insert({ entidad: "integraciones", accion: "zoho_organizacion", detalle: `Organización de Zoho: ${o.nombre} (${o.id})`, actor, automatico: false });
      return json({ ok: true, org: o.id });
    }
    const c = await conexion(db);
    if (b.accion === "estado") {
      const out: any = { faltan: faltan(c), cliente: !sinCliente().length, conectado: !!c.rt, origen: c.origen, conectado_por: c.conectado_por || null, conectado_at: c.conectado_at || null,
        dc: c.dc, producto: PROD(), org: c.org || null, organizaciones_guardadas: c.organizaciones || [] };
      if (out.cliente && out.conectado) {
        try { const j = await zoho(db, "books", "/organizations"); out.organizaciones = (j.organizations || []).map((o: any) => ({ id: String(o.organization_id), nombre: o.name, moneda: o.currency_code })); out.ok = true;
          const sel = out.organizaciones.find((o: any) => o.id === c.org);
          if (sel) await db.from("integraciones").update({ estado: "conectado", ultimo_ok: new Date().toISOString(), detalle: sel.nombre }).in("sistema", ["zoho_books", "zoho_inventory"]); }
        catch (e) { out.ok = false; out.error = (e as any).message; }
      }
      return json(out);
    }
    if (faltan(c).length) return json({ error: `Zoho no está listo: falta ${faltan(c).join(", ")}` }, 400);
    if (b.accion === "sync_clientes") return json(await syncClientes(db, actor, b.desde, Math.max(1, Number(b.pagina) || 1)));
    if (b.accion === "sync_articulos") return json(await syncArticulos(db, actor, b.desde, Math.max(1, Number(b.pagina) || 1)));
    if (b.accion === "completar_direcciones") return json(await completarDirecciones(db, actor, Number(b.lote) || 40));
    if (b.accion === "importar_entregados") return json(await importarEntregados(db, actor, /^\d{4}-\d{2}-\d{2}$/.test(String(b.fecha)) ? String(b.fecha) : hoyPanama()));
    if (b.accion === "sync_pedidos") return json(await syncPedidos(db, actor, b.desde, Math.max(1, Number(b.pagina) || 1)));
    if (b.accion === "sync_paquetes_delta") { const cfgI = await cfgDe(db, "zoho_inventory"); if (cfgI.unidad_planificacion !== "paquete") return json({ error: "La sincronización ligera solo aplica con unidad_planificacion = paquete" }, 400); return json(await syncPaquetesDelta(db, actor, cfgI)); }
    if (b.accion === "registrar_envio") { const r: any = await registrarEnvio(db, actor, b.paquete_id); return json(r, r.en_curso ? 409 : 200); }
    if (b.accion === "crear_devoluciones") return json(await crearDevoluciones(db, actor, String(b.recepcion_id || "")));
    if (b.accion === "marcar_entregados") return json(await marcarEntregados(db, actor, Number(b.limite) || 40));
    if (b.accion === "desmarcar_entregado") return json(await desmarcarEntregado(db, actor, b.pedido_ids, b.motivo));
    if (b.accion === "sonda_undelivered") return json(await sondaUndelivered(db, b.shipment_id));
    if (b.accion === "sync_compras") return json(await syncCompras(db, actor, Math.max(1, Number(b.pagina) || 1)));
    if (b.accion === "reintentar_envios") return json(await reintentarEnvios(db, actor, b.paquete_id ? String(b.paquete_id) : undefined, Number(b.limite) || 10));
    if (b.accion === "sync_coordenadas") return json(await syncCoordenadas(db, actor, Math.max(1, Math.min(Number(b.lote) || 20, 60))));
    return json({ error: "Acción desconocida" }, 400);
  } catch (e) {
    if (b.accion === "registrar_envio" && b.paquete_id) await db.from("paquetes").update({ books_error: (e as any).message }).eq("id", b.paquete_id);
    return json({ error: (e as any)?.message || String(e) }, 500);
  }
});
