// DGP · Mapeo Zoho ↔ DGP (funciones puras, probadas con deno test en tests/edge).
// Configurable desde integraciones.config del sistema zoho_books / zoho_inventory:
//   { "codigo_cliente": "contact_number" | "contact_id", "unidad_zoho": "caja" | "unidad", "campo_ejecutivo": "cf_ejecutivo" }

export const dominios = (dc = "com") => ({ accounts: `https://accounts.zoho.${dc}`, api: `https://www.zohoapis.${dc}` });

const limpio = (s: unknown) => (s == null ? "" : String(s)).replace(/[<>]/g, "").replace(/\s+/g, " ").trim();
const direccion = (a: any) => a ? [a.address, a.street2, a.city, a.state].map(limpio).filter(Boolean).join(", ") : "";
// Detalle de contacto (GET /contacts/{id}): el listado de Zoho no trae direcciones. Envío → facturación → primera dirección adicional.
export function direccionDeContacto(c: any) {
  return direccion(c?.shipping_address) || direccion(c?.billing_address) || (c?.addresses || []).map(direccion).find(Boolean) || null;
}
// Texto comparable: sin tildes, minúsculas, espacios simples ("Dirección Entrega" = "direccion entrega")
export const norm = (s: unknown) => limpio(s).normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
// Campo personalizado por api_name, etiqueta o placeholder (sin distinguir tildes ni mayúsculas)
export const cf = (obj: any, campo?: string) => {
  if (!campo || !obj) return null;
  if (obj[campo] != null) return obj[campo];
  const n = norm(campo); const api = "cf_" + n.replace(/[^a-z0-9]+/g, "_");
  if (obj[api] != null && obj[api] !== "") return obj[api];   // los listados traen el campo también como clave directa (cf_rutas)
  const l = (obj.custom_fields || []).find((c: any) => c.api_name === campo || c.label === campo || c.placeholder === campo
    || norm(c.label) === n || c.api_name === api || c.placeholder === api);
  if (!l) return null;
  return Array.isArray(l.value) ? l.value : (l.value_formatted ?? l.value);
};

// Casilla de Zoho (check_box): true, "true", "Sí", 1 → true
export const siNo = (v: unknown) => v === true || v === 1 || /^(true|s[ií]|yes|1)$/i.test(String(v ?? "").trim());

// Ruta preestablecida de la orden (campo «Rutas» de Zoho Books). zonas: [{codigo, zoho_valor, activa}].
// Se reconoce por el texto exacto guardado o, si DGP lo reescribe, por el número: "Ruta 8 …" / "Ruta3 …" → R8 / R3.
export function rutaDeOrden(so: any, zonas: any[], cfg: any = {}) {
  let v: any = cf(so, cfg.campo_ruta || "Rutas");
  const varias = Array.isArray(v) ? v.map(limpio).filter(Boolean) : String(v ?? "").split(/\s*,\s*(?=ruta\s*\d)/i).map(limpio).filter(Boolean);
  const raw = varias[0] || "";
  if (!raw) return { ruta_zoho: null, zona_codigo: null, varias: [] as string[] };
  const n = norm(raw);
  let z = zonas.find((x) => x.zoho_valor && norm(x.zoho_valor) === n);
  if (!z) { const m = n.match(/^ruta\s*(\d+)/); if (m) z = zonas.find((x) => x.codigo === `R${Number(m[1])}`); }
  return { ruta_zoho: raw.slice(0, 200), zona_codigo: z ? z.codigo : null, varias };
}

// Dirección de entrega de la orden: la dirección de envío elegida en la orden (un cliente puede tener varias).
// Respaldo: el campo personalizado «Direccion Entrega» ("Atención: X | País: Panamá | …").
// clave identifica la dirección para no duplicarla: id de dirección de Zoho o el texto normalizado.
export function direccionEntrega(so: any, cfg: any = {}) {
  const sa = so?.shipping_address || {};
  let texto = direccion(sa); let atencion = limpio(sa.attention); const tel = limpio(sa.phone);
  if (!texto) {
    const crudo = limpio(cf(so, cfg.campo_direccion_entrega || "Direccion Entrega"));
    const partes: string[] = [];
    for (const p of crudo.split("|").map(limpio).filter(Boolean)) {
      const m = p.match(/^([^:]{2,25}):\s*(.*)$/); const k = m ? norm(m[1]) : ""; const val = m ? limpio(m[2]) : p;
      if (/^atencion/.test(k)) { atencion = atencion || val; continue; }
      if (/^(pais|telefono|tel|fax|codigo postal|zip)/.test(k) || !val) continue;
      partes.push(val);
    }
    texto = partes.join(", ");
  }
  if (!texto) return null;
  const idZ = limpio(so?.shipping_address_id || sa.address_id);
  const clave = idZ ? `z:${idZ}` : "t:" + norm(texto).replace(/[^a-z0-9]+/g, " ").trim().slice(0, 400);
  return { clave, zoho_address_id: idZ || null, atencion: atencion || null, direccion: texto.slice(0, 500), telefono: tel || null };
}

export function mapCliente(c: any, cfg: any = {}) {
  const codigo = cfg.codigo_cliente === "contact_id" || !c.contact_number ? `Z${c.contact_id}` : limpio(c.contact_number);
  const out: Record<string, unknown> = {
    zoho_contact_id: String(c.contact_id), codigo, nombre: limpio(c.contact_name || c.company_name),
    telefono: limpio(c.mobile || c.phone) || null,
    direccion: direccion(c.shipping_address) || direccion(c.billing_address) || null,
    contacto: limpio([c.first_name, c.last_name].filter(Boolean).join(" ")) || null,
    origen: "zoho",
  };
  const ej = cf(c, cfg.campo_ejecutivo); if (ej) out.ejecutivo = limpio(ej);
  if (c.status === "inactive") out.credito_bloqueado = true;
  return out;
}

const kg = (w: any, unidad: string) => { const n = Number(w); if (!n) return null; const u = (unidad || "kg").toLowerCase(); return +(u === "g" ? n / 1000 : u === "lb" ? n * 0.453592 : u === "oz" ? n * 0.0283495 : n).toFixed(3); };
/* Medidas del artículo (3-dic-2026). En Zoho Inventory están en el propio artículo: length, width, height, dimension_unit,
   weight y weight_unit (el listado NO trae package_details: por eso antes casi nunca se llenaban). package_details se mantiene
   como respaldo y, si no hay medidas, el campo propio «Dimensiones» (cf_dimensiones, «6x6x14», en cm). */
const unidadM = (u: string) => { const x = String(u || "cm").toLowerCase(); return x === "in" ? 0.0254 : x === "m" ? 1 : x === "mm" ? 0.001 : x === "ft" ? 0.3048 : 0.01; };
const cfDimensiones = (txt: any): number[] | null => { const n = String(txt || "").replace(/,/g, ".").match(/\d+(?:\.\d+)?/g); return n && n.length >= 3 ? n.slice(0, 3).map(Number) : null; };
export const VOL_MAX_M3 = 2;   // ningún artículo de DGP ocupa más de 2 m³ por unidad (el contenedor de 1.100 L ronda 1,6 m³)
export function medidasArticulo(i: any): { volumen_m3: number | null; peso_kg: number | null } {
  const pd = i.package_details || {};
  let dims = [i.length, i.width, i.height].map(Number), u = i.dimension_unit;
  if (!dims.every((x) => x > 0)) { dims = [pd.length, pd.width, pd.height].map(Number); u = pd.dimension_unit; }
  if (!dims.every((x) => x > 0)) { const c = cfDimensiones(i.cf_dimensiones ?? (i.custom_fields || []).find((f: any) => f.api_name === "cf_dimensiones")?.value); if (c) { dims = c; u = "cm"; } }
  const m = unidadM(u);
  let vol = dims.every((x) => x > 0) ? +(dims[0] * dims[1] * dims[2] * m * m * m).toFixed(4) : null;
  if (vol != null && vol > VOL_MAX_M3) vol = null;   // dato imposible en Zoho (p. ej. mm cargados como cm): no se usa
  const w = Number(i.weight) > 0 ? kg(i.weight, i.weight_unit) : kg(pd.weight, pd.weight_unit || i.weight_unit);
  return { volumen_m3: vol || null, peso_kg: w };
}
export function mapArticulo(i: any) {
  const med = medidasArticulo(i);
  return {
    zoho_item_id: String(i.item_id), sku: limpio(i.sku) || `Z${i.item_id}`, nombre: limpio(i.name),
    precio: i.rate != null ? Number(i.rate) : null, categoria: limpio(i.category_name) || null,
    codigo_barras: limpio(i.ean || i.upc || i.isbn) || null,
    peso_kg: med.peso_kg, volumen_m3: med.volumen_m3,
    origen: "zoho",
  };
}

// Monto de la orden SIN ITBMS (3-dic-2026: la capacidad de los camiones se mide sin impuesto).
// total − impuesto conserva descuentos, envío y ajustes. Sin dato de impuesto → null y la plataforma usa el total (más prudente).
export function netoSinItbms(so: any): number | null {
  const total = Number(so.total); if (!Number.isFinite(total)) return null;
  let imp: number | null = so.tax_total != null && so.tax_total !== "" && Number.isFinite(Number(so.tax_total)) ? Number(so.tax_total) : null;
  if (imp == null && Array.isArray(so.taxes)) imp = so.taxes.reduce((s: number, t: any) => s + (Number(t.tax_amount) || 0), 0);
  if (imp == null) return null;
  return +Math.max(0, total - imp).toFixed(2);
}

// Pedido de venta → pedido DGP + líneas. arts: { [sku]: articulo local } para peso, volumen y cajas.
export function mapPedido(so: any, clienteId: string, arts: Record<string, any>, cfg: any = {}) {
  let peso = 0, vol = 0, cajas = 0; const lineas: any[] = []; const omitidas: string[] = [];
  for (const li of so.line_items || []) {
    const sku = limpio(li.sku) || (li.item_id ? `Z${li.item_id}` : "");
    // F5 (8-dic-2026): una línea sin SKU ni artículo de Zoho es texto libre (flete, servicio, nota): no es mercancía. Antes bloqueaba
    // toda la orden en cada sincronización («artículos sin sincronizar , , ,»). Se omite y queda anotada.
    if (!sku) { omitidas.push(limpio(li.name || li.description || "línea sin nombre").slice(0, 60)); continue; }
    const a = arts[sku] || {}; const q = Number(li.quantity) || 0;
    const nCajas = cfg.unidad_zoho === "unidad" && a.unidades_por_caja ? Math.ceil(q / a.unidades_por_caja) : Math.ceil(q);
    peso += (Number(a.peso_kg) || 0) * nCajas; vol += (Number(a.volumen_m3) || 0) * nCajas; cajas += nCajas;
    lineas.push({ sku, cantidad_cajas: nCajas, precio: li.rate != null ? Number(li.rate) : null, zoho_line_item_id: li.line_item_id ? String(li.line_item_id) : null, conocido: !!arts[sku] });
  }
  return {
    pedido: {
      zoho_salesorder_id: String(so.salesorder_id), numero_so: limpio(so.salesorder_number), cliente_id: clienteId,
      fecha: so.shipment_date || so.date, valor: Number(so.total) || 0, valor_neto: netoSinItbms(so), peso_kg: +peso.toFixed(2), volumen_m3: +vol.toFixed(4), cajas,
      numero_factura: limpio((so.invoices || [])[0]?.invoice_number) || null, zoho_invoice_id: (so.invoices || [])[0]?.invoice_id ? String(so.invoices[0].invoice_id) : null,
      zoho_customer_id: so.customer_id ? String(so.customer_id) : null, origen: "zoho",
      // 11-dic-2026 (DGP): casillas de la orden de venta. «Capota Baja» = edificio con sótano (solo vehículos de capota baja);
      // «Instalación» = cliente con dispensadores (va primero en el vehículo que prioriza instalación: la Forthing)
      capota_baja: siNo(cf(so, "cf_capota_baja") ?? cf(so, "Capota Baja")), instalacion: siNo(cf(so, "cf_instalaci_n") ?? cf(so, "Instalación")),
    },
    lineas, omitidas,
    desconocidos: lineas.filter((l) => !l.conocido).map((l) => l.sku),
  };
}

// Estados de pedido DGP que todavía se pueden actualizar desde Zoho (después de planificar, manda la operación)
export const ACTUALIZABLE = new Set(["pendiente_validar", "elegible", "en_excepcion", "diferido"]);
/* 7-dic-2026 (Miguel): DGP trabaja con paquetes (CD-PQT-…) y envíos (SHP-…) en Zoho. Una orden sigue pendiente de entregar
   mientras su envío NO esté entregado: con envío creado («shipped») sigue en pedidos. Sale solo si Zoho la da por entregada o
   completada («fulfilled» / «delivered»), cerrada o anulada. Devuelve el motivo o null. */
export function ordenEntregada(s: any): string | null {
  const st = String(s?.status || s?.order_status || "").toLowerCase();
  if (st === "void") return "anulada en Zoho";
  if (["fulfilled", "delivered", "closed"].includes(st)) return `${st === "closed" ? "cerrada" : "entregada"} en Zoho`;
  // 7-dic (Miguel, 1-OV-032205): DGP no marca la entrega del envío en Zoho, pero una orden con envío creado y factura pagada ya
  // se entregó. Una orden pagada SIN envío (contado por adelantado) sigue pendiente.
  const env = String(s?.shipped_status || st).toLowerCase(), pago = String(s?.paid_status || "").toLowerCase();
  if (pago === "paid" && ["shipped", "partially_shipped"].includes(env)) return "enviada y pagada en Zoho";
  return null;
}
/* 7-dic (Miguel, 1-OV-032275): una orden con devolución (RMA) o nota de crédito no se entrega. Solo el detalle trae salesreturns
   y creditnotes. Devuelve el motivo o null. */
export function ordenDevuelta(det: any): string | null {
  const dev = (det?.salesreturns || []).length, nc = (det?.creditnotes || []).length;
  if (dev) return `con devolución${nc ? " y nota de crédito" : ""} en Zoho`;
  if (nc) return "con nota de crédito en Zoho";
  return null;
}

/* 7-dic-2026 (Miguel): la unidad de planificación es el PAQUETE de Zoho (CD-PQT-…), no la orden. Una orden puede tener varios
   paquetes; cada paquete cuyo envío (SHP-…) NO esté entregado es un pedido DGP con sus propias líneas (cantidades empacadas).
   El precio de cada línea sale de la línea de la orden (so_line_item_id). Devuelve lo mismo que mapPedido. */
export function mapPaquete(so: any, pk: any, clienteId: string, arts: Record<string, any>, cfg: any = {}) {
  const deSo = new Map<string, any>((so?.line_items || []).map((li: any) => [String(li.line_item_id), li]));
  const items = (pk?.line_items || []).map((li: any) => {
    const o = deSo.get(String(li.so_line_item_id)) || {};
    return { sku: li.sku || o.sku, item_id: li.item_id || o.item_id, name: li.name || o.name, quantity: li.quantity, rate: o.rate ?? li.rate, line_item_id: o.line_item_id ?? li.so_line_item_id };
  });
  const m = mapPedido({ ...so, line_items: items }, clienteId, arts, cfg);
  const neto = items.reduce((t: number, x: any) => t + (Number(x.rate) || 0) * (Number(x.quantity) || 0), 0);
  const sub = Number(so?.sub_total), tot = Number(so?.total); const f = sub > 0 && tot > 0 ? tot / sub : 1;   // ITBMS proporcional
  const env = pk?.shipment_order || {};
  Object.assign(m.pedido, {
    zoho_package_id: String(pk.package_id), numero_so: `${limpio(so.salesorder_number)} · ${limpio(pk.package_number)}`,
    valor: +(neto * f).toFixed(2), valor_neto: +neto.toFixed(2),
    zoho_shipment_id: String(pk.shipment_id || env.shipment_id || "") || null, numero_envio: limpio(pk.shipment_number || env.shipment_number) || null,
    envio_estado: limpio(pk.status) || null, metodo_entrega: limpio(pk.delivery_method || env.delivery_method) || null, zoho_modificado: limpio(pk.last_modified_time) || null,
  });
  return m;
}
/* Paquete que no se planifica. pk: paquete (listado o detalle); so: orden (listado o detalle; devoluciones solo en el detalle).
   Entregado → fuera. Orden anulada, con devolución o nota de crédito → fuera. Envío ya despachado («shipped») con la factura
   pagada → fuera (DGP no siempre marca la entrega en Zoho; 1-OV-032205). Un paquete sin envío sigue aunque esté pagado. */
export function paqueteFuera(pk: any, so: any): string | null {
  const st = String(pk?.status || "").toLowerCase(), env = limpio(pk?.shipment_number || pk?.shipment_order?.shipment_number);
  if (st === "delivered") return `envío ${env} entregado en Zoho`.replace("  ", " ");
  if (String(so?.status || "").toLowerCase() === "void") return "orden anulada en Zoho";
  const dev = ordenDevuelta(so); if (dev) return `orden ${dev}`;
  if (st === "shipped" && String(so?.paid_status || "").toLowerCase() === "paid") return `envío ${env} despachado y factura pagada en Zoho`.replace("  ", " ");
  return null;
}

// Paquete verificado → comentario en la orden de venta de Zoho Books (Books no tiene paquetes ni envíos por API).
// Deja constancia legible del despacho y de cada diferencia entre lo pedido y lo verificado.
/* 9-dic-2026 (Miguel): en el envío de Zoho el «método de entrega» (transportista) es el conductor del camión, no «Flota DGP».
   Si el viaje no tiene conductor se deja «Flota DGP». Solo el nombre (la placa va en las notas del envío). */
export function metodoEntrega(conductor?: string | null) {
  const c = String(conductor || "").replace(/\s+/g, " ").trim();
  return c ? c.slice(0, 100) : "Flota DGP";
}
export function comentarioEnvio(so: any, paquete: any, extra: { conductor?: string; ruta?: string; actor?: string } = {}) {
  const verif: Record<string, number> = {};
  for (const l of paquete.lineas || []) verif[limpio(l.sku)] = Number(l.mercancia ?? l.paquete ?? l.factura) || 0;
  const difs: string[] = []; let total = 0;
  for (const li of so.line_items || []) {
    const sku = limpio(li.sku) || `Z${li.item_id}`; const pedido = Number(li.quantity) || 0;
    const q = sku in verif ? verif[sku] : pedido; total += q;
    if (q !== pedido) difs.push(`${sku}: pedido ${pedido}, despachado ${q}`);
  }
  const partes = [
    `DESPACHO DGP ${limpio(paquete.numero)} · ${new Date().toISOString().slice(0, 16).replace("T", " ")} UTC`,
    extra.ruta ? `Ruta ${limpio(extra.ruta)}` : "", extra.conductor ? `Conductor ${limpio(extra.conductor)}` : "",
    `Verificó ${limpio(paquete.verificador || extra.actor || "")}`, `Cantidad total despachada: ${total}`,
    difs.length ? `DIFERENCIAS: ${difs.join("; ")}` : "Sin diferencias con la orden",
  ].filter(Boolean);
  return partes.join(" · ").slice(0, 2000);
}

// Paquete verificado → cuerpo del paquete de Zoho Inventory (cantidades verificadas por línea)
export function paqueteZoho(so: any, paquete: any) {
  // Cantidades verificadas por SKU; si el SKU aparece en varias líneas de la orden se reparten línea a línea.
  // Cada línea solo admite lo que le falta por empacar en Zoho (quantity − quantity_packed): si alguien ya empacó
  // la orden en Zoho, empacar la cantidad completa da «La cantidad registrada no puede ser mayor que la cantidad solicitada».
  const verif: Record<string, number> = {};
  for (const l of paquete.lineas || []) verif[limpio(l.sku)] = (verif[limpio(l.sku)] || 0) + (Number(l.mercancia ?? l.paquete ?? l.factura) || 0);
  const tieneVerif = (paquete.lineas || []).length > 0;
  const items = (so.line_items || []).map((li: any) => {
    const sku = limpio(li.sku); const resta = Math.max(0, (Number(li.quantity) || 0) - (Number(li.quantity_packed) || 0));
    let q = resta;
    if (tieneVerif && sku in verif) { q = Math.min(resta, Math.max(0, verif[sku])); verif[sku] -= q; }
    else if (tieneVerif && sku && !(sku in verif)) q = resta;   // línea no verificada (p. ej. servicio): se mantiene el comportamiento anterior
    return { so_line_item_id: li.line_item_id, quantity: q };
  }).filter((x: any) => x.quantity > 0);
  return { package_number: paquete.numero, date: new Intl.DateTimeFormat("en-CA", { timeZone: "America/Panama" }).format(new Date()), line_items: items, notes: `Verificado por ${paquete.verificador || ""}. Firmas: conductor y verificador.` };
}
/* Diagnóstico legible de una orden: por línea, pedida / ya empacada / ya enviada en Zoho y lo que DGP verificó. */
export function diagnosticoLineas(so: any, paquete: any) {
  const v: Record<string, number> = {}; for (const l of paquete?.lineas || []) v[limpio(l.sku)] = (v[limpio(l.sku)] || 0) + (Number(l.mercancia ?? l.paquete ?? l.factura) || 0);
  return (so?.line_items || []).map((li: any) => `${limpio(li.sku) || li.name}: pedida ${Number(li.quantity) || 0}, empacada en Zoho ${Number(li.quantity_packed) || 0}, enviada ${Number(li.quantity_shipped) || 0}, verificada DGP ${v[limpio(li.sku)] ?? "—"}`).join(" | ");
}

// ZOH-002 · reconciliación: lo que ya existe en Zoho para un paquete DGP (evita duplicar si se perdió una respuesta o un guardado local)
export function buscarPaquete(previos: any[], pkgId: string | null | undefined, numero: string) {
  return (previos || []).find((x: any) => (pkgId && String(x.package_id) === String(pkgId)) || String(x.package_number) === String(numero)) || null;
}
export function buscarComentarioDespacho(previos: any[], numero: string) {
  const marca = `DESPACHO DGP ${limpio(numero)} ·`;
  return (previos || []).find((x: any) => String(x.description || "").startsWith(marca)) || null;
}

// ===================== COMPRAS (3-dic-2026) =====================
/* Proveedor de Zoho → proveedores. Su ruta sale del mismo campo «Rutas» de los clientes (cf_rutas). Una ruta de retiro en
   bodega (Ruta 9) no es una ruta de camión: el proveedor queda sin ruta y sus órdenes no entran. */
export function mapProveedor(c: any, zonas: any[], cfg: any = {}) {
  const ru = rutaDeOrden(c, zonas, cfg);
  const z = zonas.find((x) => x.codigo === ru.zona_codigo);
  const deCamion = !!z && z.tipo !== "retiro" && z.activa !== false;
  return {
    zoho_contact_id: String(c.contact_id), nombre: limpio(c.contact_name || c.vendor_name || c.company_name),
    ruta_zoho: ru.ruta_zoho, zona_codigo: deCamion ? ru.zona_codigo : null,
    telefono: limpio(c.mobile || c.phone) || null,
  };
}
/* Orden de compra que todavía hay que ir a buscar: emitida o recibida en parte, y con algo pendiente de recibir. */
export function compraAbierta(po: any) {
  const st = String(po.status || "").toLowerCase(); const rec = String(po.received_status || "").toLowerCase();
  if (!["issued", "open", "partially_received"].includes(st)) return false;
  if (rec === "received") return false;
  if (po.quantity_yet_to_receive != null && Number(po.quantity_yet_to_receive) <= 0) return false;
  return true;
}
/* Orden de compra (detalle) → compras. Líneas: lo que falta por recibir. */
export function mapCompra(po: any, prov: { id: string; nombre: string; zona_codigo: string | null }) {
  const lineas = (po.line_items || []).map((l: any) => ({ sku: limpio(l.sku) || (l.item_id ? `Z${l.item_id}` : ""), articulo: limpio(l.name || l.description).slice(0, 120),
    cantidad: Math.max(0, (Number(l.quantity) || 0) - (Number(l.quantity_received) || 0)) })).filter((l: any) => l.cantidad > 0);
  return {
    zoho_purchaseorder_id: String(po.purchaseorder_id), numero: limpio(po.purchaseorder_number), proveedor_id: prov.id, proveedor: prov.nombre,
    zona_codigo: prov.zona_codigo, fecha_entrega: po.delivery_date || po.expected_delivery_date || po.date || null,
    zoho_estado: String(po.status || ""), total: po.total != null ? Number(po.total) : null, lineas,
  };
}

// ===================== COORDENADAS A ZOHO (3-dic-2026) =====================
/* Las direcciones de los contactos de Zoho traen latitude/longitude (vacíos en DGP). Para escribir la coordenada de UNA dirección
   hay que saber dónde está: dirección de envío o de facturación del contacto (se actualiza el contacto) o dirección adicional
   (se actualiza esa dirección). Se manda la dirección completa tal como está en Zoho más la coordenada, para no borrar nada. */
const CAMPOS_DIR = ["attention", "address", "street2", "city", "state", "state_code", "zip", "country", "county", "phone", "fax"];
export function direccionConCoordenadas(contacto: any, addressId: string, lat: number, lng: number) {
  const copia = (a: any) => { const o: any = {}; for (const k of CAMPOS_DIR) if (a?.[k] != null) o[k] = a[k]; o.latitude = String(+(+lat).toFixed(7)); o.longitude = String(+(+lng).toFixed(7)); return o; };
  const id = String(addressId);
  if (String(contacto?.shipping_address?.address_id || "") === id) return { via: "contacto" as const, campo: "shipping_address", body: { contact_name: contacto.contact_name, shipping_address: copia(contacto.shipping_address) } };
  if (String(contacto?.billing_address?.address_id || "") === id) return { via: "contacto" as const, campo: "billing_address", body: { contact_name: contacto.contact_name, billing_address: copia(contacto.billing_address) } };
  const ad = (contacto?.addresses || []).find((a: any) => String(a.address_id) === id);
  if (ad) return { via: "adicional" as const, campo: "addresses", body: copia(ad) };
  return null;
}
/* ¿Zoho guardó la coordenada? (se relee el contacto después de escribir) */
export function coordenadaGuardada(contacto: any, addressId: string, lat: number, lng: number) {
  const id = String(addressId);
  const a = [contacto?.shipping_address, contacto?.billing_address, ...(contacto?.addresses || [])].find((x: any) => x && String(x.address_id) === id);
  if (!a) return false;
  return Math.abs(Number(a.latitude) - lat) < 1e-5 && Math.abs(Number(a.longitude) - lng) < 1e-5;
}
