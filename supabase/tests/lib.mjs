// Utilidades compartidas por las pruebas y los scripts (solo Supabase LOCAL; usa la service_role local).
import { execSync } from 'node:child_process';

let cfg;
export function config() {
  if (cfg) return cfg;
  if (process.env.SB_URL && process.env.SB_ANON && process.env.SB_SERVICE) {
    cfg = { url: process.env.SB_URL, anon: process.env.SB_ANON, service: process.env.SB_SERVICE };
  } else {
    const s = JSON.parse(execSync('npx --yes supabase status -o json', { encoding: 'utf8' }).replace(/^[^{]*/, ''));
    cfg = { url: s.API_URL, anon: s.ANON_KEY, service: s.SERVICE_ROLE_KEY };
  }
  return cfg;
}

// Llamada HTTP genérica; devuelve { status, body }.
export async function http(path, { method = 'GET', token, key, body, headers = {} } = {}) {
  const c = config();
  const res = await fetch(c.url + path, {
    method,
    headers: {
      apikey: key ?? c.anon,
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      ...headers,
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let parsed = text;
  try { parsed = text ? JSON.parse(text) : null; } catch { /* texto plano */ }
  return { status: res.status, body: parsed };
}

export const rpc = (name, args, token) =>
  http(`/rest/v1/rpc/${name}`, { method: 'POST', token, body: args });

export async function signupAnon() {
  const r = await http('/auth/v1/signup', { method: 'POST', body: {} });
  if (r.status !== 200) throw new Error('signup anónimo falló: ' + JSON.stringify(r.body));
  return r.body; // { access_token, refresh_token, user }
}

export async function refrescar(refreshToken) {
  const r = await http('/auth/v1/token?grant_type=refresh_token', { method: 'POST', body: { refresh_token: refreshToken } });
  if (r.status !== 200) throw new Error('refresh falló: ' + JSON.stringify(r.body));
  return r.body;
}

export const ADMIN_EMAIL = 'admin.prueba@turneros.local';
export const ADMIN_PASS = 'Prueba-Local-2026';

// Crea (si no existe) el admin de prueba con la service_role LOCAL y devuelve su sesión.
export async function asegurarAdmin(email = ADMIN_EMAIL, password = ADMIN_PASS) {
  const c = config();
  const svc = { key: c.service, token: c.service };
  const cr = await http('/auth/v1/admin/users', { method: 'POST', ...svc, body: { email, password, email_confirm: true } });
  let uid = cr.body?.id;
  if (!uid) {
    const l = await http('/auth/v1/admin/users?per_page=200', svc);
    uid = l.body.users.find((u) => u.email === email)?.id;
  }
  if (!uid) throw new Error('no se pudo crear el admin: ' + JSON.stringify(cr.body));
  await http('/rest/v1/admins', {
    method: 'POST', ...svc, body: { user_id: uid },
    headers: { Prefer: 'resolution=ignore-duplicates' },
  });
  return loginAdmin(email, password);
}

export async function loginAdmin(email = ADMIN_EMAIL, password = ADMIN_PASS) {
  const r = await http('/auth/v1/token?grant_type=password', { method: 'POST', body: { email, password } });
  if (r.status !== 200) throw new Error('login admin falló: ' + JSON.stringify(r.body));
  return r.body;
}

// Acceso directo con service_role (solo para preparar/limpiar datos de prueba).
export const svc = (path, opts = {}) => http(path, { ...opts, key: config().service, token: config().service });
