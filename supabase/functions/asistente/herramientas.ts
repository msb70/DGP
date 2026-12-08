// DGP · Asistente (8-dic-2026): herramientas de SOLO LECTURA que Claude puede usar para responder sobre el sistema.
// Todas consultan con el cliente del usuario (su sesión): la seguridad por filas (RLS) decide qué ve cada rol.
// Nada aquí escribe en la base.

export const HOY_PANAMA = () => new Date(Date.now() - 5 * 3600_000).toISOString().slice(0, 10);
const DIAS = ["", "lunes", "martes", "miércoles", "jueves", "viernes", "sábado", "domingo"];
export const diaIso = (f: string) => { const d = new Date(f + "T12:00:00Z").getUTCDay(); return d === 0 ? 7 : d; };
export const sumarDias = (f: string, n: number) => new Date(Date.parse(f + "T12:00:00Z") + n * 86400_000).toISOString().slice(0, 10);
export const EDITABLE = (estado: string) => !["liberada", "en_ruta", "cerrada", "conciliada"].includes(estado);
const fechaOk = (f: unknown) => (typeof f === "string" && /^\d{4}-\d{2}-\d{2}$/.test(f) ? f : HOY_PANAMA());
const limpio = (t: unknown) => String(t ?? "").replace(/[%,()*\\]/g, " ").trim().slice(0, 80);
const usd = (n: unknown) => Math.round((Number(n) || 0) * 100) / 100;

/* Definiciones para la API de Claude (tool use). */
export const TOOLS = [
  { name: "resumen_dia", description: "Resumen operativo de un día: cada viaje (ruta) con camión (placa), conductor, ayudante, estado, monto, paradas totales, atendidas y pendientes. Úsala para preguntas generales del día o por camión/chofer.",
    input_schema: { type: "object", properties: { fecha: { type: "string", description: "AAAA-MM-DD; por defecto hoy (hora de Panamá)" } } } },
  { name: "pendientes_por_camion", description: "Clientes/paradas que faltan por visitar en el día para un camión (placa), un conductor (nombre) o un viaje (código de ruta). Devuelve las paradas pendientes en orden con cliente, ETA y factura.",
    input_schema: { type: "object", properties: { busca: { type: "string", description: "placa, nombre del conductor o código del viaje" }, fecha: { type: "string" } }, required: ["busca"] } },
  { name: "paquetes_con_problemas", description: "Paquetes/pedidos con problemas: en excepción (con causa), con error al registrarse en Zoho, con diferencias o faltantes en verificación, entregas no realizadas e incidencias abiertas, más las alertas activas.",
    input_schema: { type: "object", properties: { fecha: { type: "string", description: "día a revisar (por defecto hoy); las excepciones y errores de Zoho se buscan en todos los abiertos" } } } },
  { name: "buscar_cliente", description: "Busca clientes por nombre o código. Devuelve código, nombre, zona (ruta), dirección y estado de la ubicación.",
    input_schema: { type: "object", properties: { texto: { type: "string" } }, required: ["texto"] } },
  { name: "buscar_producto", description: "Busca artículos por SKU o nombre. Devuelve SKU, nombre, peso, volumen y unidades por caja.",
    input_schema: { type: "object", properties: { texto: { type: "string" } }, required: ["texto"] } },
  { name: "consultar_pedido", description: "Estado de un pedido o paquete por número de orden (SO), factura o paquete: estado, causa, cliente, viaje, camión y conductor.",
    input_schema: { type: "object", properties: { numero: { type: "string" } }, required: ["numero"] } },
  { name: "recomendar_envio", description: "Recomienda en qué camión, viaje (ruta) y con qué conductor enviar mercancía a un cliente: busca los viajes de la zona del cliente en la fecha (o la próxima salida de su ruta), compara el espacio libre en dinero y peso y devuelve la mejor opción y alternativas. Opcional: producto (SKU o nombre) y cantidad de cajas para validar capacidad.",
    input_schema: { type: "object", properties: { cliente: { type: "string", description: "nombre o código del cliente" }, producto: { type: "string" }, cajas: { type: "number" }, monto: { type: "number", description: "valor del envío en B/. si se conoce" }, fecha: { type: "string" } }, required: ["cliente"] } },
];

async function rutasDelDia(db: any, fecha: string) {
  const { data: rutas, error } = await db.from("rutas").select("id,codigo,fecha,estado,vehiculo_id,conductor,ayudante,zona_codigo,valor,peso_kg,hora_salida,hora_fin_prevista,color_nombre").eq("fecha", fecha).order("codigo");
  if (error) throw new Error(error.message);
  const vids = [...new Set((rutas || []).map((r: any) => r.vehiculo_id).filter(Boolean))];
  const { data: veh } = vids.length ? await db.from("vehiculos").select("id,placa,nombre,tipo,cap_valor,cap_peso_kg,min_valor").in("id", vids) : { data: [] };
  const V = new Map((veh || []).map((v: any) => [v.id, v]));
  return (rutas || []).map((r: any) => ({ ...r, v: V.get(r.vehiculo_id) || {} }));
}
async function paradasDe(db: any, ids: string[]) {
  if (!ids.length) return [];
  const { data, error } = await db.from("paradas").select("id,ruta_id,secuencia,tipo,estado,cliente_id,pedido_id,eta,subtipo,lugar").in("ruta_id", ids).order("secuencia");
  if (error) throw new Error(error.message); return data || [];
}
async function nombresClientes(db: any, ids: string[]) {
  const u = [...new Set(ids.filter(Boolean))]; if (!u.length) return new Map();
  const out = new Map<string, any>();
  for (let i = 0; i < u.length; i += 200) { const { data } = await db.from("clientes").select("id,codigo,nombre,zona_codigo,direccion").in("id", u.slice(i, i + 200)); (data || []).forEach((c: any) => out.set(c.id, c)); }
  return out;
}
const PEND = (e: string) => ["pendiente", "en_sitio"].includes(e);

export async function resumenDia(db: any, a: any) {
  const fecha = fechaOk(a?.fecha); const R = await rutasDelDia(db, fecha); const P = await paradasDe(db, R.map((r: any) => r.id));
  return { fecha, viajes: R.map((r: any) => { const e = P.filter((p: any) => p.ruta_id === r.id && p.tipo === "entrega");
    return { viaje: r.codigo, ruta: r.color_nombre || r.zona_codigo, estado: r.estado, camion: r.v.placa || null, tipo_camion: r.v.tipo || null, conductor: r.conductor || null, ayudante: r.ayudante || null,
      monto: usd(r.valor), capacidad_max: usd(r.v.cap_valor), salida: r.hora_salida, regreso_previsto: r.hora_fin_prevista,
      paradas: e.length, atendidas: e.filter((p: any) => ["atendida", "parcial"].includes(p.estado)).length, no_entregadas: e.filter((p: any) => p.estado === "no_entregada").length, pendientes: e.filter((p: any) => PEND(p.estado)).length }; }) };
}

export async function pendientesPorCamion(db: any, a: any) {
  const fecha = fechaOk(a?.fecha); const q = limpio(a?.busca).toLowerCase(); if (!q) return { error: "Indica placa, conductor o viaje" };
  const R = (await rutasDelDia(db, fecha)).filter((r: any) => [r.codigo, r.conductor, r.ayudante, r.v.placa, r.v.nombre].some((x) => String(x || "").toLowerCase().includes(q)));
  if (!R.length) return { fecha, encontrado: false, nota: `No hay viajes el ${fecha} que coincidan con «${a.busca}».` };
  const P = await paradasDe(db, R.map((r: any) => r.id)); const C = await nombresClientes(db, P.map((p: any) => p.cliente_id));
  const pids = P.map((p: any) => p.pedido_id).filter(Boolean);
  const { data: peds } = pids.length ? await db.from("pedidos").select("id,numero_so,numero_factura,valor").in("id", pids) : { data: [] };
  const PD = new Map((peds || []).map((p: any) => [p.id, p]));
  return { fecha, viajes: R.map((r: any) => { const e = P.filter((p: any) => p.ruta_id === r.id && p.tipo !== "almuerzo"); const pend = e.filter((p: any) => PEND(p.estado));
    return { viaje: r.codigo, camion: r.v.placa, conductor: r.conductor, estado: r.estado, total_paradas: e.length, faltan: pend.length,
      clientes_que_faltan: [...new Set(pend.map((p: any) => p.cliente_id))].length,
      pendientes: pend.slice(0, 60).map((p: any) => ({ orden: p.secuencia, tipo: p.subtipo || p.tipo, cliente: (C.get(p.cliente_id) || {}).nombre || p.lugar || null, eta: p.eta, factura: (PD.get(p.pedido_id) as any)?.numero_factura || (PD.get(p.pedido_id) as any)?.numero_so || null, estado: p.estado })) }; }) };
}

export async function paquetesConProblemas(db: any, a: any) {
  const fecha = fechaOk(a?.fecha);
  const [exc, zoho, ver, al] = await Promise.all([
    db.from("pedidos").select("numero_so,numero_factura,cliente_id,causa,valor,fecha_programada").eq("estado", "en_excepcion").is("ruta_id", null).limit(80),
    db.from("paquetes").select("numero,books_error,ruta_id").not("books_error", "is", null).is("books_shipment_id", null).limit(60),
    db.from("paquetes").select("numero,diferencias,faltante_cajas,nota,ruta_id").or("diferencias.gt.0,faltante_cajas.gt.0").gte("created_at", sumarDias(fecha, -3)).limit(60),
    db.from("alertas").select("tipo,severidad,titulo,detalle,created_at").eq("cerrada", false).order("created_at", { ascending: false }).limit(30)]);
  const R = await rutasDelDia(db, fecha); const P = await paradasDe(db, R.map((r: any) => r.id));
  const noEnt = P.filter((p: any) => p.estado === "no_entregada");
  const { data: inc } = R.length ? await db.from("incidencias").select("tipo,descripcion,estado,ruta_id,cliente_id,created_at").in("ruta_id", R.map((r: any) => r.id)).neq("estado", "cerrada").limit(40) : { data: [] };
  const C = await nombresClientes(db, [...(exc.data || []).map((x: any) => x.cliente_id), ...noEnt.map((p: any) => p.cliente_id), ...(inc || []).map((i: any) => i.cliente_id)]);
  const RC = new Map(R.map((r: any) => [r.id, r]));
  return { fecha,
    en_excepcion: (exc.data || []).map((x: any) => ({ pedido: x.numero_factura || x.numero_so, cliente: (C.get(x.cliente_id) || {}).nombre, causa: x.causa, monto: usd(x.valor) })),
    error_registro_zoho: (zoho.data || []).map((x: any) => ({ paquete: x.numero, error: String(x.books_error).slice(0, 200) })),
    diferencias_en_verificacion: (ver.data || []).map((x: any) => ({ paquete: x.numero, diferencias: x.diferencias, cajas_faltantes: x.faltante_cajas, nota: x.nota })),
    no_entregados_hoy: noEnt.map((p: any) => ({ viaje: (RC.get(p.ruta_id) as any)?.codigo, cliente: (C.get(p.cliente_id) || {}).nombre })),
    incidencias_abiertas: (inc || []).map((i: any) => ({ viaje: (RC.get(i.ruta_id) as any)?.codigo, tipo: i.tipo, detalle: i.descripcion, cliente: (C.get(i.cliente_id) || {}).nombre })),
    alertas_activas: (al.data || []).map((x: any) => ({ severidad: x.severidad, tipo: x.tipo, titulo: x.titulo, detalle: String(x.detalle || "").slice(0, 200) })) };
}

export async function buscarCliente(db: any, a: any) {
  const t = limpio(a?.texto); if (t.length < 2) return { error: "Escribe al menos 2 letras" };
  const { data, error } = await db.from("clientes").select("codigo,nombre,zona_codigo,direccion,geo_estado,credito_bloqueado,ventana_inicio,ventana_fin").or(`nombre.ilike.%${t}%,codigo.ilike.%${t}%`).limit(10);
  if (error) throw new Error(error.message); return { clientes: data || [] };
}
export async function buscarProducto(db: any, a: any) {
  const t = limpio(a?.texto); if (t.length < 2) return { error: "Escribe al menos 2 letras" };
  const { data, error } = await db.from("articulos").select("sku,nombre,categoria,peso_kg,volumen_m3,unidades_por_caja,precio").or(`nombre.ilike.%${t}%,sku.ilike.%${t}%`).limit(10);
  if (error) throw new Error(error.message); return { productos: data || [] };
}
export async function consultarPedido(db: any, a: any) {
  const t = limpio(a?.numero); if (t.length < 3) return { error: "Indica el número" };
  const { data: peds } = await db.from("pedidos").select("id,numero_so,numero_factura,estado,causa,cliente_id,ruta_id,valor,fecha_programada,zona_codigo").or(`numero_so.ilike.%${t}%,numero_factura.ilike.%${t}%`).limit(5);
  let L = peds || [];
  if (!L.length) { const { data: pq } = await db.from("paquetes").select("pedido_id").ilike("numero", `%${t}%`).limit(5); const ids = (pq || []).map((x: any) => x.pedido_id);
    if (ids.length) L = (await db.from("pedidos").select("id,numero_so,numero_factura,estado,causa,cliente_id,ruta_id,valor,fecha_programada,zona_codigo").in("id", ids)).data || []; }
  if (!L.length) return { encontrado: false };
  const C = await nombresClientes(db, L.map((p: any) => p.cliente_id));
  const rids = L.map((p: any) => p.ruta_id).filter(Boolean);
  const { data: rs } = rids.length ? await db.from("rutas").select("id,codigo,fecha,estado,conductor,vehiculo_id").in("id", rids) : { data: [] };
  const vids = (rs || []).map((r: any) => r.vehiculo_id).filter(Boolean);
  const { data: vs } = vids.length ? await db.from("vehiculos").select("id,placa").in("id", vids) : { data: [] };
  const { data: pqs } = await db.from("paquetes").select("pedido_id,numero,estado,books_error").in("pedido_id", L.map((p: any) => p.id));
  return { pedidos: L.map((p: any) => { const r: any = (rs || []).find((x: any) => x.id === p.ruta_id); const pq: any = (pqs || []).find((x: any) => x.pedido_id === p.id);
    return { orden: p.numero_so, factura: p.numero_factura, estado: p.estado, causa: p.causa, cliente: (C.get(p.cliente_id) || {}).nombre, monto: usd(p.valor), programado_para: p.fecha_programada,
      viaje: r?.codigo || null, fecha_viaje: r?.fecha || null, estado_viaje: r?.estado || null, conductor: r?.conductor || null, camion: (vs || []).find((v: any) => v.id === r?.vehiculo_id)?.placa || null,
      paquete: pq?.numero || null, estado_paquete: pq?.estado || null, error_zoho: pq?.books_error || null }; }) };
}

/* Elige el viaje: mismo día y zona del cliente, que aún no salió de bodega, con más espacio libre y que cabe el envío. */
export function elegirViaje(viajes: any[], montoEnvio: number, pesoEnvio: number) {
  const ev = viajes.map((r: any) => { const capV = Number(r.v?.cap_valor) || 0, capP = Number(r.v?.cap_peso_kg) || 0;
    const libreV = capV ? capV - (Number(r.valor) || 0) : null, libreP = capP ? capP - (Number(r.peso_kg) || 0) : null;
    const cabe = (libreV == null || libreV >= montoEnvio) && (libreP == null || libreP >= pesoEnvio);
    return { r, libreV, libreP, cabe, editable: EDITABLE(r.estado) }; });
  const ok = ev.filter((x) => x.editable && x.cabe).sort((a, b) => (b.libreV ?? 1e12) - (a.libreV ?? 1e12));
  return { mejor: ok[0] || null, alternativas: ok.slice(1, 4), descartados: ev.filter((x) => !x.editable || !x.cabe) };
}

export async function recomendarEnvio(db: any, a: any) {
  const t = limpio(a?.cliente); if (t.length < 2) return { error: "Indica el cliente" };
  const { data: cs } = await db.from("clientes").select("id,codigo,nombre,zona_codigo,direccion,credito_bloqueado").or(`nombre.ilike.%${t}%,codigo.ilike.%${t}%`).limit(5);
  if (!cs?.length) return { error: `No encontré el cliente «${a.cliente}»` };
  if (cs.length > 1 && !cs.some((c: any) => c.nombre.toLowerCase() === t.toLowerCase() || c.codigo.toLowerCase() === t.toLowerCase())) return { ambiguo: true, opciones: cs.map((c: any) => ({ codigo: c.codigo, nombre: c.nombre, zona: c.zona_codigo })) };
  const c = cs.find((x: any) => x.nombre.toLowerCase() === t.toLowerCase() || x.codigo.toLowerCase() === t.toLowerCase()) || cs[0];
  let pesoEnvio = 0, prod: any = null;
  if (a?.producto) { const p = limpio(a.producto); const { data: ps } = await db.from("articulos").select("sku,nombre,peso_kg,precio,unidades_por_caja").or(`sku.ilike.%${p}%,nombre.ilike.%${p}%`).limit(1);
    prod = ps?.[0] || null; if (prod) pesoEnvio = (Number(prod.peso_kg) || 0) * (Number(a.cajas) || 1); }
  const montoEnvio = Number(a?.monto) || (prod ? (Number(prod.precio) || 0) * (Number(prod.unidades_por_caja) || 1) * (Number(a.cajas) || 1) : 0);
  // zona: la del cliente; si no tiene, la de su último pedido
  let zc = c.zona_codigo; if (!zc) { const { data: up } = await db.from("pedidos").select("zona_codigo").eq("cliente_id", c.id).not("zona_codigo", "is", null).order("fecha", { ascending: false }).limit(1); zc = up?.[0]?.zona_codigo || null; }
  const { data: z } = zc ? await db.from("zonas").select("codigo,nombre,dias").eq("codigo", zc).maybeSingle() : { data: null };
  const dias: number[] = z?.dias || [];
  let fecha = fechaOk(a?.fecha); const pedida = fecha; let viajes: any[] = [];
  for (let i = 0; i < 8; i++) {   // la fecha pedida o la próxima salida de la ruta con viajes que aún no salieron
    if (!dias.length || dias.includes(diaIso(fecha))) { viajes = (await rutasDelDia(db, fecha)).filter((r: any) => !zc || r.zona_codigo === zc);
      if (viajes.some((r: any) => EDITABLE(r.estado))) break; }
    fecha = sumarDias(fecha, 1); viajes = [];
  }
  const e = elegirViaje(viajes, montoEnvio, pesoEnvio);
  const fmt = (x: any) => x && ({ viaje: x.r.codigo, fecha: x.r.fecha, camion: x.r.v?.placa, tipo_camion: x.r.v?.tipo, conductor: x.r.conductor || "sin conductor asignado", ayudante: x.r.ayudante || null,
    estado: x.r.estado, monto_cargado: usd(x.r.valor), capacidad_max: usd(x.r.v?.cap_valor), libre_en_dinero: x.libreV == null ? null : usd(x.libreV), libre_en_kg: x.libreP == null ? null : Math.round(x.libreP), salida: x.r.hora_salida });
  return { cliente: { codigo: c.codigo, nombre: c.nombre, direccion: c.direccion, credito_bloqueado: !!c.credito_bloqueado },
    ruta_del_cliente: z ? { codigo: z.codigo, nombre: z.nombre, sale: dias.length ? dias.map((d) => DIAS[d]).join(", ") : "todos los días" } : null,
    fecha_pedida: pedida, fecha_propuesta: viajes.length ? fecha : null, envio: { producto: prod ? `${prod.sku} ${prod.nombre}` : null, cajas: Number(a?.cajas) || null, monto_estimado: usd(montoEnvio), peso_kg: Math.round(pesoEnvio) },
    recomendado: fmt(e.mejor), alternativas: e.alternativas.map(fmt),
    descartados: e.descartados.map((x: any) => ({ viaje: x.r.codigo, camion: x.r.v?.placa, motivo: !x.editable ? `ya salió de bodega (${x.r.estado})` : "no le cabe (dinero o peso)" })),
    nota: !viajes.length ? "No hay viajes planificados de esa ruta en los próximos días: se agregará al planificar (Planificación → Generar propuesta)." : null };
}

export const EJECUTAR: Record<string, (db: any, a: any) => Promise<unknown>> = {
  resumen_dia: resumenDia, pendientes_por_camion: pendientesPorCamion, paquetes_con_problemas: paquetesConProblemas,
  buscar_cliente: buscarCliente, buscar_producto: buscarProducto, consultar_pedido: consultarPedido, recomendar_envio: recomendarEnvio,
};
