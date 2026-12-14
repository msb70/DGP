// DGP · Edge Function "usuarios": alta, contraseña temporal y activación de cuentas.
// Usa la service_role SOLO en el servidor. El que llama debe tener sesión y el permiso usuarios.gestionar.
// Despliegue: supabase functions deploy usuarios   (verify_jwt activado)
// Secretos automáticos: SUPABASE_URL, SUPABASE_ANON_KEY, SUPABASE_SERVICE_ROLE_KEY.
// Opcional: APP_URL (dirección pública de la torre, para los enlaces de invitación).
import { createClient } from "npm:@supabase/supabase-js@2.117.3";
import { cors as corsComun } from "../_shared/http.ts";

// B3: CORS desde el módulo común (solo orígenes de la lista; nunca "*")
function cors(req: Request) { return corsComun(req); }
const json = (req: Request, body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { ...cors(req), "content-type": "application/json" } });

function claveTemporal(n = 14) {
  const abc = "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz23456789";
  const b = crypto.getRandomValues(new Uint8Array(n));
  let s = Array.from(b, (x) => abc[x % abc.length]).join("");
  if (!/\d/.test(s)) s = s.slice(0, -1) + "7";
  if (!/[a-z]/.test(s)) s = "k" + s.slice(1);
  return s;
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors(req) });
  if (req.method !== "POST") return json(req, { error: "Método no permitido" }, 405);
  const url = Deno.env.get("SUPABASE_URL")!, anon = Deno.env.get("SUPABASE_ANON_KEY")!, service = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
  const authz = req.headers.get("authorization") || "";
  if (!authz.startsWith("Bearer ")) return json(req, { error: "Sin sesión" }, 401);

  // 1) Quién llama y con qué permisos (con su propio JWT: RLS aplica)
  const yo = createClient(url, anon, { global: { headers: { Authorization: authz } }, auth: { persistSession: false } });
  const { data: perfil, error: pe } = await yo.rpc("mi_perfil");
  if (pe || !perfil || !perfil.activo) return json(req, { error: "Sesión no válida o usuario inactivo" }, 401);
  const permisos: string[] = perfil.permisos || [];
  if (!permisos.includes("usuarios.gestionar")) return json(req, { error: "Tu rol no gestiona usuarios" }, 403);
  const gestionaRoles = permisos.includes("roles.gestionar");

  const admin = createClient(url, service, { auth: { persistSession: false, autoRefreshToken: false } });
  let b: Record<string, any>;
  try { b = await req.json(); } catch { return json(req, { error: "Cuerpo inválido" }, 400); }
  const auditar = (accion: string, detalle: string, id?: string) =>
    admin.from("auditoria").insert({ entidad: "usuarios", entidad_id: id || null, accion, detalle, actor: perfil.nombre || perfil.email, user_id: perfil.id, actor_email: perfil.email, automatico: false });
  const objetivo = async (id: string) => {
    if (!id) throw new Error("Falta el usuario");
    if (id === perfil.id) throw new Error("No puedes hacer esto sobre tu propio usuario");
    const { data, error } = await admin.from("perfiles").select("id,email,nombre,rol,activo").eq("id", id).single();
    if (error || !data) throw new Error("Usuario no encontrado");
    if (data.rol === "admin" && !gestionaRoles) throw new Error("Solo quien gestiona roles puede modificar a un administrador");
    return data;
  };

  try {
    switch (b.accion) {
      case "listar": {
        const out: unknown[] = []; let page = 1;
        while (page < 20) {
          const { data, error } = await admin.auth.admin.listUsers({ page, perPage: 1000 });
          if (error) throw error;
          out.push(...data.users.map((u) => ({ id: u.id, email: u.email, confirmado: !!u.email_confirmed_at, ultimo_acceso: u.last_sign_in_at, baneado: !!(u as any).banned_until && new Date((u as any).banned_until) > new Date() })));
          if (data.users.length < 1000) break; page++;
        }
        return json(req, { usuarios: out });
      }
      case "crear": {
        const email = String(b.email || "").trim().toLowerCase();
        if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) throw new Error("Correo no válido");
        const rol = String(b.rol || "");
        const { data: r } = await admin.from("roles").select("codigo").eq("codigo", rol).maybeSingle();
        if (!r || rol === "sin_rol") throw new Error("Rol no válido");
        if (rol === "admin" && !gestionaRoles) throw new Error("Solo quien gestiona roles puede crear administradores");
        // 14-dic-2026 (Miguel): casilla «Es conductor» en Usuarios. Si no se elige persona, se crea su ficha en Personas (rol conductor)
        // o se reutiliza la del mismo nombre que exista sin usuario. Si el alta falla después, la ficha recién creada se borra.
        let personaCreada: string | null = null;
        if (rol === "conductor" && !b.persona_id && b.crear_persona) {
          const nom = String(b.nombre || "").trim().replace(/\s+/g, " ").slice(0, 120);
          if (nom.length < 3) throw new Error("Escribe el nombre completo del conductor");
          const { data: ya } = await admin.from("personas").select("id,activo").eq("rol", "conductor").ilike("nombre", nom).limit(1);
          if (ya && ya.length) {
            const { data: vinc } = await admin.from("perfiles").select("email").eq("persona_id", ya[0].id).limit(1);
            if (vinc && vinc.length) throw new Error(`Ya existe el conductor «${nom}» con el usuario ${vinc[0].email}`);
            if (ya[0].activo === false) await admin.from("personas").update({ activo: true }).eq("id", ya[0].id);
            if (b.telefono) await admin.from("personas").update({ telefono: String(b.telefono).slice(0, 30) }).eq("id", ya[0].id);
            b.persona_id = ya[0].id;
          } else {
            const { data: np, error: pe } = await admin.from("personas").insert({ nombre: nom, rol: "conductor", activo: true, telefono: b.telefono ? String(b.telefono).slice(0, 30) : null }).select("id").single();
            if (pe) throw new Error("No se pudo crear la persona: " + pe.message);
            b.persona_id = np!.id; personaCreada = np!.id;
          }
        }
        if (rol === "conductor" && !b.persona_id) throw new Error("Un conductor debe estar vinculado a su persona");
        // N5 (8-dic-2026): la persona debe existir, estar activa y no estar vinculada a otro usuario
        if (b.persona_id) {
          const pid = String(b.persona_id);
          if (!/^[0-9a-f-]{36}$/i.test(pid)) throw new Error("Persona no válida");
          const { data: pe } = await admin.from("personas").select("id,activo").eq("id", pid).maybeSingle();
          if (!pe) throw new Error("La persona indicada no existe");
          if (pe.activo === false) throw new Error("La persona indicada está inactiva");
          const { data: otro } = await admin.from("perfiles").select("email").eq("persona_id", pid).neq("email", email).limit(1);
          if (otro && otro.length) throw new Error(`Esa persona ya está vinculada al usuario ${otro[0].email}`);
        }
        const meta = { rol, activo: true, nombre: String(b.nombre || "").slice(0, 120), persona_id: b.persona_id || null, bodega_codigo: b.bodega_codigo || null, creado_por: perfil.email };
        let id: string, clave: string | null = null;
        try {
        if (b.metodo === "invitacion") {
          const { data, error } = await admin.auth.admin.inviteUserByEmail(email, { redirectTo: Deno.env.get("APP_URL") || undefined });
          if (error) throw error; id = data.user.id;
          await admin.auth.admin.updateUserById(id, { app_metadata: meta });
        } else {
          clave = claveTemporal();
          const { data, error } = await admin.auth.admin.createUser({ email, password: clave, email_confirm: true, app_metadata: meta });
          if (error) throw error; id = data.user.id;
        }
        // El trigger de alta crea el perfil; se completa aquí por si el usuario ya existía o vino por invitación
        const { error: ue } = await admin.from("perfiles").upsert({ id, email, nombre: meta.nombre, rol, persona_id: meta.persona_id, bodega_codigo: meta.bodega_codigo, activo: true, creado_por: perfil.email, debe_cambiar_clave: !!clave }, { onConflict: "id" });
        if (ue) throw ue;
        } catch (e) { if (personaCreada) await admin.from("personas").delete().eq("id", personaCreada); throw e; }
        await auditar("alta", `Alta de ${email} con rol ${rol} (${clave ? "contraseña temporal" : "invitación"})${personaCreada ? " · se creó su ficha de conductor en Personas" : b.crear_persona ? " · vinculado a su ficha de conductor existente" : ""}`, id);
        return json(req, { id, clave_temporal: clave });
      }
      case "reset_clave": {
        const t = await objetivo(b.id);
        const clave = claveTemporal();
        const { error } = await admin.auth.admin.updateUserById(t.id, { password: clave });
        if (error) throw error;
        await admin.from("perfiles").update({ debe_cambiar_clave: true }).eq("id", t.id);
        await auditar("reset_clave", `Contraseña temporal generada para ${t.email}`, t.id);
        return json(req, { clave_temporal: clave });
      }
      case "estado": {
        const t = await objetivo(b.id); const activo = !!b.activo;
        if (activo && t.rol === "sin_rol") throw new Error("Asigna un rol antes de activar el usuario");
        const { error: pe2 } = await admin.from("perfiles").update({ activo }).eq("id", t.id);
        if (pe2) throw pe2;   // p. ej. "Debe quedar al menos un administrador activo"
        const { error } = await admin.auth.admin.updateUserById(t.id, { ban_duration: activo ? "none" : "876000h" });
        if (error) throw error;
        await auditar(activo ? "activado" : "desactivado", `${t.email} ${activo ? "activado" : "desactivado"}`, t.id);
        return json(req, { ok: true });
      }
      case "borrar": {
        // 14-dic-2026 (Miguel): se puede borrar un usuario que nunca creó su clave, es decir, que nunca inició sesión
        // (con contraseña temporal o con invitación, el primer acceso es cuando la crea). Se comprueba aquí, no en el navegador.
        const t = await objetivo(b.id);
        const { data: au, error: ae } = await admin.auth.admin.getUserById(t.id);
        if (ae || !au?.user) throw new Error("Cuenta no encontrada");
        if (au.user.last_sign_in_at) throw new Error("Este usuario ya inició sesión y creó su clave: desactívalo en lugar de borrarlo");
        const { error } = await admin.auth.admin.deleteUser(t.id);   // el perfil se borra en cascada
        if (error) throw error;
        await auditar("borrado", `${t.email} (${t.rol}) borrado: nunca creó su clave`, t.id);
        return json(req, { ok: true });
      }
      default: return json(req, { error: "Acción desconocida" }, 400);
    }
  } catch (e) {
    const m = (e as any)?.message || String(e);
    const msg = /already been registered|already exists/i.test(m) ? "Ya existe un usuario con ese correo" : m;
    return json(req, { error: msg }, 400);
  }
});
