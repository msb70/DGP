// Pruebas E2E de la v3 (producción): base Postgres local con RLS real, emulador de Supabase, Edge Functions reales en Deno
// y navegador Chromium (Playwright). Uso: node tests/e2e/run.mjs   (requiere Postgres 16 local y Deno; ver tests/README.md)
import { spawn, execFileSync } from 'node:child_process';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { iniciar, ANON, SERVICE, META_APP } from './mock-supabase.mjs';

const require = createRequire(import.meta.url);
const { chromium } = require(process.env.PLAYWRIGHT_PATH || 'playwright');
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const DENO = process.env.DENO || 'deno';
const OUT = process.env.E2E_OUT || path.join(ROOT, 'tests/e2e/out'); fs.rmSync(OUT, { recursive: true, force: true }); fs.mkdirSync(OUT, { recursive: true });
const DB = 'dgp_e2e', API = 'http://127.0.0.1:54321', WEB = 'http://127.0.0.1:8080';
const pgcli = path.join(ROOT, 'tests/qa/pg-cli.mjs');
const psql = args => execFileSync(process.execPath, [pgcli, '-d', DB, ...args], { encoding: 'utf8' });
const sql = q => psql(['-c', q]).trim();
const resultados = []; let fallos = 0;
/* QA-001: una prueba que depende de otra que falló queda BLOQUEADA (no se ejecuta ni cuenta como fallo independiente;
   la suite sigue terminando con error porque falló su prerrequisito). */
const fallidas = new Set(); let bloqueadas = 0;
async function prueba(nombre, fn, page, requiere = []) {
  const falta = requiere.filter(x => fallidas.has(x));
  if (falta.length) { bloqueadas++; resultados.push({ nombre, ok: false, bloqueada: true, error: 'bloqueada: falló ' + falta.join(', ') }); console.log(`  ⊘ ${nombre}\n     bloqueada: falló «${falta.join('», «')}»`); return; }
  const t0 = Date.now();
  try { await fn(); resultados.push({ nombre, ok: true, ms: Date.now() - t0 }); console.log(`  ✔ ${nombre}`); }
  catch (e) { fallos++; fallidas.add(nombre); resultados.push({ nombre, ok: false, error: e.message, ms: Date.now() - t0 }); console.log(`  ✘ ${nombre}\n     ${e.message}`); if (page) await page.screenshot({ path: path.join(OUT, `fallo-${resultados.length}.png`), fullPage: true }).catch(() => { }); }
}
const assert = (c, m) => { if (!c) throw new Error(m); };
const espera = ms => new Promise(r => setTimeout(r, ms));
async function hasta(fn, ms = 15000, msg = 'tiempo agotado') { const t = Date.now(); while (Date.now() - t < ms) { try { const v = await fn(); if (v) return v; } catch { } await espera(250); } throw new Error(msg); }

// ---------- 1. Base de datos: misma secuencia que producción (esquema v2 con datos + migración v3) ----------
console.log('Preparando base de pruebas…');
execFileSync(process.execPath, [pgcli, '--reset', DB]);
psql(['-f', `${ROOT}/tests/sql/00_supabase_emul.sql`]);
psql(['-f', `${ROOT}/supabase/dgp_mvp_completo.sql`]);
psql(['-f', `${ROOT}/supabase/v3_produccion.sql`]);
psql(['-f', `${ROOT}/supabase/v3_produccion.sql`]); // idempotencia
// Migraciones posteriores a la v3, en el orden de supabase/migraciones/ORDEN.txt y dos veces (idempotencia), igual que en producción.
// Fuera las marcadas «solo-produccion» (la limpieza puntual de la demo del 30-oct borra los datos que usan las pruebas).
const ORDEN = fs.readFileSync(`${ROOT}/supabase/migraciones/ORDEN.txt`, 'utf8').split('\n').map(l => l.trim()).filter(l => l && !l.startsWith('#'));
const MIGRACIONES = ORDEN.filter(l => !/\bsolo-produccion\b/.test(l)).map(l => l.split(/\s+/)[0]);
const sinOrden = fs.readdirSync(`${ROOT}/supabase/migraciones`).filter(f => /^\d{4}-.*\.sql$/.test(f) && !ORDEN.some(l => l.split(/\s+/)[0] === f));
if (sinOrden.length) throw new Error(`Migraciones fuera de ORDEN.txt: ${sinOrden.join(', ')}`);
for (let i = 0; i < 2; i++) for (const f of MIGRACIONES) psql(['-f', `${ROOT}/supabase/migraciones/${f}`]);
// Datos de la prueba: la flota real (migración del 17-nov) llega sin conductores y los vehículos demo, que los tenían, quedan
// inactivos. Se asignan los conductores demo a la flota real; Luis Herrera (el conductor de las pruebas) va en el camión grande,
// que el motor llena primero, así que siempre tiene ruta.
sql(`update vehiculos v set conductor = x.c, ayudante = x.a from (values ('DE2623','Luis Herrera','Omar Cedeño'),('DE9093','Ana Morales','Rubén Díaz'),
  ('CY1330','José Batista','Kevin Soto'),('ED1349','Carlos Pinzón','Iván Mendoza'),('DE4837','Edwin Castillo','Yariel Pérez'),('DI1897','Ricardo Vargas','Luis Quintero'),
  ('DI5317','Abdiel Gómez',null)) as x(p, c, a) where v.placa = x.p`);
// El aviso de WhatsApp al salir de bodega existe pero DGP lo apagó el 27-nov (regla avisos_cliente.salida). Las pruebas lo encienden
// para seguir cubriendo la plantilla dgp_salida_ruta y el envío real a Meta.
sql(`update reglas set valor = jsonb_set(valor, '{salida}', 'true') where clave = 'avisos_cliente'`);
sql(`insert into auth.users (email, encrypted_password, raw_app_meta_data) values ('admin@dgp.test', crypt('Inicial12345', gen_salt('bf')), '{"rol":"admin","activo":true,"nombre":"Miguel Admin"}')`);
sql(`update perfiles set debe_cambiar_clave = true where email = 'admin@dgp.test'`);

// ---------- 2. Edge Functions reales (Deno) + emulador ----------
const WA_APP_SECRET = META_APP.secreto;   // la misma app de Meta antes (secretos) y después (conexión desde la plataforma)
const envBase = { SUPABASE_URL: API, SUPABASE_ANON_KEY: ANON, SUPABASE_SERVICE_ROLE_KEY: SERVICE, ALLOWED_ORIGINS: WEB,
  WA_TOKEN: 'WA_TOKEN_PRUEBA', WA_PHONE_NUMBER_ID: 'PHONE_ID_PRUEBA', WA_VERIFY_TOKEN: 'verifica-123', WA_APP_SECRET, WA_CRON_SECRET: 'cron-123', WA_WABA_ID: 'WABA1', WA_GRAPH_BASE: `${API}/mock/meta`,
  ZOHO_CLIENT_ID: 'cid', ZOHO_CLIENT_SECRET: 'csec', ZOHO_REFRESH_TOKEN: 'RT_PRUEBA', ZOHO_ORG_ID: 'ORG1', ZOHO_PAGS_POR_LLAMADA: '1', ZOHO_ACCOUNTS_URL: `${API}/mock/zoho`, ZOHO_API_URL: `${API}/mock/zoho`,
  GOOGLE_MAPS_API_KEY: 'GKEY_PRUEBA', GOOGLE_PLACES_URL: `${API}/mock/google/places`, GOOGLE_GEOCODE_URL: `${API}/mock/google/geocode` };
const funciones = { usuarios: { port: 8201, verifyJwt: true }, whatsapp: { port: 8202, verifyJwt: false }, zoho: { port: 8203, verifyJwt: true }, ia: { port: 8204, verifyJwt: true }, geo: { port: 8205, verifyJwt: true } };
const procs = [];
// Un fallo a mitad de la suite no debe dejar Edge Functions vivas: la siguiente ejecución probaría el código VIEJO en esos puertos.
process.on('exit', () => procs.forEach(p => { try { p.kill(); } catch { } }));
for (const s of ['SIGINT', 'SIGTERM']) process.on(s, () => process.exit(130));
for (const [n, f] of Object.entries(funciones)) {
  const p = spawn(DENO, ['run', '-A', '--no-lock', `${ROOT}/supabase/functions/${n}/index.ts`], { env: { ...process.env, ...envBase, DENO_SERVE_ADDRESS: `tcp:127.0.0.1:${f.port}`, NO_COLOR: '1' }, stdio: ['ignore', 'pipe', 'pipe'] });
  p.stderr.on('data', d => { const s = String(d); if (/AddrInUse/.test(s)) { console.error(`[${n}] puerto ${f.port} ocupado por otro proceso: se aborta para no probar código viejo`); process.exit(2); } if (!/Listening|Download|Warning/.test(s)) process.stderr.write(`[${n}] ${s}`); });
  procs.push(p);
}
const mock = await iniciar({ port: 54321, db: DB, funciones });
// C1 (8-dic-2026): la web de pruebas se sirve con la CSP REAL de vercel.json (sin 'unsafe-inline' en scripts), cambiando solo el
// dominio de Supabase por el emulador. Cualquier violación de CSP en el navegador cuenta como fallo (prueba al final).
const CSP_E2E = JSON.parse(fs.readFileSync(path.join(ROOT, 'vercel.json'), 'utf8')).headers.flatMap(h => h.headers).find(h => h.key === 'Content-Security-Policy').value
  .replace(/https:\/\/zeejqutxvpmbozlkkfpe\.supabase\.co/g, API).replace(/wss:\/\/zeejqutxvpmbozlkkfpe\.supabase\.co/g, API.replace('http', 'ws'));
const violacionesCSP = [];
// Web estática (lo mismo que publica Vercel) con config.js apuntando al emulador
const web = http.createServer((req, res) => {
  const u = new URL(req.url, WEB); let f = decodeURIComponent(u.pathname); if (f.endsWith('/')) f += 'index.html';
  if (f === '/js/config.js') { res.writeHead(200, { 'content-type': 'application/javascript' }); return res.end(`window.DGP_CONFIG = { produccion: true, version: '3.0-e2e', url: '${API}', key: '${ANON}', ai: { activa: true } };`); }
  const fp = path.join(ROOT, 'public', f); if (!fp.startsWith(path.join(ROOT, 'public')) || !fs.existsSync(fp)) { res.writeHead(404); return res.end(); }
  const ext = path.extname(fp); res.writeHead(200, { 'content-security-policy': CSP_E2E, 'content-type': { '.html': 'text/html', '.js': 'application/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.webmanifest': 'application/manifest+json' }[ext] || 'application/octet-stream' }); fs.createReadStream(fp).pipe(res);
}).listen(8080, '127.0.0.1');
await hasta(async () => { for (const f of Object.values(funciones)) { const r = await fetch(`http://127.0.0.1:${f.port}/`, { method: 'OPTIONS' }); if (!r.ok) return false; } return true; }, 120000, 'las Edge Functions no arrancaron');

const browser = await chromium.launch();
async function nuevaPagina() {
  const ctx = await browser.newContext({ viewport: { width: 1360, height: 900 }, serviceWorkers: 'block', geolocation: { latitude: 8.98, longitude: -79.52 }, permissions: ['geolocation'] });
  await ctx.route(/(openstreetmap|project-osrm|fonts\.g)/, r => r.abort());
  const page = await ctx.newPage(); page.on('dialog', d => d.accept(d.defaultValue() || undefined));
  page.on('pageerror', e => { fallos++; resultados.push({ nombre: 'Error inesperado de navegador', ok: false, error: e.message }); console.log('     [pageerror]', e.message); });
  page.on('console', m => { if (/Content Security Policy|Content-Security-Policy/i.test(m.text())) violacionesCSP.push(m.text().slice(0, 300)); });
  page.on('console', m => { if ((m.type() === 'error' || m.type() === 'warning') && !/net::ERR_FAILED|Service Worker registration blocked/.test(m.text())) console.log(`     [console.${m.type()}]`, m.text().slice(0, 300)); });
  return page;
}
async function login(page, url, email, pass) {
  await page.goto(url); await page.waitForSelector('#auth-email');
  await page.fill('#auth-email', email); await page.fill('#auth-pass', pass); await page.click('#auth-go');
}
async function cambiarClave(page, nueva) { await page.waitForSelector('#auth-p1'); await page.fill('#auth-p1', nueva); await page.fill('#auth-p2', nueva); await page.click('#auth-form button[type=submit]'); }
// Dibuja una firma en el lienzo de la app del conductor (como lo haría el cliente con el dedo)
async function firmar(page) { await page.locator('canvas.sig').scrollIntoViewIfNeeded(); const b = await page.locator('canvas.sig').boundingBox(); await page.mouse.move(b.x + 20, b.y + 30); await page.mouse.down(); await page.mouse.move(b.x + 80, b.y + 60, { steps: 5 }); await page.mouse.move(b.x + 140, b.y + 25, { steps: 5 }); await page.mouse.up(); }
const torreLista = page => page.waitForFunction(() => /Sincronizado/.test(document.getElementById('ctx-sync')?.textContent || ''), null, { timeout: 30000 });
const tokenDe = page => page.evaluate(() => JSON.parse(localStorage.getItem('dgp-auth')).access_token);
const rest = (ruta, tok, init = {}) => fetch(`${API}/rest/v1/${ruta}`, { ...init, headers: { apikey: ANON, Authorization: `Bearer ${tok}`, 'content-type': 'application/json', Prefer: 'return=representation', ...(init.headers || {}) } });
const fn = (n, tok, body, headers = {}) => fetch(`${API}/functions/v1/${n}`, { method: 'POST', headers: { apikey: ANON, Authorization: `Bearer ${tok}`, 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) });

console.log('Pruebas:');
const admin = await nuevaPagina();
let clavePlan, claveCond, conductorNombre = 'Luis Herrera';

await prueba('API sin sesión (clave anon) no lee ni escribe datos', async () => {
  const r = await rest('pedidos?select=*', ANON); assert(r.status === 401, `esperaba 401, recibí ${r.status}`);
  const w = await rest('auditoria', ANON, { method: 'POST', body: JSON.stringify({ entidad: 'x', accion: 'y' }) }); assert(w.status === 401, `escritura anon devolvió ${w.status}`);
  const f = await fn('ia', ANON, { messages: [{ role: 'user', content: 'hola' }] }); assert(f.status === 401, `IA sin sesión devolvió ${f.status}`);
});
await prueba('Contraseña incorrecta muestra error y no entra', async () => {
  await login(admin, WEB + '/index.html', 'admin@dgp.test', 'mala');
  await admin.waitForFunction(() => /incorrectos/.test(document.getElementById('auth-msg')?.textContent || ''));
  await admin.screenshot({ path: path.join(OUT, 'login.png') });
}, admin);
await prueba('Primer acceso del admin obliga a cambiar la contraseña temporal', async () => {
  await login(admin, WEB + '/index.html', 'admin@dgp.test', 'Inicial12345');
  await admin.waitForSelector('#auth-p1'); await admin.fill('#auth-p1', 'corta'); await admin.fill('#auth-p2', 'corta'); await admin.click('#auth-form button[type=submit]');
  await admin.waitForFunction(() => /Mínimo 10/.test(document.getElementById('auth-msg')?.textContent || ''));
  await cambiarClave(admin, 'AdminSegura2026'); await torreLista(admin);
  assert(sql(`select debe_cambiar_clave from perfiles where email='admin@dgp.test'`) === 'f', 'no se limpió debe_cambiar_clave');
  assert(await admin.isVisible('.nav button[data-v=usuarios]'), 'admin no ve Usuarios');
  assert((await admin.textContent('#user-box')).includes('Miguel Admin'), 'no muestra el usuario');
  assert(!(await admin.isVisible('#user-sel')), 'sigue el selector de usuarios de la demo');
}, admin);
await prueba('Admin crea un planificador con contraseña temporal (Edge Function usuarios)', async () => {
  await admin.click('.nav button[data-v=usuarios]'); await admin.waitForSelector('#usr-new');
  await admin.click('#usr-new'); await admin.fill('#u-email', 'plan@dgp.test'); await admin.fill('#u-nombre', 'Pedro Planificador'); await admin.selectOption('#u-rol', 'planificador'); await admin.click('#u-ok');
  await admin.waitForSelector('dd.code'); clavePlan = (await admin.textContent('dd.code')).trim(); assert(clavePlan.length >= 12, 'clave temporal corta');
  assert(sql(`select rol||'|'||activo::int||'|'||debe_cambiar_clave::int from perfiles where email='plan@dgp.test'`) === 'planificador|1|1', 'perfil mal creado');
  await admin.click('#modal-body button:has-text("Listo")');
}, admin);
await prueba('Conductor sin persona vinculada es rechazado; con persona se crea', async () => {
  await admin.click('#usr-new'); await admin.fill('#u-email', 'luis@dgp.test'); await admin.fill('#u-nombre', 'Luis Herrera'); await admin.selectOption('#u-rol', 'conductor'); await admin.click('#u-ok');
  await admin.waitForFunction(() => /vinculado/.test(document.getElementById('u-msg')?.textContent || ''));
  const pid = sql(`select id from personas where nombre='${conductorNombre}'`);
  await admin.selectOption('#u-persona', pid); await admin.click('#u-ok');
  await admin.waitForSelector('dd.code'); claveCond = (await admin.textContent('dd.code')).trim(); await admin.click('#modal-body button:has-text("Listo")');
  assert(sql(`select persona_id from perfiles where email='luis@dgp.test'`) === pid, 'persona no vinculada');
  // 6-dic-2026: al crear otro usuario, esa persona se ve deshabilitada con el correo al que está vinculada (no desaparece)
  await admin.click('#usr-new'); await admin.waitForSelector('#u-persona');
  const opt = await admin.evaluate(id => { const o = [...document.querySelectorAll('#u-persona option')].find(x => x.value === id); return o ? { dis: o.disabled, t: o.textContent } : null; }, pid);
  assert(opt && opt.dis && /luis@dgp\.test/.test(opt.t), `la persona vinculada no se ve deshabilitada con su usuario: ${JSON.stringify(opt)}`);
  await admin.evaluate(() => closeModal());
}, admin);
// 14-dic-2026 (Miguel): casilla «Es conductor» crea su ficha en Personas; repetir el nombre reutiliza la ficha sin usuario
await prueba('Es conductor: el alta crea la persona conductor y la vincula', async () => {
  await admin.click('#usr-new'); await admin.fill('#u-email', 'chofer.nuevo@dgp.test'); await admin.fill('#u-nombre', 'Chofer Nuevo Casilla');
  await admin.check('#u-cond'); assert(await admin.isHidden('#u-persona-f'), 'la persona del maestro debería ocultarse'); await admin.fill('#u-tel', '+507 6000-1111'); await admin.click('#u-ok');
  await admin.waitForSelector('dd.code'); await admin.click('#modal-body button:has-text("Listo")');
  const per = sql(`select p.rol || '|' || coalesce(p.telefono,'') || '|' || (f.persona_id = p.id) from perfiles f join personas p on p.id = f.persona_id where f.email = 'chofer.nuevo@dgp.test'`);
  assert(/^conductor\|\+507 6000-1111\|(t|true)$/.test(per), 'persona no creada o no vinculada: ' + per);
  assert(sql(`select rol from perfiles where email = 'chofer.nuevo@dgp.test'`) === 'conductor', 'el rol no quedó en conductor');
}, admin);
await prueba('Matriz de permisos: conceder y retirar queda auditado por el servidor', async () => {
  await admin.click('#usr-tabs button[data-t=roles]'); const cb = admin.locator('[data-rp="verificador|ver.avisos"]'); await cb.waitFor();
  await cb.check(); await hasta(() => sql(`select count(*) from rol_permisos where rol='verificador' and permiso='ver.avisos'`) === '1');
  await cb.uncheck(); await hasta(() => sql(`select count(*) from rol_permisos where rol='verificador' and permiso='ver.avisos'`) === '0');
  assert(+sql(`select count(*) from auditoria where entidad='rol_permisos' and actor='Miguel Admin'`) >= 2, 'sin auditoría de la matriz');
  assert(await admin.locator('[data-rp="admin|ver.torre"]').isDisabled(), 'la columna admin debe estar bloqueada');
  await admin.screenshot({ path: path.join(OUT, 'roles.png') });
  await admin.click('#rol-new'); await admin.fill('#r-nom', 'Supervisor de despacho'); await admin.selectOption('#r-base', 'planificador'); await admin.click('#r-ok');
  await hasta(() => sql(`select count(*) from rol_permisos where rol='supervisor_de_despacho'`) === sql(`select count(*) from rol_permisos where rol='planificador'`), 15000, 'nuevo rol sin permisos copiados');
}, admin);

const plan = await nuevaPagina();
await prueba('Planificador: primer acceso, menú según su rol', async () => {
  await login(plan, WEB + '/index.html', 'plan@dgp.test', clavePlan); await cambiarClave(plan, 'Planificar2026x'); await torreLista(plan);
  for (const v of ['usuarios', 'integraciones', 'reglas', 'verif', 'gd', 'incent']) assert(!(await plan.isVisible(`.nav button[data-v=${v}]`)), `planificador ve ${v}`);
  for (const v of ['torre', 'pedidos', 'plan', 'manif']) assert(await plan.isVisible(`.nav button[data-v=${v}]`), `planificador no ve ${v}`);
}, plan);
await prueba('Planificador valida, genera propuesta y publica rutas', async () => {
  await plan.click('.nav button[data-v=pedidos]'); await plan.click('#b-validar');
  await hasta(() => +sql(`select count(*) from pedidos where estado <> 'pendiente_validar'`) > 0, 20000, 'no validó');
  await plan.click('.nav button[data-v=plan]'); await plan.click('#b-plan');
  if (await plan.waitForSelector('#pl-rehacer', { timeout: 3000 }).catch(() => null)) await plan.click('#pl-rehacer');   // la semilla puede traer una propuesta
  // La semilla ya trae rutas demo: hay que esperar a la PROPUESTA (rutas simuladas) y a que el motor termine (botón habilitado)
  await hasta(() => +sql(`select count(*) from rutas where estado = 'simulada'`) > 0, 60000, 'no generó la propuesta');
  await plan.waitForSelector('#b-aprobar:not([disabled])', { timeout: 60000 });
  // 4-dic-2026: con una propuesta ya hecha, «Planificar» avisa qué se pierde antes de rehacerla
  await plan.click('#b-plan'); await plan.waitForSelector('#pl-rehacer', { timeout: 10000 });
  assert(/vuelven a ser candidatos/.test(await plan.textContent('#modal-body')), 'el aviso no explica qué pasa al replanificar');
  await plan.evaluate(() => closeModal());
  // 5-dic-2026: una propuesta de un día anterior que nunca se publicó retenía sus pedidos y se veía con la del día.
  // Ahora «Planificar» la menciona en el aviso y la libera; sus pedidos vuelven a ser candidatos.
  const rv = sql(`select id from rutas where estado='simulada' order by codigo limit 1`), pv = +sql(`select count(*) from pedidos where ruta_id='${rv}'`);
  sql(`update rutas set fecha = fecha - 3 where id='${rv}'`); await plan.evaluate(async () => { await loadAll(); render(); });
  assert(!(await plan.evaluate(id => rutasPlanDia().some(r => r.id === id), rv)), 'la propuesta de otro día aparece en la planificación del día');
  await plan.click('#b-plan'); await plan.waitForSelector('#pl-rehacer', { timeout: 10000 });
  assert(/propuesta sin publicar del/.test(await plan.textContent('#modal-body')), 'el aviso no menciona la propuesta anterior sin publicar');
  await plan.evaluate(async () => { closeModal(); await planificar(true); });   // igual que «Planificar» del aviso, esperando a que termine
  assert(sql(`select count(*) from rutas where id='${rv}'`) === '0', 'no liberó la propuesta anterior sin publicar');
  assert(+sql(`select count(*) from rutas where estado = 'simulada'`) > 0, 'no regeneró la propuesta');
  // 6-dic-2026: el código del viaje lleva el número de su ruta delante (R7 → 7R-01) y no se repite en el día
  const malos = sql(`select count(*) from rutas where zona_codigo ~ '^R[0-9]+$' and codigo !~ ('^' || substr(zona_codigo, 2) || 'R-[0-9]{2}$')`);
  assert(malos === '0', `${malos} viajes sin el número de su ruta en el código`);
  assert(sql(`select count(*) from (select fecha, codigo from rutas group by 1, 2 having count(*) > 1) x`) === '0', 'códigos de viaje repetidos en el día');
  assert(pv > 0, 'la ruta de prueba no tenía pedidos');
  await plan.waitForSelector('#b-aprobar:not([disabled])', { timeout: 60000 });
  // 3-dic-2026: viajes que no llegan al mínimo → advertencia al publicar; se eligen «que salgan igualmente» y queda quién lo aceptó
  const bajo = +sql(`select count(*) from rutas where estado = 'simulada' and valor < minimo`);
  await plan.click('#b-aprobar');
  if (bajo) { await plan.waitForSelector('#ap-igual', { timeout: 15000 }); await plan.click('#ap-igual'); }
  await hasta(() => +sql(`select count(*) from rutas where estado = 'publicada'`) > 0, 30000, 'no publicó');
  assert(sql(`select count(*) from auditoria where actor='Pedro Planificador' and entidad='rutas'`) !== '0', 'acciones sin actor real en auditoría');
  assert(sql(`select count(*) from rutas where estado = 'publicada' and valor < minimo and minimo_aceptado_por is distinct from 'Pedro Planificador'`) === '0', 'se publicó un viaje bajo el mínimo sin registrar quién lo aceptó');
}, plan);
// 3-dic-2026 (reunión): armado con «marcar todo», manifiesto fijo al empezar y factura de última hora en un manifiesto adicional
await prueba('Manifiesto del día: marcar todo, factura nueva en manifiesto adicional con su armador y quitar factura con mensaje claro', async () => {
  const vid = sql(`select id from vehiculos where placa='DE2623'`);
  const fecha = sql(`select fecha::text from rutas where vehiculo_id='${vid}' and estado='publicada' order by fecha desc limit 1`);
  assert(fecha, 'el camión DE2623 no tiene ruta publicada');
  await admin.evaluate(async () => { await loadAll(); render(); });   // las rutas las publicó el planificador en su sesión
  await admin.click('.nav button[data-v=manif]'); await admin.waitForSelector(`[data-mdarm="${vid}"]`, { timeout: 15000 });
  // 7-dic: cada camión muestra conductor y monto en dólares (pantalla, manifiesto por camión y total)
  const mm = await admin.evaluate(vid => { const c = mdCamiones(MD.fecha).find(x => x.id === vid); const usd = mdUsd(mdValor(c)); return { usd, cond: mdConductores(c), pant: document.getElementById('md-cams').textContent, cam: mdHtmlCamion(c), tot: mdHtmlTotal([c]) }; }, vid);
  assert(/Monto \$/.test(mm.pant) && mm.pant.includes(mm.usd), 'la pantalla no muestra el monto $ del camión');
  // 11-dic-2026 (Miguel): el manifiesto por camión va sin montos, con todo en la franja (conductor, armador, ruta) y sin columna SKU
  assert(!mm.cam.includes(mm.usd) && mm.cam.includes(mm.cond) && mm.cam.includes('Armador:') && !/<th>SKU<\/th>/.test(mm.cam), 'el manifiesto por camión debe ir sin monto $ y con conductor y armador en la franja, sin columna SKU');
  assert(mm.tot.includes(mm.usd) && mm.tot.includes(mm.cond), 'el manifiesto total no trae monto $ y conductor por camión');
  await admin.selectOption(`[data-mdarm="${vid}"]`, 'Marta Rojas');
  await hasta(() => sql(`select armador||'|'||numero from armados where vehiculo_id='${vid}'`) === 'Marta Rojas|1', 15000, 'armador principal no asignado');
  await admin.waitForSelector(`[data-mdarmar="${vid}"]`); await admin.click(`[data-mdarmar="${vid}"]`);
  await admin.click('#ma-todo'); await admin.click('#ma-save');
  await hasta(() => sql(`select estado||'|'||(pedidos is not null)::text from armados where vehiculo_id='${vid}' and numero=1`) === 'en_proceso|true', 15000, 'el armado no quedó en proceso con sus facturas fijas');
  const nPed = +sql(`select cardinality(pedidos) from armados where vehiculo_id='${vid}' and numero=1`);
  const uds = +sql(`select coalesce(sum(l.cantidad_cajas),0) from pedido_lineas l join pedidos p on p.id=l.pedido_id join rutas r on r.id=p.ruta_id where r.vehiculo_id='${vid}' and r.fecha='${fecha}'`);
  const sac = +sql(`select coalesce(sum(value::numeric),0) from armados, jsonb_each_text(sacado) where vehiculo_id='${vid}' and numero=1`);
  assert(sac === uds, `«Marcar todo» no marcó las cantidades del manifiesto: ${sac} de ${uds} · ` + sql(`select sacado::text from armados where vehiculo_id='${vid}' and numero=1`).slice(0, 300) + ' · ' + sql(`select string_agg(l.sku||'='||l.cantidad_cajas, ',') from pedido_lineas l join pedidos p on p.id=l.pedido_id join rutas r on r.id=p.ruta_id where r.vehiculo_id='${vid}' and r.fecha='${fecha}'`).slice(0, 300));
  // Factura de última hora: se pasa una factura de otro camión al DE2623 (planificador, forzando la capacidad)
  const dest = sql(`select id from rutas where vehiculo_id='${vid}' and estado='publicada' and fecha='${fecha}' limit 1`);
  const pid = sql(`select p.id from pedidos p join rutas r on r.id=p.ruta_id where r.vehiculo_id<>'${vid}' and r.estado='publicada' and r.fecha='${fecha}' limit 1`);
  const fac = sql(`select coalesce(numero_factura, numero_so) from pedidos where id='${pid}'`);
  // 4-dic-2026: entre camiones solo se mueve dentro de la misma ruta; la «factura de última hora» es una que no va en ningún camión
  await admin.evaluate(async ([pid, dest]) => { await loadAll(); const p = S.pedidos.find(x => x.id === pid); const rid = p.ruta_id;
    await DB.update('pedidos', { id: pid }, { ruta_id: null, estado: 'elegible' }); await loadAll(); const r = S.rutas.find(x => x.id === rid); if (r) await rehacerRuta(r, 'prueba: factura sin camión');
    await loadAll(); await moverPedido(pid, dest, 'factura de última hora (prueba)', true); }, [pid, dest]);
  await hasta(() => sql(`select count(*) from alertas where titulo like '%${fac}%armado ya empezado%'`) !== '0', 15000, 'no avisó a bodega que hace falta manifiesto adicional · diag: ' + sql(`select string_agg(numero||':'||estado, ',') from armados where vehiculo_id='${vid}'`) + ' · pedido en ' + sql(`select coalesce(r.codigo,'-')||'/'||p.estado from pedidos p left join rutas r on r.id=p.ruta_id where p.id='${pid}'`) + ' · dest ' + sql(`select codigo||'/'||estado||'/'||fecha from rutas where id='${dest}'`) + ' · alertas ' + sql(`select string_agg(titulo, ' | ') from (select titulo from alertas order by created_at desc limit 4) x`));
  assert(+sql(`select cardinality(pedidos) from armados where vehiculo_id='${vid}' and numero=1`) === nPed, 'la factura nueva se coló en el manifiesto ya en armado');
  await admin.click('.nav button[data-v=torre]'); await admin.click('.nav button[data-v=manif]');
  await admin.waitForSelector(`[data-mdnuevoadic="${vid}"]`, { timeout: 15000 }); await admin.click(`[data-mdnuevoadic="${vid}"]`);
  await admin.click('#ad-ok'); await admin.waitForFunction(() => /Elige el armador/.test(document.getElementById('ad-err')?.textContent || ''));
  await admin.selectOption('#ad-arm', 'Diego Castillo'); await admin.click('#ad-ok');
  await hasta(() => sql(`select armador||'|'||numero||'|'||array_to_string(pedidos, ',') from armados where vehiculo_id='${vid}' and numero=2`) === `Diego Castillo|2|${pid}`, 15000, 'no se creó el manifiesto adicional #2 con la factura nueva y su armador');
  await admin.waitForSelector('[data-mdadic]', { timeout: 15000 });
  // Quitar factura: buscar algo que no existe da un mensaje claro (antes: «Elige la factura»)
  await admin.click('#md-quitar-fac'); await admin.fill('#mq-q', 'NO-EXISTE-999'); await admin.click('#mq-ok');
  await admin.waitForFunction(() => /Ninguna factura de este día coincide/.test(document.getElementById('mq-err')?.textContent || '')); await admin.evaluate(() => closeModal());
  await admin.screenshot({ path: path.join(OUT, 'manifiesto-adicional.png'), fullPage: true });
}, admin);
// 15-dic-2026 (Miguel): paquete agregado a un camión YA LIBERADO (fallas en bodega) → su manifiesto adicional en «Manifiesto del día»
await prueba('Manifiesto adicional para un camión ya liberado (15-dic-2026)', async () => {
  const dest = sql(`select r.id from rutas r join vehiculos v on v.id=r.vehiculo_id where r.estado='publicada' and v.placa<>'DE2623' and exists (select 1 from pedidos p where p.ruta_id=r.id) order by r.fecha desc, r.codigo limit 1`);
  assert(dest, 'sin viaje publicado para liberar');
  const vid = sql(`select vehiculo_id from rutas where id='${dest}'`); const fecha = sql(`select fecha::text from rutas where id='${dest}'`);
  const pid = sql(`select p.id from pedidos p join rutas r on r.id=p.ruta_id where r.vehiculo_id<>'${vid}' and r.estado='publicada' and r.fecha='${fecha}' limit 1`);
  assert(pid, 'sin factura de otro camión para agregar');
  const fac = sql(`select coalesce(numero_factura, numero_so) from pedidos where id='${pid}'`);
  sql(`update rutas set estado='liberada' where id='${dest}'`);
  try {
    await admin.evaluate(async ([pid, dest]) => { await loadAll(); const p = S.pedidos.find(x => x.id === pid); const rid = p.ruta_id;
      await DB.update('pedidos', { id: pid }, { ruta_id: null, estado: 'elegible' }); await loadAll(); const r = S.rutas.find(x => x.id === rid); if (r) await rehacerRuta(r, 'prueba: factura sin camión');
      await loadAll(); await anexarALiberada(S.pedidos.find(x => x.id === pid), S.rutas.find(x => x.id === dest), 'falla en bodega (prueba)'); }, [pid, dest]);
    assert(sql(`select ruta_id from pedidos where id='${pid}'`) === dest, 'la factura no quedó en el camión liberado');
    await hasta(() => sql(`select count(*) from alertas where titulo like '%${fac}%ya liberado%'`) !== '0', 15000, 'no avisó a bodega del manifiesto adicional del camión liberado');
    await admin.evaluate(async () => { await loadAll(); });
    await admin.click('.nav button[data-v=torre]'); await admin.click('.nav button[data-v=manif]');
    await admin.evaluate(f => { MD.fecha = f; MD.armFecha = null; renderManifDia(); }, fecha);
    await admin.waitForSelector(`[data-mdnuevoadic="${vid}"]`, { timeout: 15000 });
    const est = await admin.evaluate(([vid, pid]) => { const c = mdCamiones(MD.fecha).find(x => x.id === vid); return { lib: mdLiberado(c), enPrincipal: mdAlcance(c, MD.arm[c.id]).has(pid), nuevas: mdSinManifiesto(c).map(p => p.id), excl: MD.excl.has(vid), armable: !!document.querySelector(`[data-mdarm="${vid}"]`) }; }, [vid, pid]);
    assert(est.lib && !est.enPrincipal && JSON.stringify(est.nuevas) === JSON.stringify([pid]), 'el camión liberado no separa la factura nueva del manifiesto principal: ' + JSON.stringify(est));
    assert(est.excl, 'el camión liberado no debe sumar en el total del día por defecto');
    assert(!est.armable, 'el manifiesto principal de un camión liberado no se debe reabrir para armar');
    await admin.click(`[data-mdnuevoadic="${vid}"]`); await admin.selectOption('#ad-arm', 'Diego Castillo'); await admin.click('#ad-ok');
    await hasta(() => sql(`select armador||'|'||array_to_string(pedidos, ',') from armados where vehiculo_id='${vid}' and fecha='${fecha}' and numero>=2 order by numero desc limit 1`) === `Diego Castillo|${pid}`, 15000, 'no se creó el manifiesto adicional del camión liberado');
    await admin.waitForSelector('[data-mdadic]', { timeout: 15000 });
    await admin.screenshot({ path: path.join(OUT, 'manifiesto-adicional-liberado.png'), fullPage: true });
  } finally { sql(`update rutas set estado='publicada' where id='${dest}'`); await admin.evaluate(async () => { await loadAll(); }); }
}, admin);
// 15-dic-2026: Mesa de despacho. Fase 2: pasar un paquete de un viaje por salir a un camión ya LIBERADO (pide motivo del catálogo
// y quién lo confirma en sitio; entra como última parada) y relevar al conductor de un viaje EN RUTA (solo ese viaje, con permiso).
await prueba('Mesa de despacho: paquete a un camión liberado, cerrar y deshacer el cierre, relevo de conductor en ruta y reporte (15-dic-2026)', async () => {
  const q = t => String(t).replace(/'/g, "''");
  const a = sql(`select r.id||'|'||r.fecha::text from rutas r join vehiculos v on v.id=r.vehiculo_id where r.estado='publicada' and v.placa<>'DE2623' and exists (select 1 from pedidos p where p.ruta_id=r.id) order by r.fecha desc, r.codigo limit 1`);
  assert(a, 'sin viaje publicado para liberar'); const [dest, fecha] = a.split('|');
  const b = sql(`select r.id||'|'||p.id from pedidos p join rutas r on r.id=p.ruta_id where r.id<>'${dest}' and r.estado='publicada' and r.fecha='${fecha}' and (select count(*) from pedidos x where x.ruta_id=r.id)>1 order by r.codigo, p.numero_so limit 1`);
  assert(b, 'sin otro viaje publicado con más de un paquete'); const [orig, pid] = b.split('|');
  const condAnt = sql(`select coalesce(conductor,'') from rutas where id='${dest}'`); const vehCond = sql(`select coalesce(v.conductor,'') from vehiculos v join rutas r on r.vehiculo_id=v.id where r.id='${dest}'`);
  sql(`update rutas set estado='liberada' where id='${dest}'`);
  try {
    await admin.evaluate(async () => { await loadAll(); }); await admin.click('.nav button[data-v=torre]'); await admin.click('.nav button[data-v=mesa]');
    await admin.evaluate(f => { MS.f = MS_F0(); msDia(f); }, fecha);
    await admin.click(`[data-ms-rid="${orig}"]`); await admin.check(`[data-ms-sel="${pid}"]`); await admin.click('#ms-s-pasar');
    await admin.check(`input[name="ms-dest"][value="${dest}"]`);
    await admin.click('#ms-ok'); await hasta(async () => /motivo/i.test(await admin.innerText('#ms-err')), 5000, 'dejó aplicar sin motivo');
    await admin.selectOption('#ms-m-cod', 'bodega_olvido'); if (await admin.$('#ms-c-cap')) await admin.check('#ms-c-cap');
    await admin.click('#ms-ok'); await hasta(async () => /quién confirma/i.test(await admin.innerText('#ms-err')), 5000, 'no pidió quién confirma en sitio el movimiento a un camión liberado');
    await admin.fill('#ms-c-quien', 'Encargado de prueba'); await admin.check('#ms-c-fis'); await admin.click('#ms-ok');
    await hasta(() => sql(`select ruta_id from pedidos where id='${pid}'`) === dest, 20000, 'el paquete no pasó al camión liberado');
    assert(sql(`select count(*) from paradas where ruta_id='${orig}' and pedido_id='${pid}'`) === '0', 'el paquete sigue como parada del viaje de origen');
    await hasta(() => sql(`select estado||'|'||(secuencia = (select max(secuencia) from paradas where ruta_id='${dest}'))::text from paradas where ruta_id='${dest}' and pedido_id='${pid}'`) === 'pendiente|true', 10000, 'no entró como última parada pendiente del camión liberado');
    await hasta(() => sql(`select concat_ws('|', valor_nuevo->>'tipo', valor_nuevo->'destino'->>'estado', valor_nuevo->>'motivo', valor_nuevo->>'area', valor_nuevo->>'confirmo') from auditoria where entidad_id='${pid}' and valor_nuevo->>'mesa'='1' order by id desc limit 1`) === 'pasar|liberada|bodega_olvido|bodega|Encargado de prueba', 10000, 'la auditoría no guardó el viaje, su estado, el motivo, el área y quién confirmó');
    // cerrar el cliente desde la mesa y deshacer ese cierre («el chofer se equivocó»): vuelve a pendiente y el paquete a planificado
    await admin.waitForSelector('#modal:not(.on)', { state: 'attached', timeout: 15000 });
    await admin.click(`[data-ms-rid="${dest}"]`); await admin.check(`[data-ms-sel="${pid}"]`); await admin.click('#ms-s-cerrar');
    await admin.fill('#ms-rec', 'Recibe Prueba'); await admin.fill('#ms-comp', 'llamada con el chofer'); await admin.check('#ms-c-tot'); await admin.click('#ms-ok');
    await hasta(() => sql(`select s.estado||'|'||p.estado from paradas s join pedidos p on p.id=s.pedido_id where s.ruta_id='${dest}' and s.pedido_id='${pid}'`) === 'atendida|entregado', 20000, 'administración no pudo cerrar el cliente desde la mesa');
    await admin.waitForSelector('#modal:not(.on)', { state: 'attached', timeout: 15000 });
    await hasta(() => admin.evaluate(id => { const s = S.paradas.find(y => y.pedido_id === id && y.estado === 'atendida'); return !!s && !MS.sel.size; }, pid), 15000, 'la mesa no refrescó la parada cerrada');
    await admin.check(`[data-ms-sel="${pid}"]`); await admin.click('#ms-s-reabrir');
    await admin.click('#ms-ok'); await hasta(async () => /con quién/i.test(await admin.innerText('#ms-err')), 5000, 'dejó deshacer un cierre sin decir con quién se confirmó');
    await admin.fill('#ms-c-quien', 'Chofer de prueba'); await admin.click('#ms-ok');
    await hasta(() => sql(`select s.estado||'|'||p.estado||'|'||coalesce(s.receptor,'-')||'|'||coalesce(s.firma_de,'-') from paradas s join pedidos p on p.id=s.pedido_id where s.ruta_id='${dest}' and s.pedido_id='${pid}'`) === 'pendiente|planificado|-|-', 20000, 'no se deshizo el cierre de la parada');
    assert(sql(`select concat_ws('|', valor_anterior->>'estado', valor_anterior->>'receptor', valor_nuevo->>'estado') from auditoria where accion='parada_reabierta' order by id desc limit 1`) === 'atendida|Recibe Prueba|pendiente', 'la auditoría no guardó el cierre anterior');
    await admin.waitForSelector('#modal:not(.on)', { state: 'attached', timeout: 15000 });
    await admin.screenshot({ path: path.join(OUT, 'mesa-despacho.png'), fullPage: true });
    // relevo en ruta: solo ese viaje, el camión conserva su conductor
    sql(`update rutas set estado='en_ruta' where id='${dest}'`);
    const nuevo = sql(`select p.nombre from personas p where p.rol='conductor' and coalesce(p.activo,true) and p.nombre<>'${q(condAnt)}' and not exists (select 1 from rutas x where x.conductor=p.nombre and x.estado='en_ruta') order by p.nombre limit 1`);
    assert(nuevo, 'sin otro conductor activo');
    const pl = sql(`select f.id from perfiles f where f.rol='planificador' and f.activo limit 1`);
    if (pl) { let err = ''; try { sql(`begin; set local role authenticated; select set_config('request.jwt.claims', '{"sub":"${pl}","role":"authenticated"}', true); select public.mesa_cambiar_conductor('${dest}', '${q(nuevo)}', 'prueba sin permiso')::text; commit;`); } catch (e) { err = String(e.stderr || e.message || e); }
      assert(err && sql(`select coalesce(conductor,'') from rutas where id='${dest}'`) === condAnt, 'un planificador sin «mesa.operar» pudo relevar al conductor de un viaje en ruta'); }
    await admin.evaluate(async () => { await loadAll(); render(); }); await admin.click(`[data-ms-rid="${dest}"]`); await admin.click('#ms-a-cond');
    await admin.selectOption('#ms-cn', nuevo); await admin.click('#ms-ok'); await hasta(async () => /quién confirma/i.test(await admin.innerText('#ms-err')), 5000, 'no pidió quién confirma el relevo en sitio');
    await admin.fill('#ms-c-quien', 'Supervisor de prueba'); await admin.check('#ms-c-fis'); await admin.click('#ms-ok');
    await hasta(() => sql(`select conductor from rutas where id='${dest}'`) === nuevo, 20000, 'no relevó al conductor del viaje en ruta');
    assert(sql(`select nuevo from conductor_cambios where ruta_id='${dest}' order by created_at desc limit 1`) === nuevo, 'el relevo no quedó en el historial de cambios de conductor');
    assert(sql(`select coalesce(v.conductor,'') from vehiculos v join rutas r on r.vehiculo_id=v.id where r.id='${dest}'`) === vehCond, 'el relevo en ruta cambió también el conductor habitual del camión');
    await admin.waitForSelector('#modal:not(.on)', { state: 'attached', timeout: 15000 });
    await admin.click('[data-ms-tab="itv"]');
    await hasta(() => admin.evaluate(() => !!MS.itv.rows && msLotes().some(x => x.x.tipo === 'pasar' && x.x.area === 'bodega') && msLotes().some(x => x.x.tipo === 'conductor')), 15000, 'el reporte de intervenciones no muestra el paquete movido ni el relevo');
    await admin.screenshot({ path: path.join(OUT, 'mesa-intervenciones.png'), fullPage: true });
  } finally {
    sql(`begin; select set_config('dgp.cambio_conductor','1',true); update rutas set estado='publicada', conductor=nullif('${q(condAnt)}','') where id='${dest}'; commit;`);
    await admin.evaluate(async ([pid, orig]) => { await loadAll(); const p = S.pedidos.find(x => x.id === pid), r = S.rutas.find(x => x.id === orig);
      if (p && r && p.ruta_id !== orig) await msEjecutarMover([pid], { tipo: 'viaje', r }, { txt: 'restaurar prueba', motivo: 'otro', motivo_nombre: 'Otro', area: 'operaciones', nota: 'restaurar prueba', lote: DB.uuid(), tipo: 'pasar' });
      await loadAll(); render(); }, [pid, orig]).catch(e => console.log('     (restaurar mesa)', e.message));
    await admin.click('.nav button[data-v=torre]').catch(() => { });
  }
}, admin);
// 18-dic-2026: «sin gestionar». El conductor no cerró al cliente y el viaje se cerró hace días: el viaje queda fuera de la ventana
// de operación (S.rutasRef, sin paradas en memoria). Administración lo marca como entregado desde «Sin camión».
await prueba('Mesa de despacho: marcar como entregado un paquete sin gestionar de un viaje cerrado hace días (18-dic-2026)', async () => {
  const a = sql(`select r.id||'|'||p.id||'|'||r.fecha::text||'|'||s.id from rutas r join pedidos p on p.ruta_id=r.id and p.estado='planificado' join paradas s on s.ruta_id=r.id and s.pedido_id=p.id and s.estado='pendiente' where r.estado='publicada' order by r.fecha desc, r.codigo, p.numero_so limit 1`);
  assert(a, 'sin viaje publicado con un paquete planificado y su parada pendiente'); const [rid, pid, fecha, sid] = a.split('|');
  const odo = sql(`select coalesce(odometro_llegada::text,'null') from rutas where id='${rid}'`);   // cerrar un viaje exige el odómetro de llegada
  sql(`update rutas set estado='cerrada', fecha=current_date-10, odometro_llegada=coalesce(odometro_salida,0)+10 where id='${rid}'`);
  try {
    await admin.evaluate(async () => { await loadAll(); render(); });
    assert(await admin.evaluate(([rid, pid]) => !S.rutas.some(r => r.id === rid) && (S.rutasRef || []).some(r => r.id === rid) && !S.paradas.some(s => s.pedido_id === pid), [rid, pid]), 'el viaje cerrado hace 10 días debía quedar fuera de la ventana (en S.rutasRef y sin paradas en memoria)');
    await admin.click('.nav button[data-v=torre]'); await admin.click('.nav button[data-v=mesa]');
    await admin.evaluate(() => { MS.f = MS_F0(); MS.sinFecha = 'todas'; MS.sinEst = 'sin_gestionar'; MS.tab = 'sin'; renderMesa(); });
    await admin.click(`[data-ms-entregar="${pid}"]`); await admin.waitForSelector('#ms-ok', { timeout: 15000 });
    await admin.click('#ms-ok'); await hasta(async () => /quien recibió/i.test(await admin.innerText('#ms-err')), 5000, 'dejó marcar la entrega sin el nombre de quien recibió');
    await admin.fill('#ms-rec', 'Recibe Prueba'); await admin.fill('#ms-comp', 'el conductor lo confirmó por teléfono'); await admin.click('#ms-ok');
    await hasta(async () => /Confirma/i.test(await admin.innerText('#ms-err')), 5000, 'dejó marcar la entrega sin la casilla de confirmación');
    await admin.check('#ms-c-tot'); await admin.click('#ms-ok');
    await hasta(() => sql(`select s.estado||'|'||p.estado||'|'||coalesce(s.firma_de,'-')||'|'||coalesce(s.receptor,'-') from paradas s join pedidos p on p.id=s.pedido_id where s.id='${sid}'`) === 'atendida|entregado|administracion|Recibe Prueba', 20000, 'no se marcó como entregado el paquete sin gestionar del viaje cerrado');
    await hasta(() => sql(`select concat_ws('|', valor_nuevo->>'tipo', valor_nuevo->'origen'->>'estado', valor_nuevo->>'motivo', valor_nuevo->>'destino_txt') from auditoria where entidad_id='${sid}' and accion='cierre_administracion' order by id desc limit 1`) === 'cerrar|cerrada|conductor_app|Entrega total', 10000, 'la auditoría no guardó el cierre con el viaje cerrado y su motivo');
    await admin.waitForSelector('#modal:not(.on)', { state: 'attached', timeout: 15000 });
    await hasta(() => admin.evaluate(pid => !msSinCamion().some(p => p.id === pid), pid), 15000, 'el paquete entregado sigue en «Sin camión»');
  } finally {
    sql(`update paradas set estado='pendiente', resultado=null, receptor=null, firma_de=null, checkout_at=null where id='${sid}'; update pedidos set estado='planificado' where id='${pid}'; update rutas set estado='publicada', fecha='${fecha}', odometro_llegada=${odo} where id='${rid}'`);
    await admin.evaluate(async () => { await loadAll(); render(); }).catch(e => console.log('     (restaurar sin gestionar)', e.message));
    await admin.click('.nav button[data-v=torre]').catch(() => { });
  }
}, admin);
// 4-dic-2026: «Cambiar…» en la secuencia solo ofrece camiones de la misma ruta y el mismo día; «Diferir» guarda una fecha real
await prueba('Secuencia por ruta: cambio a camiones del mismo día (otra ruta en su grupo) y diferir con fecha real', async () => {
  const fecha = sql(`select fecha::text from rutas where estado='publicada' order by fecha desc limit 1`);
  await admin.evaluate(async f => { await loadAll(); S.planFecha = f; render(); }, fecha);
  await admin.click('.nav button[data-v=torre]'); await admin.click('.nav button[data-v=plan]');
  await admin.waitForSelector('[data-mover]', { timeout: 15000 });
  const malos = await admin.evaluate(() => [...document.querySelectorAll('[data-mover]')].flatMap(sel => { const p = S.pedidos.find(x => x.id === sel.dataset.mover); const r = S.rutas.find(x => x.id === p.ruta_id);
    // 10-dic-2026: también camiones de OTRA ruta, pero solo en su grupo («|otra») y siempre del mismo día
    return [...sel.options].filter(o => o.value && !['__diferir', '__quitar'].includes(o.value)).map(o => { const [id, otra] = o.value.split('|'); return { d: S.rutas.find(x => x.id === id), otra: !!otra }; })
      .filter(({ d, otra }) => !d || d.fecha !== r.fecha || (!otra && (d.zona_codigo || '') !== (r.zona_codigo || ''))).map(({ d }) => (d || {}).codigo); }));
  assert(!malos.length, 'el cambio ofrece camiones de otro día o de otra ruta fuera de su grupo: ' + malos.join(', '));
  // moverPedido rechaza pasar una factura a un camión de otra ruta
  const par = sql(`select p.id||'|'||d.id from pedidos p join rutas r on r.id=p.ruta_id join rutas d on d.fecha=r.fecha and d.id<>r.id and coalesce(d.zona_codigo,'')<>coalesce(r.zona_codigo,'') where r.estado='publicada' and d.estado='publicada' limit 1`);
  if (par) { const [pid, dest] = par.split('|'); const antes = sql(`select ruta_id from pedidos where id='${pid}'`);
    await admin.evaluate(async ([pid, dest]) => { await loadAll(); await moverPedido(pid, dest, 'prueba otra ruta', true); }, [pid, dest]);
    assert(sql(`select ruta_id from pedidos where id='${pid}'`) === antes, 'se movió una factura a un camión de otra ruta'); }
  // Diferir: fecha propuesta = próxima salida de su ruta; no acepta el mismo día; guarda fecha_programada
  const pid = sql(`select p.id from pedidos p join rutas r on r.id=p.ruta_id where r.estado='publicada' and r.fecha='${fecha}' and (select count(*) from pedidos q where q.ruta_id=r.id) > 1 limit 1`);
  assert(pid, 'no hay factura para diferir');
  const destino = sql(`select ('${fecha}'::date + 3)::text`);
  await admin.evaluate(async pid => { await loadAll(); await diferir(pid); }, pid);
  await admin.waitForSelector('#df-fecha', { timeout: 10000 });
  assert(/sale|no sale/.test(await admin.textContent('#df-hint')), 'sin pista de la próxima salida de la ruta');
  await admin.fill('#df-fecha', fecha); await admin.click('#df-ok');
  await admin.waitForFunction(() => /posterior/.test(document.getElementById('df-err')?.textContent || ''));
  await admin.fill('#df-fecha', destino); await admin.fill('#df-nota', 'cliente pide otro día (prueba)'); await admin.click('#df-ok');
  await hasta(() => sql(`select estado||'|'||coalesce(fecha_programada::text,'')||'|'||(ruta_id is null)::text from pedidos where id='${pid}'`) === `diferido|${destino}|true`, 15000, 'diferir no guardó la fecha');
  await hasta(() => sql(`select count(*) from auditoria where entidad='pedidos' and accion='diferido' and detalle like '%diferida al ' || to_char('${destino}'::date,'DD/MM/YYYY') || '%'`) !== '0', 15000, 'diferir sin auditoría con la fecha');
}, admin);
// 4-dic-2026: Pedidos con el mismo día que Planificación; anexar y resolver excepciones solo a camiones de su ruta
await prueba('Pedidos: filtro por día y anexar o resolver excepciones solo a su ruta', async () => {
  const fecha = sql(`select fecha::text from rutas where estado='publicada' order by fecha desc limit 1`);
  await admin.evaluate(async f => { await loadAll(); S.planFecha = f; S.pedTodosDias = false; render(); }, fecha);
  await admin.click('.nav button[data-v=torre]'); await admin.click('.nav button[data-v=pedidos]');
  await admin.waitForSelector('#ped-fecha', { timeout: 10000 });
  assert(await admin.inputValue('#ped-fecha') === fecha, 'el día de Pedidos no es el de Planificación');
  const fuera = await admin.evaluate(f => [...document.querySelectorAll('#tb-ped [data-anexar], #tb-ped [data-resolver]')].map(x => x.dataset.anexar || x.dataset.resolver).filter(id => !pedDelDia(S.pedidos.find(p => p.id === id), f)), fecha);
  assert(!fuera.length, 'Pedidos muestra pedidos de otro día: ' + fuera.length);
  const malos = await admin.evaluate(() => [...document.querySelectorAll('[data-anexar]')].flatMap(sel => { const p = S.pedidos.find(x => x.id === sel.dataset.anexar);
    return [...sel.options].filter(o => o.value).map(o => S.rutas.find(r => r.id === o.value)).filter(r => !r || r.fecha !== planFecha() || (zonaPed(p) && r.zona_codigo !== zonaPed(p))).map(r => (r || {}).codigo); }));
  assert(!malos.length, 'anexar ofrece camiones de otra ruta u otro día: ' + malos.join(', '));
  // Totales del filtro y rutas del día
  const tot = await admin.evaluate(() => { const v = [...document.querySelectorAll('#ped-kpis .tile .v')].map(x => +x.textContent); const f = planFecha();
    const rutasOp = [...document.querySelectorAll('[data-pfr]')].map(x => x.dataset.pfr).filter(k => k !== '__sin');
    const noSale = rutasOp.filter(k => { const z = zona(k) || {}; return z.tipo !== 'retiro' && z.dias && z.dias.length && !z.dias.includes(diaIso(f)) && !S.pedidos.some(p => pedRutaDe(p) === k && pedDelDia(p, f)); });
    const del = S.pedidos.filter(p => pedDelDia(p, f)); const sel = pedRutaSel(del);
    const m = [...document.querySelectorAll('#ped-kpis .tile .s b')].map(x => x.textContent); const B = L => 'B/. ' + fmt(L.reduce((s, p) => s + +p.valor, 0));
    const cam = sel.filter(p => p.ruta_id), sc = sel.filter(p => !p.ruta_id), est = e => sc.filter(p => p.estado === e), va = sc.filter(p => !['elegible', 'en_excepcion', 'diferido'].includes(p.estado));
    return { v, m, mOk: m[1] === B(cam) && m[2] === B(est('elegible')) && m[3] === B(va) && (() => { const t = document.querySelectorAll('#ped-kpis [data-fc]')[1].textContent; return t.startsWith(new Set(cam.map(p => p.numero_factura || 'SO:' + String(p.numero_so).split(' · ')[0])).size + ' factura') && t.includes(new Set(cam.map(p => p.cliente_id)).size + ' cliente'); })(),
      n: sel.length, pl: cam.length, el: est('elegible').length, va: va.length, ex: est('en_excepcion').length, di: est('diferido').length, noSale }; });
  // 7-dic: reparto completo (En camión + Elegibles + Por validar + Excepciones + Diferidos = total)
  assert(tot.v.length === 6 && tot.v[0] === tot.n && tot.v[1] === tot.pl && tot.v[2] === tot.el && tot.v[3] === tot.va && tot.v[4] === tot.ex && tot.v[5] === tot.di && tot.v.slice(1).reduce((a, b) => a + b, 0) === tot.v[0] && tot.mOk, 'totales de Paquetes no cuadran con el filtro: ' + JSON.stringify(tot));
  assert(!tot.noSale.length, 'el filtro de rutas ofrece rutas que no salen ese día: ' + tot.noSale.join(', '));
  { // 7-dic: «Validar elegibilidad» no reabre lo cerrado en Zoho y no cuenta como del día
    const pid = sql(`select id from pedidos where ruta_id is null and estado in ('elegible','pendiente_validar','diferido') limit 1`);
    if (pid) { sql(`update pedidos set estado='entregado_zoho', causa='prueba e2e', fecha=current_date where id='${pid}'`);
      const r = await admin.evaluate(async (pid) => { await loadAll(); await validar(); await loadAll(); const p = S.pedidos.find(x => x.id === pid); return { e: p && p.estado, dia: p ? pedDelDia(p, planFecha()) : null }; }, pid);
      assert(sql(`select estado from pedidos where id='${pid}'`) === 'entregado_zoho' && r.dia === false, 'Validar reabrió o contó un pedido cerrado en Zoho: ' + JSON.stringify(r));
      sql(`update pedidos set estado='elegible', causa=null where id='${pid}'`); await admin.evaluate(async () => { await loadAll(); render(); }); } }
  // 7-dic: filtros de Pedidos por cliente, estado y camión (tabla y totales) y de Planificación por cliente
  const fl = await admin.evaluate(async () => { const del = S.pedidos.filter(p => pedDelDia(p, planFecha())); const p0 = del.find(p => cli(p.cliente_id)); if (!p0) return { sin: true };
    const nom = cli(p0.cliente_id).nombre; const q = nom.slice(0, Math.min(6, nom.length)).toUpperCase();
    const esp = del.filter(p => pfNorm((cli(p.cliente_id) || {}).nombre).includes(pfNorm(q)) || pfNorm(p.numero_so).includes(pfNorm(q)) || pfNorm(p.numero_factura).includes(pfNorm(q)));
    PEDF.cli = q; render(); const a = { esp: esp.length, filas: document.querySelectorAll('#tb-ped tr').length, tile: +document.querySelector('#ped-kpis .tile .v').textContent };
    PEDF.cli = ''; PEDF.est = 'elegible'; render(); a.el = del.filter(p => !p.ruta_id && p.estado === 'elegible').length; a.tileEl = +document.querySelector('#ped-kpis .tile .v').textContent;
    PEDF.est = ''; PEDF.cam = '__sin'; render(); a.sin = del.filter(p => !p.ruta_id).length; a.tileSin = +document.querySelector('#ped-kpis .tile .v').textContent; PEDF.cam = '';
    const rd = rutasPlanDia(); const conCli = rd.find(r => S.paradas.some(st => st.ruta_id === r.id && st.cliente_id)); if (conCli) { const st = S.paradas.find(x => x.ruta_id === conCli.id && x.cliente_id);
      S.planCli = cli(st.cliente_id).nombre; render(); a.plan = (document.getElementById('plan-cli-n') || {}).textContent || ''; a.planOk = document.querySelectorAll('#plan-veh .card.veh').length >= 1; S.planCli = ''; render(); }
    return a; });
  if (!fl.sin) assert(fl.esp && fl.tile === fl.esp && fl.filas === fl.esp && fl.tileEl === fl.el && fl.tileSin === fl.sin && (fl.plan === undefined || (fl.planOk && / de \d+ viajes con /.test(fl.plan))), 'filtros de Pedidos / Planificación: ' + JSON.stringify(fl));
  await admin.check('#ped-todos'); await admin.waitForSelector('#ped-fecha:disabled'); await admin.uncheck('#ped-todos');
  // moverPedido rechaza anexar un pedido sin camión a un camión de otra ruta
  const par = sql(`select p.id||'|'||r.id from pedidos p join rutas r on r.estado in ('simulada','publicada') and r.zona_codigo is not null where p.ruta_id is null and p.zona_codigo is not null and p.zona_codigo<>r.zona_codigo and p.estado in ('elegible','diferido') limit 1`);
  if (par) { const [pid, dest] = par.split('|'); await admin.evaluate(async ([pid, dest]) => { await loadAll(); await moverPedido(pid, dest, 'prueba otra ruta', true); }, [pid, dest]);
    assert(sql(`select coalesce(ruta_id::text,'') from pedidos where id='${pid}'`) === '', 'se anexó un pedido a un camión de otra ruta'); }
  // Bajo el mínimo: agregar el viaje completo solo a otro camión de su ruta
  const rr = sql(`select o.id||'|'||d.id from rutas o join rutas d on d.fecha=o.fecha and d.id<>o.id and coalesce(d.zona_codigo,'')<>coalesce(o.zona_codigo,'') where o.estado in ('simulada','publicada') and d.estado in ('simulada','publicada') limit 1`);
  if (rr) { const [o, d] = rr.split('|'); const antes = sql(`select count(*) from pedidos where ruta_id='${o}'`);
    await admin.evaluate(async ([o, d]) => { await loadAll(); await anexarRuta(o, d); }, [o, d]);
    assert(sql(`select count(*) from pedidos where ruta_id='${o}'`) === antes, 'se anexó un viaje bajo el mínimo a un camión de otra ruta'); }
  // Almuerzo entre 12:00 y «hasta» (13:30), sobre el horario final
  assert(sql(`select count(*) from paradas where tipo='almuerzo' and (eta < '12:00' or eta > '13:30')`) === '0', 'almuerzo fuera de 12:00–13:30: ' + sql(`select string_agg(eta, ',') from paradas where tipo='almuerzo'`));
  // Totales de la propuesta del día
  await admin.click('.nav button[data-v=plan]'); await admin.waitForSelector('#plan-resumen .tile', { timeout: 15000 });
  const nPlan = +sql(`select count(*) from pedidos p join rutas r on r.id=p.ruta_id where r.fecha='${fecha}'`);
  assert(+(await admin.textContent('#plan-resumen .tile .v')) === nPlan, 'el total de planificados no cuadra con la base');
  // Anexar a un camión lleno: pide consentimiento con motivo y queda auditado
  const cand = await admin.evaluate(() => { const p = S.pedidos.find(p => !p.ruta_id && ['elegible', 'diferido'].includes(p.estado) && destinosDe(p).some(r => !cabe(r, veh(r.vehiculo_id) || {}, p).valor)); if (!p) return null; return [p.id, destinosDe(p).find(r => !cabe(r, veh(r.vehiculo_id) || {}, p).valor).id]; });
  if (cand) { const [pid, dest] = cand;
    await admin.evaluate(([pid, dest]) => anexarConsentido(pid, dest, 'prueba'), [pid, dest]);
    await admin.waitForSelector('#cs-go'); await admin.fill('#cs-nota', 'carga liviana (prueba)'); await admin.click('#cs-go');
    await admin.waitForFunction(() => /autorización/.test(document.getElementById('cs-err')?.textContent || ''));
    await admin.check('#cs-ok'); await admin.click('#cs-go');
    await hasta(() => sql(`select coalesce(ruta_id::text,'') from pedidos where id='${pid}'`) === dest, 20000, 'no se anexó con consentimiento');
    assert(sql(`select count(*) from auditoria where accion='capacidad_consentida'`) !== '0', 'sin auditoría del consentimiento'); }
  // 7-dic: CAMBIAR de camión (Planificación) a uno que se pasa del máximo: pide autorización en vez de bloquear
  const cam = await admin.evaluate(() => { for (const p of S.pedidos.filter(p => p.ruta_id)) { const o = S.rutas.find(r => r.id === p.ruta_id); if (!o || !editable(o)) continue; const d = mismosCamiones(o).find(r => !cabe(r, veh(r.vehiculo_id) || {}, p).valor); if (d) return [p.id, d.id]; } return null; });
  if (cam) { const [pid, dest] = cam; const n0 = +sql(`select count(*) from auditoria where accion='capacidad_consentida'`);
    await admin.evaluate(([pid, dest]) => anexarConsentido(pid, dest, 'prueba cambio'), [pid, dest]);
    await admin.waitForSelector('#cs-go'); assert(/Cambiar de camión/.test(await admin.textContent('#modal-body h2')), 'el modal no dice «Cambiar de camión»');
    await admin.fill('#cs-nota', 'cabe físicamente (prueba)'); await admin.check('#cs-ok'); await admin.click('#cs-go');
    await hasta(() => sql(`select coalesce(ruta_id::text,'') from pedidos where id='${pid}'`) === dest, 20000, 'no se cambió de camión con autorización');
    assert(+sql(`select count(*) from auditoria where accion='capacidad_consentida'`) > n0, 'sin auditoría del cambio autorizado'); }
  // 7-dic: agregar un VIAJE entero a un camión que se pasa del máximo: pide autorización y lo audita
  const vj = await admin.evaluate(() => { for (const o of S.rutas.filter(r => r.estado === 'simulada')) { const peds = S.pedidos.filter(p => p.ruta_id === o.id); if (!peds.length) continue; const t = totalesDe(peds); const d = mismosCamiones(o).find(r => r.estado === 'simulada' && cts(monto(r)) + cts(t.valor) > cts(maximoDe(veh(r.vehiculo_id) || {}))); if (d) return [o.id, d.id, peds.map(p => p.id)]; } return null; });
  if (vj) { const [o, d, ids] = vj;
    await admin.evaluate(([o, d]) => anexarRuta(o, d), [o, d]);
    await admin.waitForSelector('#cs-go'); assert(/viaje por encima del máximo/.test(await admin.textContent('#modal-body h2')), 'el modal del viaje no aparece');
    await admin.fill('#cs-nota', 'viaje liviano (prueba)'); await admin.check('#cs-ok'); await admin.click('#cs-go');
    await hasta(() => sql(`select count(*) from pedidos where id in ('${ids.join("','")}') and ruta_id='${d}'`) === String(ids.length), 20000, 'el viaje no se agregó con autorización');
    assert(sql(`select count(*) from auditoria where accion='capacidad_consentida' and detalle like 'Viaje %'`) !== '0', 'sin auditoría del viaje autorizado'); }
  // 8-dic: Torre por día con la lista de camiones (paquetes, monto $, conductor, mínimo y máximo)
  const tc = await admin.evaluate(() => { const r = S.rutas.find(r => S.pedidos.some(p => p.ruta_id === r.id)); if (!r) return null; document.getElementById('torre-fecha').value = r.fecha; render(); const v = veh(r.vehiculo_id) || {}; const t = document.getElementById('tb-cams').textContent; return { ok: t.includes(v.placa) && t.includes(usd(maximoDe(v))) && t.includes(usd(minimoDe(v))), t: t.slice(0, 200) }; });
  if (tc) assert(tc.ok, 'la torre no lista el camión con su mínimo y máximo: ' + tc.t);
  // 8-dic: tarjeta del camión en Planificación: ruta y camión i/N, placa, conductor, mínimo y máximo, paquetes, $, facturas, horas
  const tj = await admin.evaluate(() => { const c = document.querySelector('#plan-veh .card.veh'); if (!c) return null; const t = c.textContent; return ['Camión 1/', 'Placa', 'Conductor:', 'Capacidad mínima', 'Capacidad máxima', 'Paquetes', 'Facturas', 'Monto (con ITBMS)', 'Km a recorrer', 'Salida', 'Regreso', 'Cobros', 'Órdenes de compra', 'Paradas adicionales'].filter(x => !t.includes(x)); });
  if (tj) assert(!tj.length, 'a la tarjeta del camión le falta: ' + tj.join(', '));
  // 8-dic: «Añadir parada»: la recogida exige una orden de compra de la lista y el retiro una nota de crédito de Zoho
  const ap = await admin.evaluate(async () => { if (!S.rutas.some(r => SV_ABIERTAS.includes(r.estado))) return null; agregarServicio(null, 'recogida'); const o = {}; o.sel = !!document.getElementById('sv-ocsel') && document.getElementById('sv-prov').readOnly;
    document.getElementById('sv-ok').click(); await new Promise(r => setTimeout(r, 300)); o.e1 = document.getElementById('sv-err').textContent;
    const k = S.clientes[0]; document.getElementById('sv-sub').value = 'retiro'; document.getElementById('sv-sub').dispatchEvent(new Event('change')); const i = document.getElementById('sv-cli'); i.value = `${k.codigo} · ${k.nombre}`; i.dispatchEvent(new Event('input'));
    await new Promise(r => setTimeout(r, 1500)); document.getElementById('sv-ok').click(); await new Promise(r => setTimeout(r, 300)); o.e2 = document.getElementById('sv-err').textContent; closeModal(); return o; });
  if (ap) { assert(ap.sel, 'la recogida no ofrece la lista de órdenes de compra'); assert(/orden de compra/i.test(ap.e1), 'la recogida no exige elegir la orden de compra: ' + ap.e1); assert(/nota de crédito/i.test(ap.e2), 'el retiro no exige la nota de crédito: ' + ap.e2); }
  // 8-dic: sugerencia de camión para una parada nueva (el viaje que menos se desvía) y liberar paquetes al marcar su ruta
  const sg = await admin.evaluate(() => { const rs = S.rutas.filter(r => S.paradas.some(x => x.ruta_id === r.id && x.lat != null)); if (rs.length < 1) return null; const st = S.paradas.find(x => x.ruta_id === rs[0].id && x.lat != null); const { best, todos } = sugerirViaje({ lat: +st.lat, lng: +st.lng }, rs); return { ok: best.km < 0.5 && todos.length === rs.length, km: best.km }; });
  if (sg) assert(sg.ok, 'sugerirViaje no elige el viaje que ya pasa por ese punto: ' + sg.km);
  const lb = await admin.evaluate(async () => { const p = S.pedidos.find(p => !p.ruta_id && ['elegible', 'diferido'].includes(p.estado) && zonaPed(p)); if (!p) return null; const a = { estado: p.estado, causa: p.causa, fp: p.fecha_programada }; p.estado = 'diferido'; p.causa = 'Ruta X sale viernes: se planifica ese día'; p.fecha_programada = null; await liberarDeRutasDia(planFecha(), new Set([zonaPed(p)])); const ok = p.estado === 'elegible'; await DB.update('pedidos', { id: p.id }, { estado: a.estado, causa: a.causa }); p.estado = a.estado; p.causa = a.causa; p.fecha_programada = a.fp; return ok; });
  if (lb !== null) assert(lb, 'marcar la ruta del día no pasó sus paquetes a elegibles');
  // 8-dic: fechas dd/mm/aaaa
  assert(await admin.evaluate(() => fmtFecha('2026-12-08') === '08/12/2026' && /08\/12\/2026/.test(fechaLarga('2026-12-08'))), 'fmtFecha/fechaLarga no dan dd/mm/aaaa');
  // 8-dic: diferir varios paquetes marcados con una misma fecha
  const dv = await admin.evaluate(() => { const r = S.rutas.find(r => r.estado === 'simulada' && S.pedidos.filter(p => p.ruta_id === r.id).length >= 3); if (!r) return null; return { r: r.id, f: r.fecha, ids: S.pedidos.filter(p => p.ruta_id === r.id).slice(0, 2).map(p => p.id) }; });
  if (dv) { const f2 = sql(`select ('${dv.f}'::date + 7)::text`);
    await admin.evaluate(ids => diferirVarios(ids), dv.ids); await admin.waitForSelector('#dv-ok');
    await admin.fill('#dv-fecha', f2); await admin.click('#dv-ok');
    await hasta(() => sql(`select count(*) from pedidos where id in ('${dv.ids.join("','")}') and estado='diferido' and ruta_id is null and fecha_programada='${f2}'`) === '2', 20000, 'diferir varios no aplicó la misma fecha a los marcados'); }
  // 8-dic: rutas del día elegibles a mano (agregar una que no es su día)
  const rz = await admin.evaluate(() => { const F = planFecha(); const z = S.zonas.find(z => z.activa !== false && z.tipo !== 'retiro' && !saleDiaPorRegla(z, F)); if (!z) return null; const sel = new Set(S.zonas.filter(x => saleDiaPorRegla(x, F)).map(x => x.codigo)); sel.add(z.codigo); return { F, z: z.codigo, sel: [...sel] }; });
  if (rz) { await admin.evaluate(rz => rutasDiaGuardar(rz.F, new Set(rz.sel)), rz);
    assert(sql(`select array_to_string(zonas, ',') from rutas_dia where fecha='${rz.F}'`).split(',').includes(rz.z), 'la selección de rutas del día no se guardó en la base');
    assert(await admin.evaluate(rz => { S.rutasDia = {}; return cargarRutasDia().then(() => saleDia(zona(rz.z), rz.F)); }, rz), 'otro usuario no vería la ruta agregada');
    await admin.evaluate(rz => rutasDiaGuardar(rz.F, null), rz);
    await hasta(() => sql(`select count(*) from rutas_dia where fecha='${rz.F}'`) === '0', 10000, 'volver a las rutas de su día no borró la selección'); }
  // Resolver excepción: solo camiones y viajes nuevos de su ruta
  const ex = sql(`select id from pedidos where estado='en_excepcion' and zona_codigo is not null limit 1`);
  if (ex) { await admin.evaluate(async id => { await loadAll(); resolverExcepcion(id); }, ex);
    await admin.waitForSelector('#ex-zona', { timeout: 10000 });
    const r = await admin.evaluate(id => { const zp = zonaPed(S.pedidos.find(p => p.id === id)); return { zonas: [...document.querySelectorAll('#ex-zona option')].map(o => o.value).filter(v => v !== zp), rutas: [...document.querySelectorAll('#ex-ruta option')].map(o => S.rutas.find(x => x.id === o.value)).filter(x => !x || x.zona_codigo !== zp).length }; }, ex);
    assert(!r.zonas.length && !r.rutas, 'resolver excepción ofrece otra ruta: ' + JSON.stringify(r));
    await admin.evaluate(() => closeModal()); }
}, admin);
await prueba('Planificador no puede saltarse la UI: la base rechaza editar reglas, usuarios y auditoría', async () => {
  const tok = await tokenDe(plan);
  const r1 = await (await rest('reglas?clave=eq.monto_minimo', tok, { method: 'PATCH', body: JSON.stringify({ descripcion: 'hack' }) })).json(); assert(Array.isArray(r1) && r1.length === 0, 'editó una regla');
  const r2 = await (await rest('perfiles?email=eq.plan@dgp.test', tok, { method: 'PATCH', body: JSON.stringify({ rol: 'admin' }) })).json(); assert(Array.isArray(r2) && r2.length === 0, 'se auto-promovió');
  const r3 = await rest('auditoria?id=gt.0', tok, { method: 'DELETE' }); const j3 = await r3.json().catch(() => []); assert(!j3.length, 'borró auditoría');
  const r4 = await fn('usuarios', tok, { accion: 'listar' }); assert(r4.status === 403, `usuarios devolvió ${r4.status}`);
}, plan);

await prueba('Integraciones: diagnóstico de WhatsApp y Zoho con credenciales (simuladas)', async () => {
  await admin.click('.nav button[data-v=integraciones]');
  await admin.waitForFunction(() => /6000-0000/.test(document.getElementById('integ-body')?.textContent || ''), null, { timeout: 30000 });
  await admin.waitForFunction(() => /Distribuidora General de Panamá \(pruebas\)/.test(document.getElementById('integ-body')?.textContent || ''), null, { timeout: 30000 });
  await admin.screenshot({ path: path.join(OUT, 'integraciones.png'), fullPage: true });
  await admin.check('#wa-activo'); await hasta(() => sql(`select activo from integraciones where sistema='whatsapp'`) === 't');
  await admin.waitForSelector('#zo-activo'); await admin.check('#zo-activo'); await hasta(() => sql(`select activo from integraciones where sistema='zoho_inventory'`) === 't', 15000, 'el interruptor no activa zoho_inventory');
}, admin);
await prueba('Zoho: sincroniza clientes, artículos y órdenes de venta', async () => {
  await admin.click('[data-sync=sync_clientes]'); await hasta(() => sql(`select count(*) from clientes where zoho_contact_id in ('9001','9002')`) === '2', 30000, 'clientes no sincronizados');
  assert(sql(`select ejecutivo from clientes where zoho_contact_id='9002'`) === '', 'ejecutivo inesperado en cliente de prueba');
  await admin.waitForSelector('[data-sync=sync_articulos]'); await admin.click('[data-sync=sync_articulos]'); await hasta(() => sql(`select count(*) from articulos where zoho_item_id='7001'`) === '1', 30000, 'artículos no sincronizados');
  assert(sql(`select peso_kg||'|'||volumen_m3 from articulos where zoho_item_id='7001'`) === '11.300|0.0180', 'peso/volumen mal convertidos: ' + sql(`select peso_kg||'|'||volumen_m3 from articulos where zoho_item_id='7001'`));
  await admin.waitForSelector('[data-sync=sync_pedidos]'); await admin.click('[data-sync=sync_pedidos]'); await hasta(() => sql(`select count(*) from pedidos where zoho_salesorder_id='5001'`) === '1', 30000, 'pedido no sincronizado');
  assert(sql(`select numero_so||'|'||cajas||'|'||numero_factura||'|'||estado from pedidos where zoho_salesorder_id='5001'`) === 'SO-Z-0001|20|FAC-Z-0001|pendiente_validar', 'pedido mal mapeado');
  assert(sql(`select count(*) from pedido_lineas l join pedidos p on p.id=l.pedido_id where p.zoho_salesorder_id='5001'`) === '1', 'líneas del pedido');
  // 16-nov-2026: ruta preestablecida y dirección de envío de la orden (geocodificada al importar)
  assert(sql(`select zona_codigo||'|'||ruta_zoho||'|'||direccion_entrega||'|'||(entrega_lat is not null)||'|'||entrega_geo_estado from pedidos where zoho_salesorder_id='5001'`) === 'R8|Ruta 8 Viernes Penonomé Antón Rio Hato|Vía Interamericana, Penonomé, Coclé|true|automatica', 'ruta o dirección de la orden: ' + sql(`select zona_codigo||'|'||coalesce(ruta_zoho,'')||'|'||coalesce(direccion_entrega,'')||'|'||coalesce(entrega_geo_estado,'') from pedidos where zoho_salesorder_id='5001'`));
  assert(sql(`select count(*)||'|'||min(clave)||'|'||min(atencion) from cliente_direcciones d join clientes c on c.id=d.cliente_id where c.zoho_contact_id='9001'`) === '1|z:A77|Supermercado Zoho Uno Sucursal Penonomé', 'dirección del cliente no guardada');
  await hasta(() => !['', 'en_curso'].includes(sql(`select coalesce(estado,'') from sync_log where entidad='pedidos' order by id desc limit 1`)), 30000, 'la sincronización de pedidos no terminó');   // 11-dic: «en_curso» aún no terminó (fallo intermitente)
  assert(sql(`select estado from sync_log where entidad='pedidos' order by id desc limit 1`) === 'parcial', 'el pedido con cliente desconocido debe dejar el lote como parcial: ' + sql(`select estado||' '||coalesce(detalle::text,'') from sync_log where entidad='pedidos' order by id desc limit 1`).slice(0, 900));
  // repetir la sincronización no duplica
  await admin.click('[data-sync=sync_pedidos]'); await espera(3000); assert(sql(`select count(*) from pedidos where zoho_salesorder_id='5001'`) === '1', 'duplicó el pedido');
  assert(sql(`select count(*) from cliente_direcciones`) === '1', 'duplicó la dirección de entrega');
  { const tok = await tokenDe(admin); const r = await (await fn('zoho', tok, { accion: 'completar_direcciones', lote: 40 })).json();
    assert(sql(`select direccion||'|'||geo_estado||'|'||telefono from clientes where zoho_contact_id='9003'`) === 'Calle 12, Río Abajo, Panamá|pendiente|6000-1234', 'dirección del detalle no guardada: ' + JSON.stringify(r));
    assert(r.quedan === 0, 'deben quedar 0 clientes sin dirección: ' + JSON.stringify(r));
    // 16-nov-2026: volver a sincronizar clientes no borra la dirección traída de la ficha (el listado no la incluye)
    const r2 = await (await fn('zoho', tok, { accion: 'sync_clientes', pagina: 1 })).json(); assert(r2.ok, 'sync clientes: ' + JSON.stringify(r2));
    assert(sql(`select coalesce(direccion,'(vacía)') from clientes where zoho_contact_id='9003'`) === 'Calle 12, Río Abajo, Panamá', 'la sincronización de clientes borró la dirección'); }
  { const tok = await tokenDe(admin); const g = await (await fn('geo', tok, { accion: 'geocodificar', lote: 40 })).json();
    assert(g.ok && !g.errores, 'geocodificación con error: ' + JSON.stringify(g));
    const est = sql(`select string_agg(zoho_contact_id||':'||geo_estado||':'||coalesce(geo_fuente,'')||':'||(lat is not null), ',' order by zoho_contact_id) from clientes where zoho_contact_id in ('9001','9002','9003')`);
    // 15-dic-2026: «Calle 12, Río Abajo» solo ubica la calle (sin número): queda «dudosa» (a excepción y a Direcciones por revisar)
    assert(est === '9001:automatica:google_places:true,9002:no_encontrada:google:false,9003:dudosa:google_geocoding:true', 'resultado de Google mal clasificado: ' + est);
    const g2 = await (await fn('geo', tok, { accion: 'geocodificar', lote: 40 })).json(); assert(g2.leidos === 0, 'repetir no debe volver a consultar: ' + JSON.stringify(g2)); }
  assert(sql(`select count(*) from pedidos where zoho_salesorder_id='4000'`) === '0', 'trajo una orden de hace más de 30 días');
  assert(sql(`select count(*) from pedidos where zoho_salesorder_id='5003'`) === '0', 'trajo una orden ya entregada en Zoho');
  assert(sql(`select count(*) from pedidos where zoho_salesorder_id='5004'`) === '1', 'no trajo una orden enviada (SHP) pero sin entregar');
  assert(sql(`select count(*) from pedidos where zoho_salesorder_id in ('5006','5007')`) === '0', 'trajo una orden enviada y pagada o devuelta');
  { // 7-dic: un pedido abierto cuya orden se ENTREGÓ en Zoho se cierra en la siguiente sincronización
    const antes = sql(`select estado from pedidos where zoho_salesorder_id='5001'`); mock.zoho.enviadas.add('5001');
    const r = await (await fn('zoho', await tokenDe(admin), { accion: 'sync_pedidos' })).json();
    assert(sql(`select estado from pedidos where zoho_salesorder_id='5001'`) === 'entregado_zoho', 'no cerró el pedido entregado en Zoho: ' + JSON.stringify(r.detalle || r));
    mock.zoho.enviadas.delete('5001'); sql(`update pedidos set estado='${antes}', causa=null where zoho_salesorder_id='5001'`); }
  assert(mock.zoho.filtros.length && mock.zoho.filtros.includes('Status.Confirmed') && mock.zoho.filtros.every(f => ['Status.Confirmed', 'Status.Shipped', 'Status.PartiallyShipped'].includes(f)), 'Inventory debe pedir Status.Confirmed: ' + mock.zoho.filtros.join(','));
}, admin);
// 3-dic-2026: órdenes de compra por la ruta del proveedor, coordenadas exactas de vuelta a Zoho y coordenada sospechosa
await prueba('Zoho: órdenes de compra por ruta del proveedor, coordenadas a Zoho verificadas y avisos de coordenada sospechosa', async () => {
  const tok = await tokenDe(admin);
  const r1 = await fn('zoho', tok, { accion: 'sync_compras' }); const j1 = await r1.json(); assert(r1.ok && !j1.error, 'sync_compras: ' + JSON.stringify(j1));
  assert(sql(`select zona_codigo from proveedores where zoho_contact_id='V1'`) === 'R1', 'el proveedor con «Rutas» no quedó en R1');
  assert(sql(`select coalesce(zona_codigo,'-') from proveedores where zoho_contact_id='V2'`) === '-', 'proveedor sin ruta con zona');
  assert(sql(`select string_agg(numero||':'||estado||':'||zona_codigo, ',') from compras`) === 'OC-QA-1:pendiente:R1', 'compras: ' + sql(`select string_agg(numero||':'||estado, ',') from compras`) + ' (solo la abierta del proveedor con ruta)');
  const lin = JSON.parse(sql(`select lineas::text from compras where numero='OC-QA-1'`)); assert(lin.length === 1 && lin[0].sku === 'FIA-32' && lin[0].cantidad === 20, 'líneas pendientes: ' + JSON.stringify(lin));
  assert(sql(`select (lat is not null)::text||'|'||coalesce(direccion,'') from proveedores where zoho_contact_id='V1'`) === 'true|Calle 12, Río Abajo, Panamá', 'ubicación del proveedor desde su ficha de Zoho');
  const r1b = await fn('zoho', tok, { accion: 'sync_compras' }); assert(r1b.ok, 'segunda sincronización'); assert(sql(`select count(*) from compras`) === '1', 'la segunda sincronización duplicó la orden');
  // 5-dic-2026: en Planificación solo se listan las órdenes de las rutas que salen el día elegido
  const vis = await admin.evaluate(async () => { await loadAll(); const z = zona('R1') || {}; const ant = S.planFecha; const out = {};
    for (let i = 0; i < 7; i++) { const f = sumarDias(hoy(), i); const sale = !z.dias || !z.dias.length || R('rutas_por_dia').activo === false || z.dias.includes(diaIso(f));
      S.planFecha = f; renderComprasPlan(); const ve = ($('plan-compras').textContent || '').includes('OC-QA-1'); out[sale ? 'sale' : 'nosale'] = out[sale ? 'sale' : 'nosale'] || []; out[sale ? 'sale' : 'nosale'].push(ve); }
    S.planFecha = ant; render(); return out; });
  assert((vis.sale || []).every(Boolean), 'la orden de R1 no aparece el día que sale R1');
  assert((vis.nosale || []).every(x => !x), 'la orden de R1 aparece en Planificación un día que R1 no sale');
  // La parada manda: crearla en un viaje → planificada; el conductor la cierra → recogida
  const rid = sql(`select id from rutas where estado <> 'simulada' and conductor <> '${conductorNombre}' order by codigo limit 1`); assert(rid, 'sin ruta para la recogida');
  const sp = sql(`insert into paradas (ruta_id, secuencia, tipo, subtipo, compra_id, referencia, lugar, lat, lng, estado) select '${rid}', 99, 'servicio', 'recogida', id, numero, proveedor, 9.02, -79.49, 'pendiente' from compras where numero='OC-QA-1' returning id`);
  assert(sql(`select estado||'|'||(ruta_id='${rid}')::text from compras where numero='OC-QA-1'`) === 'planificada|true', 'la compra no pasó a planificada con la parada');
  sql(`update paradas set estado='atendida', resultado='Recogida completa' where id='${sp}'`);
  assert(sql(`select estado from compras where numero='OC-QA-1'`) === 'recogida', 'la compra no quedó recogida al cerrar la parada');
  sql(`delete from paradas where id='${sp}'`);
  // Coordenadas: solo las exactas, en la dirección correcta de Zoho, y comprobadas releyendo el contacto
  const c1 = sql(`select id from clientes where zoho_contact_id='9001'`), c2 = sql(`select id from clientes where zoho_contact_id='9002'`);
  sql(`insert into cliente_direcciones (cliente_id, clave, zoho_address_id, direccion, lat, lng, geo_estado, geo_fuente, geo_detalle) values
    ('${c1}', 'QA-SA1', 'SA1', 'Vía España (envío)', 8.9871747, -79.5202735, 'validada', 'gps_entrega', 'GPS de QA al entregar SO-QA'),
    ('${c1}', 'QA-AD2', 'AD2', 'Bodega Juan Díaz', 9.0333333, -79.4666667, 'automatica', 'google', null),
    ('${c1}', 'QA-BA1', 'BA1', 'Vía España (facturación)', 8.99, -79.52, 'aproximada', 'apps_script', null),
    ('${c2}', 'QA-SB1', 'SB1', 'Calle 50', 8.985, -79.515, 'validada', 'manual', null)`);
  const r2 = await fn('zoho', tok, { accion: 'sync_coordenadas' }); const j2 = await r2.json(); assert(r2.ok, 'sync_coordenadas: ' + JSON.stringify(j2));
  const puts = mock.zoho.puts.map(x => x.p);
  assert(puts.includes('/inventory/v1/contacts/9001') && mock.zoho.puts.find(x => x.p === '/inventory/v1/contacts/9001').body.shipping_address.latitude === '8.9871747', 'no escribió la coordenada en la dirección de envío: ' + JSON.stringify(mock.zoho.puts));
  assert(mock.zoho.puts.find(x => x.p === '/inventory/v1/contacts/9001').body.shipping_address.address === 'Vía España', 'borró el resto de la dirección de envío');
  assert(puts.includes('/inventory/v1/contacts/9001/address/AD2'), 'no escribió la dirección adicional');
  assert(!mock.zoho.puts.some(x => x.body && x.body.billing_address), 'envió una coordenada aproximada a Zoho');
  assert(sql(`select string_agg(clave||':'||coalesce(zoho_geo_lat::text,'-'), ',' order by clave) from cliente_direcciones where clave like 'QA-%'`) === 'QA-AD2:9.0333333,QA-BA1:-,QA-SA1:8.9871747,QA-SB1:-', 'marcas de enviado: ' + sql(`select string_agg(clave||':'||coalesce(zoho_geo_lat::text,'-'), ',' order by clave) from cliente_direcciones where clave like 'QA-%'`));
  assert(/no guardó/.test(sql(`select zoho_geo_error from cliente_direcciones where clave='QA-SB1'`)), 'no detectó que Zoho no guardó la coordenada');
  // Coordenada sospechosa: entrega a 2 km de la ubicación validada → alerta alta con quién fijó la guardada
  const dSA1 = sql(`select id from cliente_direcciones where clave='QA-SA1'`), dBA1 = sql(`select id from cliente_direcciones where clave='QA-BA1'`);
  const pg1 = sql(`insert into pedidos (numero_so, numero_factura, cliente_id, valor, estado, direccion_id, ruta_id) values ('QA-GPS-1', 'F-QA-GPS-1', '${c1}', 10, 'planificado', '${dSA1}', '${rid}') returning id`);
  const pa1 = sql(`insert into paradas (ruta_id, secuencia, pedido_id, cliente_id, tipo, lat, lng, estado, checkin_lat, checkin_lng) values ('${rid}', 98, '${pg1}', '${c1}', 'entrega', 8.9871747, -79.5202735, 'en_sitio', 9.0051747, -79.5202735) returning id`);
  sql(`update paradas set estado='atendida' where id='${pa1}'`);
  assert(/GPS de QA al entregar SO-QA/.test(sql(`select detalle from alertas where tipo='coordenada' and severidad='alta' and titulo like 'QA-GPS-1:%'`)), 'no avisó de la entrega lejos de la ubicación validada');
  assert(sql(`select lat::text from cliente_direcciones where id='${dSA1}'`) === '8.9871747', 'movió una ubicación ya validada');
  // 15-dic-2026: primera ubicación por GPS a ~5 km de la aproximada (más de 2 km): NO se fija; queda como propuesta y aviso
  const est0 = sql(`select geo_estado||'|'||lat::text from cliente_direcciones where id='${dBA1}'`);
  const pg2 = sql(`insert into pedidos (numero_so, numero_factura, cliente_id, valor, estado, direccion_id, ruta_id) values ('QA-GPS-2', 'F-QA-GPS-2', '${c1}', 10, 'planificado', '${dBA1}', '${rid}') returning id`);
  const pa2 = sql(`insert into paradas (ruta_id, secuencia, pedido_id, cliente_id, tipo, lat, lng, estado, checkin_lat, checkin_lng) values ('${rid}', 97, '${pg2}', '${c1}', 'entrega', 8.99, -79.52, 'en_sitio', 9.035, -79.52) returning id`);
  sql(`update paradas set estado='atendida' where id='${pa2}'`);
  assert(sql(`select geo_estado||'|'||lat::text from cliente_direcciones where id='${dBA1}'`) === est0, 'fijó un GPS a 5 km de la aproximada');
  assert(sql(`select gps_lat::text from cliente_direcciones where id='${dBA1}'`) === '9.035', 'el GPS no quedó como propuesta');
  assert(sql(`select count(*) from alertas where tipo='direccion' and titulo like 'QA-GPS-2:%'`) === '1', 'sin aviso para confirmar la ubicación');
  // a ~1 km de la aproximada (≤ 2 km): sí se fija y se limpia la propuesta
  const lat1 = (+String(est0).split('|')[1] + 0.009).toFixed(4);
  const pg3 = sql(`insert into pedidos (numero_so, numero_factura, cliente_id, valor, estado, direccion_id, ruta_id) values ('QA-GPS-3', 'F-QA-GPS-3', '${c1}', 10, 'planificado', '${dBA1}', '${rid}') returning id`);
  const lng0 = sql(`select lng::text from cliente_direcciones where id='${dBA1}'`);
  const pa3 = sql(`insert into paradas (ruta_id, secuencia, pedido_id, cliente_id, tipo, lat, lng, estado, checkin_lat, checkin_lng) values ('${rid}', 96, '${pg3}', '${c1}', 'entrega', 8.99, -79.52, 'en_sitio', ${lat1}, ${lng0}) returning id`);
  sql(`update paradas set estado='atendida' where id='${pa3}'`);
  assert(sql(`select geo_estado||'|'||lat::text||'|'||(gps_lat is null) from cliente_direcciones where id='${dBA1}'`) === `validada|${+lat1}|true`, 'la primera ubicación por GPS a 1 km no se guardó');
  sql(`delete from paradas where id in ('${pa1}','${pa2}','${pa3}')`); sql(`delete from pedidos where id in ('${pg1}','${pg2}','${pg3}')`);
}, admin);
await prueba('Zoho Inventory: el paso 7 crea paquete (cantidad verificada) y envío reales', async () => {
  const pid = sql(`select id from pedidos where zoho_salesorder_id='5001'`);
  const qid = sql(`insert into paquetes (pedido_id, numero, estado, lineas, verificador) values ('${pid}', 'PQ-Z-1', 'firmado', '[{"sku":"ZSKU-1","factura":20,"paquete":20,"mercancia":18}]', 'Ana Verificadora') returning id`).split('\n')[0];
  const tok = await tokenDe(admin); const r = await fn('zoho', tok, { accion: 'registrar_envio', paquete_id: qid }); const j = await r.json(); assert(r.ok, JSON.stringify(j));
  assert(sql(`select books_shipment_id||'|'||zoho_package_id from paquetes where id='${qid}'`) === 'SHP1|PKG1', 'ids de Zoho no guardados');
  assert(mock.zoho.paquetes[0].body.line_items[0].quantity === 18, 'el paquete debe llevar la cantidad verificada (18), no la pedida');
  assert(!mock.zoho.comentarios.length, 'con Inventory no debe usar el modo comentario de Books');
  const r2 = await fn('zoho', tok, { accion: 'registrar_envio', paquete_id: qid }); assert((await r2.json()).ya, 'registró dos veces el mismo envío');
});

await prueba('Zoho: conectar pegando el código del Self Client (rechaza caducado y de otro client, acepta self_client.json)', async () => {
  const tok = await tokenDe(admin);
  const r0 = await fn('zoho', tok, { accion: 'conectar', codigo: '1000.caducado000000000000000.x' }); const j0 = await r0.json();
  assert(!r0.ok && /caducó o ya se usó/.test(j0.error || ''), 'código caducado: ' + JSON.stringify(j0));
  const r1 = await fn('zoho', tok, { accion: 'conectar', codigo: JSON.stringify({ client_id: 'otro', code: '1000.codigo_bueno_de_prueba.abc' }) });
  assert(/otro Self Client/.test((await r1.json()).error || ''), 'debe rechazar un self_client.json de otro client');
  assert(!mock.zoho.canjes.includes('1000.codigo_bueno_de_prueba.abc'), 'no debe gastar el código si el JSON es de otro client');
  await admin.click('.nav button[data-v=integraciones]');
  await admin.waitForSelector('#zo-conectar', { state: 'attached', timeout: 30000 });
  await admin.locator('#zo-con summary').click(); await admin.waitForSelector('#zo-oauth', { state: 'visible' });
  await admin.fill('#zo-oauth', JSON.stringify({ client_id: 'cid', client_secret: 'csec', code: '1000.codigo_bueno_de_prueba.abc', grant_type: 'authorization_code', scope: ['ZohoBooks.fullaccess.all', 'ZohoInventory.fullaccess.all'] }));
  await admin.click('#zo-conectar');
  const q = `select refresh_token||'|'||org_id||'|'||dc||'|'||(conectado_por is not null) from dgp_private.zoho_token`;
  await hasta(() => sql(q) === 'RT_NUEVO|ORG1|com|true', 20000, 'conexión no guardada: ' + sql(q));
  await admin.waitForFunction(() => /Conexión\s*por /.test(document.getElementById('integ-body')?.textContent || ''), null, { timeout: 20000 });
  await admin.screenshot({ path: path.join(OUT, 'zoho-conectado.png'), fullPage: true });
  assert(sql(`select count(*) from auditoria where accion='zoho_conectado'`) === '1', 'la conexión no quedó auditada');
  sql(`update dgp_private.zoho_token set access_token = null, expira = null`);            // fuerza refresh con el token nuevo
  const r2 = await fn('zoho', tok, { accion: 'sync_articulos' }); assert(r2.ok, 'sync con la conexión nueva: ' + JSON.stringify(await r2.json()));
  const r3 = await fn('zoho', tok, { accion: 'conectar', codigo: '1000.codigo_bueno_de_prueba.abc' }); assert(/caducó o ya se usó/.test((await r3.json()).error || ''), 'reusar el código debe fallar');
  assert(sql(`select refresh_token from dgp_private.zoho_token`) === 'RT_NUEVO', 'un canje fallido no debe borrar la conexión buena');
}, admin);

await prueba('WhatsApp: conectar pegando token y clave secreta (detecta número, registra webhook y suscribe la cuenta; rechaza lo que no sirve)', async () => {
  const tok = await tokenDe(admin); const sinTocar = () => sql(`select coalesce(token,'') from dgp_private.wa_conexion`) === '';
  const e1 = await (await fn('whatsapp', tok, { accion: 'conectar', token: META_APP.token, app_secret: 'corta' })).json();
  assert(/32 caracteres/.test(e1.error || ''), 'clave con formato malo: ' + JSON.stringify(e1));
  const e2 = await (await fn('whatsapp', tok, { accion: 'conectar', token: META_APP.token, app_secret: 'f'.repeat(32) })).json();
  assert(/no corresponde a la app/.test(e2.error || ''), 'clave de otra app: ' + JSON.stringify(e2));
  const e3 = await (await fn('whatsapp', tok, { accion: 'conectar', token: META_APP.sinPermisos, app_secret: META_APP.secreto })).json();
  assert(/faltan permisos/.test(e3.error || ''), 'token sin permisos de WhatsApp: ' + JSON.stringify(e3));
  const e4 = await (await fn('whatsapp', tok, { accion: 'conectar', token: 'EAA' + 'x'.repeat(120), app_secret: META_APP.secreto })).json();
  assert(/no acepta el token/.test(e4.error || ''), 'token inválido: ' + JSON.stringify(e4));
  assert(sinTocar() && !mock.meta.suscripciones.length, 'un intento fallido guardó algo o registró el webhook');
  await admin.click('.nav button[data-v=integraciones]');
  await admin.waitForSelector('#wa-con', { state: 'attached', timeout: 30000 });
  await admin.locator('#wa-con summary').click(); await admin.waitForSelector('#wa-token', { state: 'visible' });
  await admin.fill('#wa-token', META_APP.token); await admin.fill('#wa-secret', META_APP.secreto.toUpperCase());
  await admin.click('#wa-conectar');
  const qc = `select phone_number_id||'|'||waba_id||'|'||app_id||'|'||webhook_ok||'|'||(token=$t$${META_APP.token}$t$)||'|'||app_secret from dgp_private.wa_conexion`;
  await hasta(() => sql(qc) === `PHONE_ID_PRUEBA|WABA1|APP1|true|true|${META_APP.secreto}`, 20000, 'conexión no guardada: ' + sql(qc));
  const vt = sql(`select verify_token from dgp_private.wa_conexion`), cs = sql(`select cron_secret from dgp_private.wa_conexion`);
  assert(mock.meta.suscripciones.length === 1 && mock.meta.suscripciones[0].verify_token === vt && /\/functions\/v1\/whatsapp$/.test(mock.meta.suscripciones[0].callback_url) && mock.meta.suscripciones[0].fields === 'messages', 'webhook no registrado bien: ' + JSON.stringify(mock.meta.suscripciones));
  assert(mock.meta.wabaSuscritas.includes('WABA1'), 'la cuenta no quedó suscrita a la app');
  await admin.waitForFunction(() => /Conexión\s*por /.test(document.querySelector('.integ-grid .card')?.textContent || '') && /registrado/.test(document.querySelector('.integ-grid .card')?.textContent || ''), null, { timeout: 20000 });
  await admin.screenshot({ path: path.join(OUT, 'whatsapp-conectado.png'), fullPage: true });
  assert(sql(`select count(*) from auditoria where accion='whatsapp_conectado'`) === '1', 'la conexión no quedó auditada');
  assert(sql(`select estado from integraciones where sistema='whatsapp'`) === 'conectado', 'integración no marcada como conectada');
  assert(!(await admin.evaluate(() => document.body.innerHTML)).includes(META_APP.token), 'el token quedó en la pantalla');
  // La conexión guardada es la que se usa: mensaje con el token nuevo y appsecret_proof; webhook y cron con los secretos generados
  const proofs = mock.meta.proofs;
  const pr = await (await fn('whatsapp', tok, { accion: 'prueba', telefono: '6000-1111', texto: 'hola' })).json(); assert(pr.ok, 'prueba con la conexión nueva: ' + JSON.stringify(pr));
  assert(mock.meta.enviados.at(-1).token === META_APP.token && mock.meta.proofs > proofs, 'no usó el token guardado con appsecret_proof');
  const v = await fetch(`${API}/functions/v1/whatsapp?hub.mode=subscribe&hub.verify_token=${vt}&hub.challenge=42`); assert((await v.text()) === '42', 'verificación con el token generado');
  const c = await fetch(`${API}/functions/v1/whatsapp`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-dgp-cron': cs }, body: JSON.stringify({ accion: 'procesar' }) }); assert(c.ok, 'cron con el secreto generado: ' + c.status);
  const est = await (await fn('whatsapp', tok, { accion: 'estado' })).json();
  assert(est.origen === 'plataforma' && est.webhook_ok === true && est.verify_token === vt && !JSON.stringify(est).includes(META_APP.token) && !JSON.stringify(est).includes(META_APP.secreto), 'estado: ' + JSON.stringify(est));
  const ajeno = await (await fn('whatsapp', tok, { accion: 'elegir_numero', phone_number_id: 'OTRO' })).json(); assert(/no está en la cuenta/.test(ajeno.error || ''), 'aceptó un número ajeno');
}, admin);

const cond = await nuevaPagina(); await cond.setViewportSize({ width: 420, height: 860 });
await prueba('Conductor: solo ve sus rutas y no puede abrir la torre', async () => {
  const ruta = sql(`select codigo from rutas where conductor='${conductorNombre}' limit 1`);
  assert(ruta, 'no hay ruta para el conductor de prueba');
  sql(`update rutas set estado='liberada' where conductor='${conductorNombre}'`);
  await login(cond, WEB + '/conductor.html', 'luis@dgp.test', claveCond); await cambiarClave(cond, 'Conducir2026x');
  await cond.waitForSelector('[data-open]', { timeout: 30000 });
  await cond.screenshot({ path: path.join(OUT, 'conductor.png') });
  const otros = sql(`select string_agg(codigo, ',') from rutas where conductor <> '${conductorNombre}'`).split(',').filter(Boolean);
  const txt = await cond.textContent('#main'); assert(txt.includes(ruta), 'no ve su ruta'); for (const o of otros) assert(!txt.includes(o + ' '), `ve la ruta ajena ${o}`);
  const tok = await tokenDe(cond); const all = await (await rest('rutas?select=codigo', tok)).json(); assert(all.length === +sql(`select count(*) from rutas where conductor='${conductorNombre}'`), 'la API devuelve rutas ajenas');
  const p2 = await nuevaPagina(); await p2.context().addInitScript(t => localStorage.setItem('dgp-auth', t), await cond.evaluate(() => localStorage.getItem('dgp-auth')));
  await p2.goto(WEB + '/index.html'); await p2.waitForFunction(() => /Sin acceso/.test(document.getElementById('auth-overlay')?.textContent || '')); await p2.context().close();
}, cond);
await prueba('Salida de ruta: avisos de WhatsApp a clientes con plantilla y envío real (Meta simulada)', async () => {
  const antes = mock.meta.enviados.length;
  await cond.click('[data-open]'); await cond.waitForSelector('#f-odo');
  await cond.click('#b-salida'); await cond.waitForFunction(() => /odómetro/.test(document.getElementById('toast')?.textContent || ''));
  await cond.fill('#f-odo', '48500'); await cond.click('#b-salida');
  await hasta(() => +sql(`select count(*) from notificaciones where canal='whatsapp_cliente' and estado in ('enviado','fallido','sin_telefono')`) > 0, 30000, 'no se despacharon avisos');
  await hasta(() => mock.meta.enviados.length > antes, 15000, 'Meta no recibió mensajes');
  const m = mock.meta.enviados[mock.meta.enviados.length - 1].body; assert(m.type === 'template' && m.template.name === 'dgp_salida_ruta' && m.template.components[0].parameters.length === 3, 'payload de plantilla incorrecto: ' + JSON.stringify(m));
  assert(/^507\d{8}$/.test(m.to), 'teléfono sin formato E.164: ' + m.to);
  // El despachador procesa por tandas: se espera a que no quede ninguno pendiente (antes se comprobaba al primer envío)
  await hasta(() => sql(`select count(*) from notificaciones where canal='whatsapp_cliente' and estado='pendiente'`) === '0', 30000, 'quedaron avisos pendientes');
}, cond);
await prueba('«Va en camino» al primer cliente al salir de bodega (aviso de salida apagado) y teléfonos con prefijo repetido', async () => {
  // 6-dic-2026: con «salida» apagado (como lo pidió DGP), al registrar la salida se avisa al PRIMER cliente con la hora estimada
  const antes = +sql(`select count(*) from notificaciones where motivo like 'en camino%'`);
  await cond.evaluate(async () => { S.reglas.avisos_cliente = { salida: false, en_camino: true, demora: true }; localStorage.removeItem('dgp_avisados'); await avisarSiguiente({ secuencia: -Infinity, cliente_id: null }); });
  await hasta(() => +sql(`select count(*) from notificaciones where motivo like 'en camino%'`) > antes, 20000, 'no se creó el aviso «va en camino» del primer cliente');
  assert(sql(`select plantilla from notificaciones where motivo like 'en camino%' order by created_at desc limit 1`) === 'en_camino', 'el aviso no usa la plantilla en_camino');
  const primera = await cond.evaluate(() => { const e = S.paradas.filter(x => x.tipo === 'entrega' && x.estado === 'pendiente').sort((a, b) => a.secuencia - b.secuencia)[0]; return e && e.cliente_id; });
  assert(sql(`select cliente_id from notificaciones where motivo like 'en camino%' order by created_at desc limit 1`) === primera, 'el aviso no fue al cliente de la primera entrega');
  // Normalización de teléfonos que trae Zoho
  for (const [t, e] of [['+507-+50764701214', '50764701214'], ['+507-50767845323', '50767845323'], ['+507-2259840', '5072259840'], ['6123-4567', '50761234567'], ['322-2022 ext 26906', '5073222022'], ['+507689461211', ''], ['0', ''], ['', '']])
    assert(sql(`select coalesce(dgp_private.tel_e164('${t}', '507'), '')`) === e, `tel_e164('${t}') ≠ ${e}`);
}, cond);
await prueba('Ruta 9 = encomiendas: el método de entrega de la orden manda el destino (10-dic-2026)', async () => {
  const cid = sql(`select id from clientes order by codigo limit 1`);
  const pid = sql(`insert into pedidos (numero_so, valor, cliente_id, zona_codigo, estado, metodo_entrega_orden) values ('QA-R9-1', 100, '${cid}', 'R9', 'pendiente_validar', 'Uno  Express / Vía España, local 3') returning id`);
  assert(sql(`select tipo from zonas where codigo='R9'`) === 'entrega', 'la Ruta 9 sigue como retiro en bodega');
  assert(sql(`select e.nombre||'|'||coalesce(e.direccion,'')||'|'||e.clave from pedidos p join encomiendas e on e.id=p.encomienda_id where p.id='${pid}'`) === 'Uno  Express|Vía España, local 3|uno express', 'no creó/enlazó la encomienda: ' + sql(`select to_jsonb(p)::text from pedidos p where id='${pid}'`));
  assert(sql(`select direccion_entrega||'|'||coalesce(entrega_lat::text,'-')||'|'||entrega_geo_estado||'|'||coalesce(direccion_id::text,'-') from pedidos where id='${pid}'`) === 'Uno  Express · Vía España, local 3|-|pendiente|-', 'destino del paquete: ' + sql(`select direccion_entrega from pedidos where id='${pid}'`));
  // La misma empresa con otra escritura (tildes/mayúsculas) se enlaza a la misma encomienda
  const pid2 = sql(`insert into pedidos (numero_so, valor, cliente_id, zona_codigo, estado, metodo_entrega_orden) values ('QA-R9-2', 80, '${cid}', 'R9', 'pendiente_validar', 'UNO EXPRÉSS/ Otra sucursal') returning id`);
  assert(sql(`select count(distinct encomienda_id) from pedidos where id in ('${pid}','${pid2}')`) === '1', 'creó dos encomiendas para la misma empresa');
  // Completar la ubicación en el catálogo la pasa a sus paquetes abiertos
  sql(`update encomiendas set lat = 8.99, lng = -79.52, geo_estado = 'manual' where clave = 'uno express'`);
  assert(sql(`select entrega_lat||','||entrega_lng||'|'||entrega_geo_estado from pedidos where id='${pid}'`) === '8.99,-79.52|manual', 'la ubicación de la encomienda no llegó al paquete');
  // Sin «Empresa / Dirección» queda sin encomienda (la validación lo manda a excepción); otra ruta no se toca
  sql(`update pedidos set metodo_entrega_orden = '09 Retiro en Bodega' where id='${pid2}'`);
  assert(sql(`select coalesce(encomienda_id::text,'-') from pedidos where id='${pid2}'`) === '-', 'un método sin «/» dejó encomienda');
  sql(`update pedidos set zona_codigo = 'R1', metodo_entrega_orden = 'Uno Express / X' where id='${pid2}'`);
  assert(sql(`select coalesce(encomienda_id::text,'-') from pedidos where id='${pid2}'`) === '-', 'otra ruta tomó encomienda');
  sql(`delete from pedidos where id in ('${pid}','${pid2}')`); sql(`delete from encomiendas where clave = 'uno express'`);
});
await prueba('Webhook de Meta: firma obligatoria y estados entregado/leído', async () => {
  const wamid = sql(`select wa_message_id from notificaciones where wa_message_id is not null limit 1`);
  const body = JSON.stringify({ entry: [{ changes: [{ value: { statuses: [{ id: wamid, status: 'read', timestamp: String(Math.floor(Date.now() / 1000)) }], messages: [{ id: 'wamid.in1', from: '50766112233', type: 'text', text: { body: 'Gracias, aquí estamos' } }], contacts: [{ wa_id: '50766112233', profile: { name: 'Cliente' } }] } }] }] });
  const sinFirma = await fetch(`${API}/functions/v1/whatsapp`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-hub-signature-256': 'sha256=00' }, body }); assert(sinFirma.status === 401, 'aceptó firma falsa');
  const sig = 'sha256=' + crypto.createHmac('sha256', WA_APP_SECRET).update(body).digest('hex');
  const ok = await fetch(`${API}/functions/v1/whatsapp`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-hub-signature-256': sig }, body }); assert(ok.status === 200, 'webhook firmado rechazado');
  assert(sql(`select estado from notificaciones where wa_message_id='${wamid}'`) === 'leido', 'no marcó leído');
  assert(sql(`select c.codigo from wa_entrantes w join clientes c on c.id=w.cliente_id where wa_message_id='wamid.in1'`) !== '', 'respuesta no asociada al cliente');
  const v = await fetch(`${API}/functions/v1/whatsapp?hub.mode=subscribe&hub.verify_token=verifica-123&hub.challenge=777`); assert((await v.text()) === '777', 'verificación del webhook');
  const vmal = await fetch(`${API}/functions/v1/whatsapp?hub.mode=subscribe&hub.verify_token=otro&hub.challenge=777`); assert(vmal.status === 403, 'verificación con token malo');
});

await prueba('Conductor en orden libre: puede ir a cualquier cliente pendiente (10-dic-2026)', async () => {
  await cond.evaluate(() => { S.sel = null; render(); });
  const n = await cond.locator('[data-elegir]').count(); assert(n >= 1, 'no aparece «Ir a este cliente» en las paradas pendientes');
  const destino = await cond.locator('[data-elegir]').last().getAttribute('data-elegir');
  await cond.locator('[data-elegir]').last().click();
  assert(await cond.evaluate(() => curStop().id) === destino, 'la parada elegida no pasó a ser la actual');
  assert(await cond.locator(`[data-ci="${destino}"]`).count() === 1, 'la parada elegida no muestra el check-in');
  await cond.evaluate(() => { S.sel = null; render(); });   // la prueba siguiente sigue la secuencia
}, cond);
await prueba('Navegar: sin ubicación confirmada busca por el texto de la dirección; al confirmarla navega al punto (15-dic-2026)', async () => {
  // una entrega pendiente del viaje; si su orden no tiene dirección de entrega propia, se le crea una (como las de Zoho)
  const info = await cond.evaluate(() => { const s = S.paradas.find(x => x.tipo === 'entrega' && x.estado === 'pendiente' && x.pedido_id); const p = s ? S.pedidos.find(x => x.id === s.pedido_id) : null; return s && p ? { sid: s.id, pid: p.id, dir: p.direccion_id, cid: p.cliente_id } : null; });
  assert(info, 'el viaje del conductor no tiene entregas pendientes');
  if (!info.dir) { info.dir = sql(`insert into cliente_direcciones (cliente_id, clave, direccion, lat, lng, geo_estado) values ('${info.cid}', 'QA-NAV-1', 'Plaza QA Navegar', 9.0, -79.5, 'dudosa') returning id`); sql(`update pedidos set direccion_id='${info.dir}' where id='${info.pid}'`); }
  await cond.evaluate(id => { S.sel = id; render(); }, info.sid);
  const lat0 = sql(`select lat from paradas where id='${info.sid}'`);
  sql(`update pedidos set entrega_geo_estado='dudosa', direccion_entrega='Plaza QA Navegar, Calle 50, 1725567-1-691286, H: 8AM A 5PM' where id='${info.pid}'`);
  await cond.evaluate(async id => { await load(); S.sel = id; render(); }, info.sid);
  const href = await cond.locator('a.big.sec[href*="maps/dir"]').first().getAttribute('href');
  assert(/destination=[^&]*Plaza%20QA%20Navegar/.test(href) && !/1725567/.test(href) && !/8AM/.test(href), 'con la ubicación dudosa Navegar no usa el texto limpio de la dirección: ' + href);
  assert(await cond.getByText('Ubicación sin confirmar').count() >= 1, 'no avisa al conductor que la ubicación no está confirmada');
  // la torre confirma la ubicación: cambia la parada del camión en ruta y sube la versión del viaje
  const v0 = sql(`select r.version from rutas r join paradas s on s.ruta_id=r.id where s.id='${info.sid}'`);
  const r = await plan.evaluate(async d => await DB.rpc('confirmar_ubicacion_direccion', { dir: d, lat: 9.0123, lng: -79.5123, nota: 'prueba QA' }), info.dir);
  assert(r && r.ok && r.paradas >= 1, 'la confirmación no llegó a la parada del camión: ' + JSON.stringify(r));
  assert(+sql(`select r.version from rutas r join paradas s on s.ruta_id=r.id where s.id='${info.sid}'`) === +v0 + 1, 'no subió la versión del viaje para avisar a la app');
  await cond.evaluate(async id => { await load(); S.sel = id; render(); }, info.sid);
  const href2 = await cond.locator('a.big.sec[href*="maps/dir"]').first().getAttribute('href');
  assert(/destination=9\.0123,-79\.5123/.test(href2), 'con la ubicación confirmada Navegar no lleva al punto: ' + href2);
  assert(sql(`select geo_estado from cliente_direcciones where id='${info.dir}'`) === 'validada', 'la dirección no quedó validada');
  sql(`update paradas set lat=${lat0 || 'lat'} where id='${info.sid}'`);
  await cond.evaluate(async () => { await load(); S.sel = null; render(); });
}, cond);
await prueba('Conductor cierra una recogida guardando lo traído (10-dic-2026, fallo 403 en 2R-01)', async () => {
  const rid = await cond.evaluate(() => S.ruta.id);
  const sp = sql(`insert into paradas (ruta_id, secuencia, tipo, subtipo, referencia, lugar, lat, lng, estado, detalle) values ('${rid}', 98, 'servicio', 'recogida', 'OC-QA-REC', 'Proveedor QA', 9.02, -79.49, 'en_sitio', '{"esperado":[{"articulo":"retirar 173","cantidad":null}]}') returning id`);
  const r = await cond.evaluate(async id => { const out = {};
    try { await DB.update('paradas', { id }, { estado: 'atendida', receptor: 'Tienda', detalle: { esperado: [{ articulo: 'retirar 173', cantidad: null }], traido: [{ articulo: 'retirar 173', esperado: null, recibido: 4 }], nota: null } }); out.ok = true; } catch (e) { out.ok = false; out.err = e.message; }
    try { await DB.update('paradas', { id }, { detalle: { esperado: [] } }); out.cambioEsperado = true; } catch (e) { out.cambioEsperado = false; }
    return out; }, sp);
  assert(r.ok, 'el conductor no pudo cerrar la recogida: ' + r.err);
  assert(r.cambioEsperado === false, 'el conductor pudo cambiar lo esperado de la recogida');
  assert(sql(`select estado||'|'||(detalle->'traido'->0->>'recibido') from paradas where id='${sp}'`) === 'atendida|4', 'la recogida no quedó atendida con lo traído');
  sql(`delete from paradas where id='${sp}'`);
}, cond);
await prueba('Conductor cambia el orden de entrega desde el teléfono (15-dic-2026)', async () => {
  await cond.evaluate(() => { S.sel = null; S.reorden = null; render(); });
  const rid = await cond.evaluate(() => S.ruta.id);
  const antes = sql(`select version from rutas where id='${rid}'`);
  const movibles = await cond.evaluate(() => ordenMovibles().length);
  assert(movibles >= 2, 'la ruta de prueba no tiene dos clientes pendientes para reordenar');
  await cond.click('[data-orden]');
  await cond.waitForSelector('#ord-l li', { timeout: 10000 });
  assert(await cond.locator('#ord-ok').isDisabled(), '«Guardar orden» activo sin cambios');
  const ultimo = await cond.evaluate(() => S.reorden[S.reorden.length - 1].paradas.map(x => x.id));
  await cond.locator('[data-prim]').last().click();   // «Ir primero» del último
  assert(JSON.stringify(await cond.evaluate(() => S.reorden[0].paradas.map(x => x.id))) === JSON.stringify(ultimo), '«Ir primero» no movió al cliente');
  await cond.locator('[data-baja="0"]').click(); await cond.locator('[data-sube="1"]').click();   // ▼ y ▲ lo devuelven arriba
  assert(JSON.stringify(await cond.evaluate(() => S.reorden[0].paradas.map(x => x.id))) === JSON.stringify(ultimo), '▲ ▼ no mueven bien');
  const etasAntes = sql(`select string_agg(coalesce(eta,'-'), ',' order by secuencia) from paradas where ruta_id='${rid}' and estado='pendiente' and tipo<>'almuerzo'`);
  await cond.click('#ord-ok');
  await hasta(() => sql(`select id from paradas where ruta_id='${rid}' and estado='pendiente' and tipo<>'almuerzo' order by secuencia limit 1`) === ultimo[0], 15000, 'el orden nuevo no quedó en la base');
  assert(+sql(`select version from rutas where id='${rid}'`) === +antes + 1, 'la versión del viaje no subió');
  assert(sql(`select orden_manual from rutas where id='${rid}'`) === 't', 'el viaje no quedó con orden manual');
  assert(sql(`select string_agg(coalesce(eta,'-'), ',' order by secuencia) from paradas where ruta_id='${rid}' and estado='pendiente' and tipo<>'almuerzo'`) === etasAntes, 'las horas no quedaron pegadas a la posición');
  assert(await cond.evaluate(id => curStop().id === id, ultimo[0]), 'la app no muestra como siguiente al cliente puesto primero');
  // fuera de la RPC el conductor sigue sin poder escribir la secuencia directamente
  const directo = await cond.evaluate(async id => { try { await DB.update('paradas', { id }, { secuencia: 777 }); return 'pasó'; } catch (e) { return 'rechazado'; } }, ultimo[0]);
  assert(directo === 'rechazado', 'el conductor pudo cambiar la secuencia sin la RPC');
  await cond.evaluate(() => { S.sel = null; render(); });
}, cond);
await prueba('Conductor deshace una llegada marcada por error (10-dic-2026)', async () => {
  await cond.evaluate(() => { S.sel = null; render(); });
  const sid = await cond.evaluate(async () => { const s = curStop(); await checkin(s); render(); return s.id; });
  await cond.waitForSelector(`[data-deshacer="${sid}"]`, { timeout: 15000 });
  await cond.click(`[data-deshacer="${sid}"]`);
  await hasta(() => sql(`select estado||'|'||coalesce(checkin_at::text,'-') from paradas where id='${sid}'`) === 'pendiente|-', 15000, 'la llegada no se deshizo en la base');
  assert(await cond.evaluate(id => S.paradas.find(x => x.id === id).estado, sid) === 'pendiente', 'la app no volvió la parada a pendiente');
}, cond);
await prueba('Conductor entrega, registra no-entrega, combustible y demora sin errores de permisos', async () => {
  await cond.evaluate(async () => { const s = curStop(); await checkin(s); render(); });
  await cond.waitForSelector('#f-rec', { timeout: 15000 }); await cond.fill('#f-rec', 'Recepción tienda');
  // 3-dic-2026: sin firma no se registra la entrega (la app avisa y la parada sigue en sitio)
  const sid1 = await cond.evaluate(() => curStop().id);
  await cond.click('[data-ent="total"]'); await cond.waitForFunction(() => /Falta la firma de quien recibe/.test(document.getElementById('toast')?.textContent || ''));
  assert(sql(`select estado from paradas where id='${sid1}'`) === 'en_sitio', 'registró la entrega sin firma');
  await firmar(cond); await cond.click('[data-ent="total"]');
  await hasta(() => sql(`select estado||'|'||coalesce(firma_de,'-')||'|'||(firma like 'data:image/%')::text from paradas where id='${sid1}'`) === 'atendida|receptor|true', 15000, 'la entrega firmada no quedó registrada con la firma de quien recibe');
  // No entregada: firma el conductor
  await cond.evaluate(async () => { const s = curStop(); if (s) { await checkin(s); render(); } });
  await cond.waitForSelector('[data-modo="n"]', { timeout: 15000 }); const sid2 = await cond.evaluate(() => curStop().id);
  await cond.click('[data-modo="n"]'); await cond.selectOption('#f-causa-n', 'cerrado');
  assert(/Firma del conductor/.test(await cond.textContent('#f-firma-lbl')), 'la etiqueta no pide la firma del conductor');
  await cond.click('[data-ent="no"]'); await cond.waitForFunction(() => /Falta la firma del conductor/.test(document.getElementById('toast')?.textContent || ''));
  assert(sql(`select estado from paradas where id='${sid2}'`) === 'en_sitio', 'registró la no entrega sin firma');
  await firmar(cond); await cond.click('[data-ent="no"]');
  await hasta(() => sql(`select estado||'|'||coalesce(firma_de,'-') from paradas where id='${sid2}'`) === 'no_entregada|conductor', 15000, 'la no entrega firmada no quedó registrada con la firma del conductor');
  // La base también lo exige: una llamada directa sin firma se rechaza
  const sid3 = sql(`select p.id from paradas p join rutas r on r.id=p.ruta_id where r.conductor='${conductorNombre}' and p.tipo='entrega' and p.estado in ('pendiente','en_sitio') limit 1`);
  if (sid3) {
    const rr = await rest('rpc/registrar_entrega', await tokenDe(cond), { method: 'POST', body: JSON.stringify({ parada: sid3, resultado: 'total', datos: { receptor: 'Sin Firma', resultado: 'Entrega total' }, lineas: [] }) });
    assert(rr.status >= 400 && /firma/i.test(await rr.text()), `la base aceptó una entrega sin firma (${rr.status})`);
    assert(sql(`select estado from paradas where id='${sid3}'`) !== 'atendida', 'la parada quedó atendida sin firma');
  }
  // En producción el conductor teclea litros, costo y estación (los diálogos ya no traen valores de ejemplo)
  await cond.evaluate(async () => { const r = { 'Litros cargados': '38', 'Costo B/.': '37.24', 'Estación de servicio': 'Terpel Costa del Este' }; const op = window.prompt; window.prompt = (m, d) => r[m] ?? d; try { await combustible(); } finally { window.prompt = op; } await demora(); });
  await espera(1500);
  const r = await cond.evaluate(() => ({ cola: Q.list().length, muertos: Q.dead().map(x => x.table + ': ' + x.error) }));
  assert(r.cola === 0 && r.muertos.length === 0, 'eventos sin sincronizar: ' + JSON.stringify(r));
  assert(+sql(`select count(*) from paradas p join rutas r on r.id=p.ruta_id where r.conductor='${conductorNombre}' and p.estado in ('atendida','no_entregada')`) >= 1, 'parada no cerrada');
  assert(+sql(`select count(*) from pedidos p join rutas r on r.id=p.ruta_id where r.conductor='${conductorNombre}' and p.estado = 'entregado'`) >= 1, 'pedido no marcado entregado');
  assert(+sql(`select count(*) from abastecimientos a join rutas r on r.id=a.ruta_id where r.conductor='${conductorNombre}'`) >= 1, 'combustible no registrado');
  assert(+sql(`select count(*) from incidencias i join rutas r on r.id=i.ruta_id where r.conductor='${conductorNombre}' and i.tipo='demora'`) >= 1, 'demora no registrada');
  assert(+sql(`select count(*) from eventos e join rutas r on r.id=e.ruta_id where r.conductor='${conductorNombre}' and e.lat is not null`) >= 1, 'eventos sin GPS real');
  assert(+sql(`select count(*) from notificaciones where motivo like 'demora%' and plantilla='demora_ruta'`) >= 1, 'aviso de demora sin plantilla');
}, cond);

await prueba('WhatsApp: número inválido queda fallido sin reintentos infinitos; cron con secreto procesa', async () => {
  const cid = sql(`select id from clientes order by codigo limit 1`);
  sql(`insert into notificaciones (canal, destinatario, motivo, cliente_id, telefono, parametros) values ('whatsapp_cliente', 'Prueba', 'salida de ruta', '${cid}', '9999-9999', '["F","07:00","08:00"]')`);
  const r = await fetch(`${API}/functions/v1/whatsapp`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-dgp-cron': 'cron-123' }, body: JSON.stringify({ accion: 'procesar' }) }); assert(r.ok, 'cron rechazado');
  assert(sql(`select estado from notificaciones where destinatario='Prueba'`) === 'fallido', 'error permanente no marcado como fallido: ' + sql(`select estado||' '||coalesce(error,'') from notificaciones where destinatario='Prueba'`));
  const malo = await fetch(`${API}/functions/v1/whatsapp`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-dgp-cron': 'otro' }, body: JSON.stringify({ accion: 'procesar' }) }); assert(malo.status === 401, 'cron con secreto incorrecto aceptado');
});

// ---------- Día operativo completo con roles separados (bodega → verificador → encargado → costos → incentivos) ----------
const crearUsuario = (email, nombre, rol) => sql(`insert into auth.users (email, encrypted_password, raw_app_meta_data) values ('${email}', crypt('Clave12345678', gen_salt('bf')), '{"rol":"${rol}","activo":true,"nombre":"${nombre}"}') returning id`);
for (const [e, n, r] of [['bodega@dgp.test', 'Beto Bodega', 'bodega'], ['verif@dgp.test', 'Vera Verificadora', 'verificador'], ['enc@dgp.test', 'Elena Encargada', 'encargado_bodega'], ['gerop@dgp.test', 'Gerardo Operaciones', 'gerente_operaciones']]) crearUsuario(e, n, r);
sql(`update integraciones set activo = false where sistema in ('zoho_books','zoho_inventory')`); // pedidos de la demo no vienen de Zoho: paso 7 simulado
const rutaDia = () => sql(`select id from rutas where estado = 'publicada' order by codigo limit 1`);
const enPagina = async (email, f, arg) => { const p = await nuevaPagina(); await login(p, WEB + '/index.html', email, 'Clave12345678'); await torreLista(p); await p.evaluate(() => { window.print = () => { }; }); const r = await f(p, arg); await p.context().close(); return r; };
let RID;
await prueba('Bodega imprime paquetes por color y los marca en el área', async () => {
  RID = rutaDia(); assert(RID, 'no hay ruta publicada');
  await enPagina('bodega@dgp.test', async (p, rid) => { await p.evaluate(async rid => { await imprimirPaquetes([rid]); await marcarArea(rid); }, rid); }, RID);
  assert(sql(`select count(*) from paquetes where ruta_id='${RID}' and estado <> 'en_area'`) === '0', 'paquetes no quedaron en área: ' + sql(`select string_agg(distinct estado, ',') from paquetes where ruta_id='${RID}'`));
  assert(sql(`select estado from rutas where id='${RID}'`) === 'en_cargue', 'ruta no pasó a en_cargue');
});
await prueba('Verificador cuenta, firma, registra (simulado) y libera la ruta', async () => {
  await enPagina('verif@dgp.test', async (p, rid) => {
    await p.evaluate(async rid => { await areaCargue(rid); await llamarVerificador(rid); }, rid);
    const qs = sql(`select id from paquetes where ruta_id='${rid}' order by numero`).split('\n').filter(Boolean);
    for (const q of qs) { await p.evaluate(q => verificarPaquete(q), q); await p.evaluate(() => { const n = document.querySelectorAll('[data-vm]').length; for (let i = 0; i < n; i++) { const el = document.querySelector(`[data-vm="${i}"]`); el.value = el.closest('tr').cells[1].textContent.trim(); el.dispatchEvent(new Event('change')); } }); await p.click('#vq-solo'); await p.waitForSelector('#modal.on', { state: 'detached' }).catch(() => { }); await p.waitForFunction(() => !document.getElementById('modal').classList.contains('on')); }
    await p.waitForFunction(rid => S.paquetes.filter(q => q.ruta_id === rid).every(q => q.estado === 'verificado'), rid, { timeout: 20000 });
    await p.evaluate(rid => firmarTodos(rid), rid);
    await p.evaluate(() => { for (const id of ['ft-1', 'ft-2']) { const cv = document.getElementById(id); const b = cv.getBoundingClientRect(); const ev = (t, i) => cv.dispatchEvent(new MouseEvent(t, { bubbles: true, cancelable: true, clientX: b.left + 10 + i * 9, clientY: b.top + 15 + (i % 4) * 7 })); ev('mousedown', 0); for (let i = 1; i < 14; i++) ev('mousemove', i); window.dispatchEvent(new MouseEvent('mouseup')); } });
    await p.click('#ft-ok'); await espera(800); if (await p.evaluate(() => document.getElementById('modal').classList.contains('on'))) { await p.screenshot({ path: path.join(OUT, 'firma.png') }); throw new Error('firma no aceptada: ' + await p.textContent('#toast')); } await p.waitForFunction(() => !document.getElementById('modal').classList.contains('on'));
    // 8-dic: «Liberar sin confirmar Zoho» pide motivo y autorización (aquí se cancela; el flujo normal sigue)
    await p.evaluate(rid => liberarSinZoho(rid), rid); await p.waitForSelector('#sz-go'); await p.click('#sz-go');
    await p.waitForFunction(() => /motivo/i.test(document.getElementById('sz-err')?.textContent || '')); await p.evaluate(() => closeModal());
    await p.evaluate(async rid => { await registrarBooks(rid); await liberar(rid); }, rid);
  }, RID);
  assert(sql(`select count(*) from paquetes where ruta_id='${RID}' and (estado <> 'registrado' or books_shipment_id not like 'SIM-%' or firma_verificador is null)`) === '0', 'paquetes sin firmar/registrar');
  assert(sql(`select estado from rutas where id='${RID}'`) === 'liberada', 'ruta no liberada');
  assert(sql(`select count(*) from auditoria where actor='Vera Verificadora' and entidad='paquetes'`) !== '0', 'sin auditoría del verificador');
});
await prueba('Encargado recibe los paquetes y emite el acta a Gestión Documental', async () => {
  await enPagina('enc@dgp.test', async (p, rid) => { await p.evaluate(async rid => { await recibirEncargado(rid); entregarGD(); }, rid); await p.click('#gd-ok'); await p.waitForFunction(() => !document.getElementById('modal').classList.contains('on')); }, RID);
  assert(sql(`select count(*) from paquetes where ruta_id='${RID}' and estado <> 'entregado_gd'`) === '0', 'paquetes no entregados a GD');
  assert(sql(`select encargado from actas_gd order by created_at desc limit 1`) === 'Elena Encargada', 'acta sin encargado real');
}, null, ['Verificador cuenta, firma, registra (simulado) y libera la ruta']);
await prueba('Verificador NO puede emitir actas ni planificar (RLS + UI)', async () => {
  await enPagina('verif@dgp.test', async p => {
    const tok = await tokenDe(p); const r = await rest('actas_gd', tok, { method: 'POST', body: JSON.stringify({ numero: 'ACT-FALSA' }) }); assert(r.status === 403, `acta falsa devolvió ${r.status}`);
    const r2 = await rest('rutas', tok, { method: 'POST', body: JSON.stringify({ codigo: 'R-FALSA' }) }); assert(r2.status === 403, `ruta falsa devolvió ${r2.status}`);
    assert(!(await p.isVisible('.nav button[data-v=plan]')), 'verificador ve Planificación');
  });
});
await prueba('Gerente de operaciones calcula incentivos; costos se concilian', async () => {
  // LOGIC-002: solo se concilian rutas CERRADAS con datos reales. El conductor ya registró salida (odómetro) y combustible;
  // aquí cierra la ruta con su odómetro de llegada desde su app, como en la operación real.
  const enRuta = sql(`select id from rutas where conductor='${conductorNombre}' and estado='en_ruta' order by codigo limit 1`).split('\n')[0];
  assert(enRuta, 'no hay ruta en curso del conductor para cerrar');
  await cond.evaluate(async rid => { S.ruta = S.rutas.find(r => r.id === rid) || S.ruta; const d = document.createElement('div'); d.id = 'qa-llegada'; d.style.display = 'none'; d.innerHTML = `<input id="f-odo2" value="${(+S.ruta.odometro_salida || 0) + 85}">`; document.body.prepend(d); try { await llegada(); } finally { d.remove(); } }, enRuta);
  assert(sql(`select estado from rutas where id='${enRuta}'`) === 'cerrada', 'el conductor no pudo cerrar su ruta');
  await enPagina('gerop@dgp.test', async p => { await p.evaluate(async () => { await cerrar(); closeModal(); await calcularDia(); }); });
  assert(sql(`select estado || '|' || (select datos_completos::text from costos_ruta where ruta_id = rutas.id) from rutas where id='${enRuta}'`) === 'conciliada|true', 'la ruta cerrada con datos reales no se concilió: ' + sql(`select estado from rutas where id='${enRuta}'`));
  assert(+sql(`select count(*) from incentivos where fecha = current_date and calculado_por is not null`) > 0, 'sin incentivos del día');
});

await prueba('Desactivar un usuario corta su acceso de inmediato', async () => {
  await admin.click('.nav button[data-v=usuarios]'); await admin.click('#usr-tabs button[data-t=usuarios]');
  const id = sql(`select id from perfiles where email='plan@dgp.test'`); await admin.click(`[data-uest="${id}"]`);
  await hasta(() => sql(`select activo from perfiles where id='${id}'`) === 'f');
  await plan.reload(); await plan.waitForFunction(() => /pendiente de activación|desactivado/i.test(document.getElementById('auth-overlay')?.textContent || ''), null, { timeout: 15000 });
  const p3 = await nuevaPagina(); await login(p3, WEB + '/index.html', 'plan@dgp.test', 'Planificar2026x'); await p3.waitForFunction(() => /desactivado/.test(document.getElementById('auth-msg')?.textContent || '')); await p3.context().close();
}, admin);
await prueba('Registro de seguridad muestra altas, cambios de rol y matriz', async () => {
  await admin.click('#usr-tabs button[data-t=accesos]'); await admin.waitForFunction(() => /plan@dgp.test/.test(document.getElementById('usr-body')?.textContent || ''), null, { timeout: 15000 });
}, admin);
await prueba('No queda el último administrador desactivable ni auto-desactivable', async () => {
  const tok = await tokenDe(admin); const id = sql(`select id from perfiles where email='admin@dgp.test'`);
  const r = await fn('usuarios', tok, { accion: 'estado', id, activo: false }); assert(r.status === 400, 'se desactivó a sí mismo');
  const r2 = await rest(`perfiles?id=eq.${id}`, tok, { method: 'PATCH', body: JSON.stringify({ activo: false }) }); assert(r2.status >= 400, 'auto-desactivación por API');
});
await admin.screenshot({ path: path.join(OUT, 'torre-usuarios.png') });

await prueba('Cobro sin entrega: crea su parada en la ruta, se cierra al gestionarlo y se borra al anularlo', async () => {
  const rid = sql(`select r.id from rutas r where r.estado in ('simulada','aprobada','publicada','en_cargue','liberada','en_ruta') and exists (select 1 from paradas p where p.ruta_id = r.id and p.estado = 'pendiente') order by r.codigo limit 1`);
  assert(rid, 'sin ruta abierta con paradas pendientes');
  const cid = sql(`select c.id from clientes c where c.lat is not null and not exists (select 1 from paradas p where p.ruta_id = '${rid}' and p.cliente_id = c.id) order by c.codigo limit 1`);
  const n0 = +sql(`select count(*) from paradas where ruta_id = '${rid}'`);
  const id1 = crypto.randomUUID();
  sql(`insert into cobros (id, ruta_id, cliente_id, monto, forma, banco, numero_cheque, documento, estado, creado_por) values ('${id1}', '${rid}', '${cid}', 200, 'cheque', 'MetroBank', '123', 'REC-E2E', 'pendiente', 'e2e')`);
  assert(sql(`select count(*) from paradas where ruta_id = '${rid}' and tipo = 'servicio' and subtipo = 'cobro' and cliente_id = '${cid}' and eta is not null`) === '1', 'no se creó la parada de cobro (con hora)');
  assert(+sql(`select count(*) from paradas where ruta_id = '${rid}'`) === n0 + 1, 'número de paradas');
  assert(sql(`select (count(distinct secuencia) = count(*))::text from paradas where ruta_id = '${rid}'`) === 'true', 'secuencias repetidas');
  // segundo cobro del mismo cliente: no crea otra parada
  const id2 = crypto.randomUUID();
  sql(`insert into cobros (id, ruta_id, cliente_id, monto, forma, documento, estado, creado_por) values ('${id2}', '${rid}', '${cid}', 50, 'efectivo', 'FAC-E2E', 'pendiente', 'e2e')`);
  assert(sql(`select count(*) from paradas where ruta_id = '${rid}' and subtipo = 'cobro'`) === '1', 'duplicó la parada de cobro');
  // gestionar: uno recibido y el otro anulado → la parada se cierra como atendida
  sql(`update cobros set estado = 'recibido', monto_recibido = 200 where id = '${id1}'`);
  assert(sql(`select estado from paradas where ruta_id = '${rid}' and subtipo = 'cobro'`) === 'pendiente', 'cerró la parada con un cobro pendiente');
  sql(`update cobros set estado = 'anulado', anulado_motivo = 'prueba e2e' where id = '${id2}'`);
  assert(sql(`select estado from paradas where ruta_id = '${rid}' and subtipo = 'cobro'`) === 'atendida', 'la parada no se cerró al gestionar los cobros');
  // cliente sin coordenadas: al final, sin hora; al anular el cobro la parada se elimina
  const cid2 = sql(`select c.id from clientes c where not exists (select 1 from paradas p where p.ruta_id = '${rid}' and p.cliente_id = c.id) and c.id <> '${cid}' order by c.codigo desc limit 1`);
  sql(`update clientes set lat = null, lng = null where id = '${cid2}'`); sql(`delete from cliente_direcciones where cliente_id = '${cid2}'`);
  const id3 = crypto.randomUUID();
  sql(`insert into cobros (id, ruta_id, cliente_id, monto, forma, documento, estado, creado_por) values ('${id3}', '${rid}', '${cid2}', 75, 'efectivo', 'SIN-GPS', 'pendiente', 'e2e')`);
  assert(sql(`select (secuencia = (select max(secuencia) from paradas where ruta_id = '${rid}') and eta is null and notas like '%SIN COORDENADAS%')::text from paradas where ruta_id = '${rid}' and subtipo = 'cobro' and cliente_id = '${cid2}'`) === 'true', 'el cobro sin coordenadas no quedó al final');
  sql(`update cobros set estado = 'anulado', anulado_motivo = 'prueba e2e' where id = '${id3}'`);
  assert(sql(`select count(*) from paradas where ruta_id = '${rid}' and subtipo = 'cobro' and cliente_id = '${cid2}'`) === '0', 'la parada del cobro anulado no se eliminó');
});
const { hermes } = await import('../qa/hermes-e2e.mjs');
// 7-dic-2026 (Miguel): la unidad de planificación es el PAQUETE de Zoho. Un pedido por paquete sin entregar; una orden con dos
// paquetes da dos pedidos; la orden importada antes como orden se reutiliza; entregado / devuelto / pagado con envío no entran.
await prueba('Zoho por paquete: un pedido por paquete sin entregar, sin duplicar y cerrando los entregados', async () => {
  const antes = sql(`select activo||'|'||config::text from integraciones where sistema='zoho_inventory'`);
  sql(`update integraciones set activo = true, config = config || '{"unidad_planificacion":"paquete"}'::jsonb where sistema='zoho_inventory'`);
  const cid = sql(`select id from clientes where zoho_contact_id='9001'`); const hoyS = new Date().toISOString().slice(0, 10);
  sql(`insert into pedidos (numero_so, cliente_id, fecha, valor, cajas, estado, zoho_salesorder_id, origen) values ('SO-Z-PQ', '${cid}', current_date, 1, 1, 'elegible', '5008', 'zoho')`);
  const base = { customer_id: '9001', customer_name: 'Supermercado Zoho Uno', date: hoyS, last_modified_time: hoyS + 'T08:00:00-0500' };
  mock.zoho.pkgLista = [
    { ...base, package_id: 'P81', salesorder_id: '5008', salesorder_number: 'SO-Z-PQ', package_number: 'PQT-81', status: 'not_shipped', shipment_id: '' },
    { ...base, package_id: 'P82', salesorder_id: '5008', salesorder_number: 'SO-Z-PQ', package_number: 'PQT-82', status: 'shipped', shipment_id: 'S82', delivery_method: '02 Chofer', cf_rutas: 'Ruta 1 Lunes a Miércoles Panamá Centro' },
    { ...base, package_id: 'P31', salesorder_id: '5003', salesorder_number: 'SO-Z-ENVIADA', package_number: 'PQT-31', status: 'delivered', shipment_id: 'S31' },
    { ...base, package_id: 'P61', salesorder_id: '5006', salesorder_number: 'SO-Z-PAGADA', package_number: 'PQT-61', status: 'shipped', shipment_id: 'S61' },
    { ...base, package_id: 'P71', salesorder_id: '5007', salesorder_number: 'SO-Z-DEVUELTA', package_number: 'PQT-71', status: 'not_shipped', shipment_id: '' }];
  mock.zoho.pkgDet = { P81: { line_items: [{ sku: 'ZSKU-1', quantity: 12, so_line_item_id: 'L1' }] }, P82: { line_items: [{ sku: 'ZSKU-1', quantity: 8, so_line_item_id: 'L1' }], shipment_number: 'SHP-82', shipment_order: { shipment_id: 'S82', shipment_number: 'SHP-82', delivery_method: '02 Chofer' } },
    P61: { line_items: [{ sku: 'ZSKU-1', quantity: 1, so_line_item_id: 'L1' }] }, P71: { line_items: [{ sku: 'ZSKU-1', quantity: 1, so_line_item_id: 'L1' }] } };
  try {
    const tok = await tokenDe(admin);
    const r = await (await fn('zoho', tok, { accion: 'sync_pedidos' })).json(); assert(r.ok !== false && !r.errores, 'sync por paquete: ' + JSON.stringify(r));
    const filas = sql(`select string_agg(numero_so||'|'||cajas||'|'||coalesce(numero_envio,'')||'|'||coalesce(metodo_entrega,'')||'|'||valor, ',' order by numero_so) from pedidos where zoho_salesorder_id='5008'`);
    assert(filas === 'SO-Z-PQ · PQT-81|12|||222.00,SO-Z-PQ · PQT-82|8|SHP-82|02 Chofer|148.00' || filas === 'SO-Z-PQ · PQT-81|12|||222,SO-Z-PQ · PQT-82|8|SHP-82|02 Chofer|148', 'pedidos por paquete: ' + filas);
    // la ruta del paquete (campo «Rutas» del paquete) manda sobre la de la orden; sin ruta en el paquete, la de la orden
    assert(sql(`select string_agg(zoho_package_id||':'||coalesce(zona_codigo,'-'), ',' order by zoho_package_id) from pedidos where zoho_package_id in ('P81','P82')`) === 'P81:' + sql(`select zona_codigo from pedidos where zoho_salesorder_id='5001' limit 1`) + ',P82:R1', 'ruta del paquete: ' + sql(`select string_agg(zoho_package_id||':'||coalesce(zona_codigo,'-'), ',') from pedidos where zoho_package_id in ('P81','P82')`));
    assert(sql(`select count(*) from pedidos where zoho_salesorder_id='5008' and zoho_package_id is null`) === '0', 'la orden importada como orden no se reutilizó (queda duplicada)');
    assert(sql(`select count(*) from pedidos where zoho_package_id in ('P31','P61','P71')`) === '0', 'entró un paquete entregado, pagado con envío o con devolución');
    const r2 = await (await fn('zoho', tok, { accion: 'sync_pedidos' })).json();
    assert(sql(`select count(*) from pedidos where zoho_salesorder_id='5008'`) === '2' && !r2.creados, 'repetir duplicó o recreó: ' + JSON.stringify(r2));
    mock.zoho.pkgLista[0] = { ...mock.zoho.pkgLista[0], status: 'delivered', last_modified_time: hoyS + 'T10:00:00-0500' };
    await (await fn('zoho', tok, { accion: 'sync_pedidos' })).json();
    assert(sql(`select estado from pedidos where zoho_package_id='P81'`) === 'entregado_zoho', 'no cerró el paquete entregado en Zoho');
    assert(sql(`select estado from pedidos where zoho_package_id='P82'`) !== 'entregado_zoho', 'cerró un paquete sin entregar');
    // 7-dic: importar los entregados hoy que no están en la plataforma (quedan «entregado_zoho», no se planifican)
    mock.zoho.pkgLista.push({ ...base, package_id: 'P91', salesorder_id: '5008', salesorder_number: 'SO-Z-PQ', package_number: 'PQT-91', status: 'delivered', shipment_id: 'S91', shipment_date: hoyS, delivery_method: '08 Chofer' });
    mock.zoho.pkgDet.P91 = { line_items: [{ sku: 'ZSKU-1', quantity: 3, so_line_item_id: 'L1' }], shipment_order: { shipment_id: 'S91', shipment_number: 'SHP-91', shipment_delivered_date: hoyS } };
    const ri = await (await fn('zoho', tok, { accion: 'importar_entregados', fecha: hoyS })).json();
    assert(sql(`select estado||'|'||cajas||'|'||(ruta_id is null) from pedidos where zoho_package_id='P91'`) === 'entregado_zoho|3|true', 'no importó el paquete entregado hoy: ' + JSON.stringify(ri));
    const ri2 = await (await fn('zoho', tok, { accion: 'importar_entregados', fecha: hoyS })).json();
    assert(sql(`select count(*) from pedidos where zoho_package_id='P91'`) === '1' && !ri2.creados, 'importar entregados duplicó: ' + JSON.stringify(ri2));
  } finally {
    mock.zoho.pkgLista = null; const [act, ...cf] = antes.split('|');
    sql(`update integraciones set activo = ${act === 't'}, config = '${cf.join('|').replace(/'/g, "''")}'::jsonb where sistema='zoho_inventory'`);
  }
});

// 10-dic-2026 (F6): sincronización ligera: solo los paquetes modificados desde la última pasada; crea, no duplica y cierra entregados
await prueba('Zoho ligera (delta): crea el paquete nuevo, no lo duplica y cierra el que se entregó', async () => {
  const antes = sql(`select activo||'|'||config::text from integraciones where sistema='zoho_inventory'`);
  sql(`update integraciones set activo = true, config = config || '{"unidad_planificacion":"paquete"}'::jsonb where sistema='zoho_inventory'`);
  const ahora = new Date().toISOString().replace(/\.\d+Z$/, '-0000'), hoyS = new Date().toISOString().slice(0, 10);
  const base = { customer_id: '9001', customer_name: 'Supermercado Zoho Uno', date: hoyS, salesorder_id: '5008', salesorder_number: 'SO-Z-PQ' };
  mock.zoho.pkgLista = [{ ...base, package_id: 'P95', package_number: 'PQT-95', status: 'not_shipped', shipment_id: '', last_modified_time: ahora }];
  mock.zoho.pkgDet = { P95: { line_items: [{ sku: 'ZSKU-1', quantity: 5, so_line_item_id: 'L1' }] } };
  try {
    const tok = await tokenDe(admin);
    const r = await (await fn('zoho', tok, { accion: 'sync_paquetes_delta' })).json();
    assert(r.ok !== false && r.creados === 1 && !r.errores, 'delta no creó el paquete nuevo: ' + JSON.stringify(r));
    assert(sql(`select estado||'|'||cajas from pedidos where zoho_package_id='P95'`).endsWith('|5'), 'pedido del paquete: ' + sql(`select estado||'|'||cajas from pedidos where zoho_package_id='P95'`));
    const r2 = await (await fn('zoho', tok, { accion: 'sync_paquetes_delta' })).json();
    assert(!r2.creados && sql(`select count(*) from pedidos where zoho_package_id='P95'`) === '1', 'repetir la ligera duplicó: ' + JSON.stringify(r2));
    mock.zoho.pkgLista[0] = { ...mock.zoho.pkgLista[0], status: 'delivered', last_modified_time: new Date(Date.now() + 1000).toISOString().replace(/\.\d+Z$/, '-0000') };
    await (await fn('zoho', tok, { accion: 'sync_paquetes_delta' })).json();
    assert(sql(`select estado from pedidos where zoho_package_id='P95'`) === 'entregado_zoho', 'la ligera no cerró el paquete entregado');
    assert(+sql(`select count(*) from sync_log where sistema='zoho_delta' and entidad='paquetes'`) >= 3, 'no quedó en sync_log como zoho_delta');
  } finally {
    mock.zoho.pkgLista = null; const [act, ...cf] = antes.split('|');
    sql(`update integraciones set activo = ${act === 't'}, config = '${cf.join('|').replace(/'/g, "''")}'::jsonb where sistema='zoho_inventory'`);
  }
});

// ===== Revisión 8-dic-2026 (code review): N1, M4, B2, N2, A3 =====
await prueba('N1: dos cobros simultáneos en el mismo viaje crean UNA parada de cobro y sin secuencias repetidas', async () => {
  const { Client } = require('pg');
  const rid = sql(`select r.id from rutas r where r.estado in ('simulada','aprobada','publicada','en_cargue','liberada','en_ruta') and exists (select 1 from paradas p where p.ruta_id = r.id and p.estado = 'pendiente') order by r.codigo limit 1`);
  assert(rid, 'sin ruta abierta');
  const cid = sql(`select c.id from clientes c where c.lat is not null and not exists (select 1 from paradas p where p.ruta_id = '${rid}' and p.cliente_id = c.id) order by c.codigo desc limit 1`);
  const conf = { host: process.env.PGHOST || '127.0.0.1', port: +(process.env.PGPORT || 5432), user: process.env.PGUSER || 'postgres', password: process.env.PGPASSWORD, database: DB };
  const a = new Client(conf), b = new Client(conf); await a.connect(); await b.connect();
  const ida = crypto.randomUUID(), idb = crypto.randomUUID();
  try {
    await a.query('begin'); await b.query('begin');
    await a.query(`insert into cobros (id, ruta_id, cliente_id, monto, forma, documento, estado, creado_por) values ('${ida}', '${rid}', '${cid}', 10, 'efectivo', 'CONC-A', 'pendiente', 'e2e')`);
    const pb = b.query(`insert into cobros (id, ruta_id, cliente_id, monto, forma, documento, estado, creado_por) values ('${idb}', '${rid}', '${cid}', 20, 'efectivo', 'CONC-B', 'pendiente', 'e2e')`);
    await new Promise(r => setTimeout(r, 600)); await a.query('commit'); await pb; await b.query('commit');
    assert(sql(`select count(*) from paradas where ruta_id = '${rid}' and subtipo = 'cobro' and cliente_id = '${cid}'`) === '1', 'parada de cobro duplicada con cobros simultáneos');
    assert(sql(`select (count(distinct secuencia) = count(*))::text from paradas where ruta_id = '${rid}'`) === 'true', 'secuencias repetidas');
  } finally {
    await a.end().catch(() => {}); await b.end().catch(() => {});
    sql(`update cobros set estado = 'anulado', anulado_motivo = 'prueba e2e' where id in ('${ida}', '${idb}')`);
  }
});
await prueba('M4: quien autoriza un cambio de conductor es el usuario de la sesión, no el nombre que manda el navegador', async () => {
  const u = sql(`select f.id||'|'||coalesce(nullif(trim(f.nombre),''), f.email) from perfiles f join rol_permisos rp on rp.rol = f.rol and rp.permiso = 'conductor.cambiar' where f.activo limit 1`);
  assert(u, 'sin usuario con conductor.cambiar');
  const [uid, nom] = u.split('|');
  const v = sql(`select v.id from vehiculos v where v.conductor is not null and not exists (select 1 from rutas x where x.vehiculo_id = v.id and x.estado in ('liberada','en_ruta')) order by v.placa limit 1`);
  const otro = sql(`select p.nombre from personas p where p.rol = 'conductor' and coalesce(p.activo, true) and p.nombre <> coalesce((select conductor from vehiculos where id = '${v}'), '') and not exists (select 1 from rutas x where x.conductor = p.nombre and x.estado = 'liberada') order by p.nombre limit 1`);
  const ant = sql(`select conductor from vehiculos where id = '${v}'`);
  const claims = JSON.stringify({ sub: uid, role: 'authenticated' }).replace(/'/g, "''");
  const r = sql(`begin; set local role authenticated; select set_config('request.jwt.claims', '${claims}', true); select public.asignar_conductor_vehiculo('${v}', '${otro.replace(/'/g, "''")}', 'prueba de autorización', 'Alguien Inventado')::text; commit;`);
  assert(/"cambio": ?true/.test(r), 'no hizo el cambio: ' + r);
  assert(sql(`select autorizado_por from conductor_cambios where vehiculo_id = '${v}' order by created_at desc limit 1`) === nom, 'el autorizador no es el usuario de la sesión');
  sql(`begin; set local role authenticated; select set_config('request.jwt.claims', '${claims}', true); select public.asignar_conductor_vehiculo('${v}', '${ant.replace(/'/g, "''")}', 'revertir prueba', null); commit;`);
});
await prueba('B2: cupo diario de la IA (ia_consumir) atómico y solo para service_role', async () => {
  const uid = crypto.randomUUID();
  const r = [1, 2, 3].map(() => sql(`select public.ia_consumir('${uid}', 2)::text`));
  assert(r.join(',') === 'true,true,false', 'cupo: ' + r.join(','));
  assert(sql(`select has_function_privilege('authenticated', 'public.ia_consumir(uuid,int)', 'execute')::text`) === 'false', 'authenticated puede consumir cupo ajeno');
  assert(sql(`select has_function_privilege('anon', 'public.ia_consumir(uuid,int)', 'execute')::text`) === 'false', 'anon puede consumir cupo');
});
await prueba('N2: un usuario de bodega con nombre ambiguo no toma una persona al azar ni convierte a un conductor', async () => {
  const n = 'Homónimo E2E ' + Date.now();
  // mismas letras con distinta capitalización: antes se tomaba una cualquiera (limit 1)
  sql(`insert into personas (nombre, rol, activo) values ('${n}', 'bodega', true), ('${n.toUpperCase()}', 'bodega', true), ('${n.toLowerCase()} ', 'conductor', true)`);
  const id = crypto.randomUUID(), em = `homonimo${Date.now()}@e2e.test`;
  const alta = (uid, mail, nom) => { sql(`insert into auth.users (id, email) values ('${uid}', '${mail}') on conflict do nothing`); sql(`insert into perfiles (id, email, nombre, rol, activo) values ('${uid}', '${mail}', '${nom}', 'bodega', true) on conflict (id) do update set nombre = excluded.nombre, rol = excluded.rol, activo = true`); };
  alta(id, em, n);
  assert(sql(`select (persona_id = (select id from personas where nombre = '${n}' and rol = 'bodega'))::text from perfiles where id = '${id}'`) === 'true', 'no eligió la persona de nombre exacto');
  // sin coincidencia exacta y dos candidatas: se avisa en lugar de adivinar
  let err = ''; try { alta(crypto.randomUUID(), 'b' + em, n.toLowerCase()); } catch (e) { err = String(e.stderr || e.message); }
  assert(/Hay 2 personas de bodega|ya está vinculada/.test(err) || sql(`select count(*) from perfiles where email = 'b${em}'`) === '1', 'con dos candidatas debía avisar: ' + err.slice(0, 200));
  assert(sql(`select rol from personas where nombre = '${n.toLowerCase()} '`) === 'conductor', 'convirtió a un conductor en bodega');
  sql(`update perfiles set activo = false where id = '${id}'`); sql(`delete from perfiles where email = 'b${em}'`);
});
await prueba('A3: los scripts de demo no se ejecutan sobre una base con el esquema de producción', async () => {
  for (const f of ['dgp_mvp_completo.sql', 'schema.sql', 'seed.sql']) {
    let err = ''; try { psql(['-f', `${ROOT}/supabase/${f}`]); } catch (e) { err = String(e.stderr || e.message); }
    assert(/solo para demo/.test(err), `${f} no se detuvo: ${err.slice(0, 200)}`);
  }
  assert(sql(`select count(*) from pg_policies where policyname = 'demo_all'`) === '0', 'quedó una política demo_all');
});

await hermes({ prueba, sql, admin, cond, fn, tokenDe, mock, assert, conductorNombre, API, WA_APP_SECRET, crypto, OUT, fs, path });

await prueba('F1: los envíos a Zoho se crean sin número propio (numeración automática de Zoho) y con el paquete DGP en seguimiento', async () => {
  assert(mock.zoho.envios.length > 0, 'no se probó ningún envío');
  assert(mock.zoho.envios.every(e => !e.body?.shipment_number && e.body?.tracking_number), 'algún envío llevó número propio o le faltó el seguimiento: ' + JSON.stringify(mock.zoho.envios.slice(0, 2)));
});
await prueba('A2: Zoho nunca recibe secretos de OAuth en la URL', async () => {
  assert(!mock.zoho.secretosEnUrl, `${mock.zoho.secretosEnUrl} llamadas con secretos en la URL`);
  assert(mock.zoho.llamadas.some(l => l === 'POST /oauth/v2/token'), 'no se probó el OAuth de Zoho');
});
const { extended } = await import('../qa/extended-e2e.mjs');
await extended({ prueba, sql, admin, cond, browser, rest, fn, tokenDe, mock, WEB, OUT, login, assert });
await prueba('C1/A1: datos maliciosos (nombres, direcciones, notas) se ven como texto en todas las vistas de la torre', async () => {
  const P = `<img src=x onerror="window.__xss=1">'"`;
  const q = P.replace(/'/g, "''");
  const cid = sql(`select cliente_id from pedidos where cliente_id is not null order by created_at desc limit 1`);
  const z = sql(`select codigo from zonas order by codigo limit 1`);
  const v = sql(`select id from vehiculos order by placa limit 1`);
  const antes = sql(`select nombre||'\x01'||coalesce(direccion,'')||'\x01'||coalesce(contacto,'') from clientes where id='${cid}'`).split('\x01');
  const zAntes = sql(`select nombre from zonas where codigo='${z}'`), vAntes = sql(`select nombre from vehiculos where id='${v}'`);
  try {
    sql(`update clientes set nombre='${q}', direccion='${q}', contacto='${q}' where id='${cid}'`);
    sql(`update zonas set nombre='${q}' where codigo='${z}'`); sql(`update vehiculos set nombre='${q}' where id='${v}'`);
    let rechazado = ''; try { sql(`update zonas set color='red;background:url(//x)' where codigo='${z}'`); } catch (e) { rechazado = String(e.stderr || e.message); }
    assert(/ck_zonas_color_hex/.test(rechazado), 'la base aceptó un color que no es hexadecimal');
    await admin.reload(); await torreLista(admin);
    for (const vista of ['torre', 'pedidos', 'plan', 'manif', 'picking', 'verif', 'seguimiento', 'viajes', 'conductores', 'recepcion', 'cobros', 'catalogo']) {
      if (!(await admin.isVisible(`.nav button[data-v=${vista}]`))) continue;
      await admin.click(`.nav button[data-v=${vista}]`); await admin.waitForTimeout(400);
    }
    assert(!(await admin.evaluate(() => window.__xss)), 'se ejecutó JavaScript inyectado en los datos');
  } finally {
    sql(`update clientes set nombre='${antes[0].replace(/'/g, "''")}', direccion=nullif('${(antes[1] || '').replace(/'/g, "''")}',''), contacto=nullif('${(antes[2] || '').replace(/'/g, "''")}','') where id='${cid}'`);
    sql(`update zonas set nombre='${zAntes.replace(/'/g, "''")}' where codigo='${z}'`); sql(`update vehiculos set nombre='${vAntes.replace(/'/g, "''")}' where id='${v}'`);
  }
});
await prueba('C1 (12-dic): el tipo de un evento con HTML no se guarda y la bitácora de Seguimiento lo pinta como texto', async () => {
  const P = `<img src=x onerror="window.__xss=1">QA-C1-EV`;
  const rid = sql(`select id from rutas where estado <> 'simulada' order by created_at desc limit 1`);
  assert(rid, 'no hay ruta para colgar el evento de prueba');
  // Si otra migración restringe eventos.tipo con un CHECK, la base rechaza el HTML en vez de limpiarlo: ambas cosas valen.
  const ck = sql(`select pg_get_constraintdef(oid) from pg_constraint where conrelid = 'public.eventos'::regclass and conname = 'ck_eventos_tipo'`);
  const ids = []; let apagado = false, sinCk = false;
  try {
    // Capa base de datos: el trigger tr_sin_html de eventos quita < y > (o el CHECK rechaza la fila).
    let fila = '', error = '';
    try { fila = sql(`insert into eventos (ruta_id, tipo, actor) values ('${rid}', '${P}', '${P}') returning id||'\x01'||tipo||'\x01'||coalesce(actor,'')`); } catch (e) { error = String(e.stderr || e.message); }
    if (fila) { const [id1, tipo1, actor1] = fila.split('\x01'); ids.push(id1); assert(!/[<>]/.test(tipo1) && !/[<>]/.test(actor1), `eventos guardó HTML: ${tipo1} · ${actor1}`); }
    else assert(ck && /ck_eventos_tipo/.test(error), `la inserción falló por otra causa: ${error}`);
    // Capa interfaz: aunque llegue HTML (fila antigua o sin las defensas de la base), app.js lo escapa.
    sql(`alter table eventos disable trigger tr_sin_html`); apagado = true;
    if (ck) { sql(`alter table eventos drop constraint ck_eventos_tipo`); sinCk = true; }
    ids.push(sql(`insert into eventos (ruta_id, tipo) values ('${rid}', '${P}') returning id`));
    await admin.reload(); await torreLista(admin);
    await admin.click('.nav button[data-v=seguimiento]');
    await admin.waitForFunction(() => /<img[^]*QA-C1-EV/.test(document.getElementById('seg-log')?.textContent || ''), null, { timeout: 20000 });
    assert(!(await admin.evaluate(() => !!document.querySelector('#seg-log img'))), 'la bitácora de Seguimiento creó un <img> desde eventos.tipo');
    assert(!(await admin.evaluate(() => window.__xss)), 'se ejecutó JavaScript inyectado en eventos.tipo');
  } finally {
    if (ids.length) sql(`delete from eventos where id in (${ids.map(i => `'${i}'`).join(',')})`);
    if (apagado) sql(`alter table eventos enable trigger tr_sin_html`);
    if (sinCk) sql(`alter table eventos add constraint ck_eventos_tipo ${ck}`);
  }
});
await prueba('C1: ninguna violación de la CSP real (sin JavaScript en línea) en todas las pantallas probadas', async () => {
  assert(!/script-src[^;]*'unsafe-inline'/.test(CSP_E2E), 'la CSP de vercel.json todavía permite scripts en línea');
  const cspPublic = JSON.parse(fs.readFileSync(path.join(ROOT, 'public/vercel.json'), 'utf8')).headers.flatMap(h => h.headers).find(h => h.key === 'Content-Security-Policy').value;
  assert(!/script-src[^;]*'unsafe-inline'/.test(cspPublic), 'public/vercel.json (la que usa Vercel) todavía permite scripts en línea');
  assert(violacionesCSP.length === 0, `${violacionesCSP.length} violaciones de CSP: ${violacionesCSP.slice(0, 3).join(' | ')}`);
});

// ---------- cierre ----------
await browser.close(); mock.close(); web.close(); procs.forEach(p => p.kill());
fs.writeFileSync(path.join(OUT, 'resultados.json'), JSON.stringify({ fecha: new Date().toISOString(), total: resultados.length, fallos, bloqueadas, resultados }, null, 2));
console.log(`\n${resultados.length - fallos - bloqueadas}/${resultados.length} pruebas E2E OK${bloqueadas ? ` · ${bloqueadas} bloqueadas por un prerrequisito fallido` : ''}`);
process.exit(fallos || bloqueadas ? 1 : 0);
