// Simula un turnero contra el Supabase LOCAL.
//   node supabase/tests/simular-turnero.mjs <kiosk_id> [sede] [--aprobado]
// Hace signup anónimo (la sesión se guarda en supabase/tests/.sim/<kiosk_id>.json para reutilizarla),
// device_register y heartbeat cada 5 s. Responde a las órdenes: open_menu / back_to_kiosk cambian la pantalla,
// reload y restart pasan por «cargando», y error_report sube un reporte de ejemplo.
// Con --aprobado, aprueba el dispositivo con la service_role local (solo para pruebas).
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { rpc, signupAnon, refrescar, svc } from './lib.mjs';

const args = process.argv.slice(2).filter((a) => !a.startsWith('--'));
const aprobar = process.argv.includes('--aprobado');
const kiosk = args[0];
const sede = args[1] ?? 'Sede Simulada';
if (!kiosk) { console.error('Uso: node supabase/tests/simular-turnero.mjs <kiosk_id> [sede] [--aprobado]'); process.exit(1); }

const dirSim = new URL('./.sim/', import.meta.url);
mkdirSync(dirSim, { recursive: true });
const archivo = new URL(`${kiosk}.json`, dirSim);

let sesion;
try { sesion = await refrescar(JSON.parse(readFileSync(archivo, 'utf8')).refresh_token); }
catch { sesion = await signupAnon(); }
writeFileSync(archivo, JSON.stringify({ refresh_token: sesion.refresh_token }));

const inicio = Date.now();
let pantalla = 'turnero', habilitado = true;
let ultimoError = { at: new Date().toISOString(), category: 'red', message: 'Tiempo de espera agotado (simulado)' };

async function renovar() { // el refresh_token cambia en cada renovación: se guarda el nuevo
  sesion = await refrescar(sesion.refresh_token);
  writeFileSync(archivo, JSON.stringify({ refresh_token: sesion.refresh_token }));
}
const llamar = async (nombre, a) => {
  let r = await rpc(nombre, a, sesion.access_token);
  if (r.status === 401) { await renovar(); r = await rpc(nombre, a, sesion.access_token); }
  return r;
};

const reg = await llamar('device_register', { p_kiosk_id: kiosk, p_platform: 'ubuntu', p_sede: sede, p_app_version: '1.0.2-sim' });
if (reg.status !== 200) { console.error('device_register falló:', JSON.stringify(reg.body)); process.exit(1); }
console.log(`Registrado ${kiosk} (${reg.body.status}) id=${reg.body.device_id}`);

if (aprobar) {
  await svc(`/rest/v1/devices?id=eq.${reg.body.device_id}`, { method: 'PATCH', body: { status: 'approved' } });
  console.log('Aprobado con la service_role local');
}

async function latido() {
  const info = {
    browserState: 'ok', connectivity: 'online', url_host: 'turnero.ejemplo.local', uptime_s: Math.round((Date.now() - inicio) / 1000),
    version: '1.0.2-sim', os: 'Ubuntu (simulado)', model: 'Simulador', ip_local: '192.168.0.50', last_error: ultimoError, errors_24h: 1,
  };
  const r = await llamar('device_heartbeat', { p_screen: habilitado ? pantalla : 'deshabilitado', p_info: info });
  if (r.status !== 200) { console.log('latido falló:', JSON.stringify(r.body)); return; }
  if (r.body.enabled !== habilitado) { habilitado = r.body.enabled; console.log(habilitado ? 'Habilitado' : 'Deshabilitado'); }
  for (const c of r.body.commands) {
    console.log('Orden recibida:', c.type);
    if (c.type === 'open_menu') pantalla = 'menu';
    else if (c.type === 'back_to_kiosk') pantalla = 'turnero';
    else if (c.type === 'reload' || c.type === 'restart') { pantalla = 'cargando'; setTimeout(() => { pantalla = 'turnero'; }, 4000); }
    else if (c.type === 'error_report') {
      await llamar('device_upload_report', { p_command_id: c.id, p_content: `Reporte de ${kiosk} (simulado)\nFecha: ${new Date().toISOString()}\n\n[ERROR] ${ultimoError.category}: ${ultimoError.message}\n` });
    }
    await llamar('device_command_result', { p_id: c.id, p_ok: true, p_result: `Hecho por el simulador: ${c.type}` });
  }
}

console.log('Enviando latidos cada 5 s (Ctrl+C para salir)');
await latido();
setInterval(() => latido().catch((e) => console.log('error:', e.message)), 5000);
