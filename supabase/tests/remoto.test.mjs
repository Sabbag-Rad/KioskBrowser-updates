// Pruebas de la base contra el Supabase LOCAL: npm test (dentro de supabase/) o node --test supabase/tests/
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { http, rpc, signupAnon, asegurarAdmin, svc } from './lib.mjs';

const sufijo = Math.random().toString(36).slice(2, 8);
const kidA = `test-a-${sufijo}`;
const kidB = `test-b-${sufijo}`;
let admin, a, b, otro; // sesiones: admin, dispositivo A, dispositivo B, anónimo sin dispositivo
let devA, devB;

const sinAcceso = (r) => r.status >= 400 || (Array.isArray(r.body) && r.body.length === 0);
const rep = { Prefer: 'return=representation' };
const adminGet = (p) => http(`/rest/v1/${p}`, { token: admin.access_token });
const hb = (s, screen = 'turnero', info = {}) => rpc('device_heartbeat', { p_screen: screen, p_info: info }, s.access_token);

before(async () => {
  admin = await asegurarAdmin();
  [a, b, otro] = [await signupAnon(), await signupAnon(), await signupAnon()];
});

after(async () => {
  // Limpieza de lo creado por esta ejecución (service_role local).
  await svc(`/rest/v1/devices?kiosk_id=in.(${kidA},${kidB})`, { method: 'DELETE' });
});

test('1. anónimo: signup, device_register y queda pending', async () => {
  assert.ok(a.access_token && a.refresh_token);
  const r = await rpc('device_register', { p_kiosk_id: kidA, p_platform: 'ubuntu', p_sede: 'Sede Prueba', p_app_version: '1.0' }, a.access_token);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.status, 'pending');
  assert.equal(r.body.enabled, true);
  devA = r.body.device_id;
  const r2 = await rpc('device_register', { p_kiosk_id: kidB, p_platform: 'android', p_sede: '', p_app_version: '' }, b.access_token);
  devB = r2.body.device_id;
  // Formato inválido
  const mal = await rpc('device_register', { p_kiosk_id: 'a b!', p_platform: 'ubuntu', p_sede: '', p_app_version: '' }, otro.access_token);
  assert.equal(mal.status, 400);
});

test('2. segundo anónimo con el mismo kiosk_id recibe KIOSK_ID_EN_USO', async () => {
  const r = await rpc('device_register', { p_kiosk_id: kidA, p_platform: 'ubuntu', p_sede: '', p_app_version: '' }, otro.access_token);
  assert.equal(r.status, 400);
  assert.match(JSON.stringify(r.body), /KIOSK_ID_EN_USO/);
});

test('3. anónimo no puede select/insert/update directo en devices, commands ni reports', async () => {
  for (const t of ['devices', 'commands', 'reports']) {
    assert.ok(sinAcceso(await http(`/rest/v1/${t}?select=*`, { token: a.access_token })), `select ${t}`);
    assert.ok(sinAcceso(await http(`/rest/v1/${t}?select=*`)), `select sin sesión ${t}`);
  }
  const ins = await http('/rest/v1/devices', { method: 'POST', token: a.access_token, body: { auth_uid: a.user.id, kiosk_id: 'hack', platform: 'ubuntu' } });
  assert.ok(ins.status >= 400, 'insert devices');
  const insC = await http('/rest/v1/commands', { method: 'POST', token: a.access_token, body: { device_id: devA, type: 'reload' } });
  assert.ok(insC.status >= 400, 'insert commands');
  const insR = await http('/rest/v1/reports', { method: 'POST', token: a.access_token, body: { device_id: devA, content: 'x' } });
  assert.ok(insR.status >= 400, 'insert reports');
  for (const t of ['devices', 'commands', 'reports']) {
    const up = await http(`/rest/v1/${t}?id=not.is.null`, { method: 'PATCH', token: a.access_token, body: { status: 'approved' }, headers: rep });
    assert.ok(sinAcceso(up), `update ${t}`);
  }
  const d = await svc(`/rest/v1/devices?id=eq.${devA}&select=status`);
  assert.equal(d.body[0].status, 'pending');
});

test('4. admin ve el dispositivo, lo aprueba y no puede cambiar kiosk_id', async () => {
  const v = await adminGet(`devices?id=eq.${devA}&select=*`);
  assert.equal(v.body.length, 1);
  assert.equal(v.body[0].status, 'pending');
  const ap = await http(`/rest/v1/devices?id=eq.${devA}`, { method: 'PATCH', token: admin.access_token, body: { status: 'approved' }, headers: rep });
  assert.equal(ap.status, 200, JSON.stringify(ap.body));
  assert.equal(ap.body[0].status, 'approved');
  assert.ok(ap.body[0].approved_at && ap.body[0].approved_by === admin.user.id);
  const ki = await http(`/rest/v1/devices?id=eq.${devA}`, { method: 'PATCH', token: admin.access_token, body: { kiosk_id: 'robado' }, headers: rep });
  assert.ok(ki.status >= 400, 'kiosk_id no debe poder cambiarse');
  // B también se aprueba (lo usan las pruebas 9)
  await http(`/rest/v1/devices?id=eq.${devB}`, { method: 'PATCH', token: admin.access_token, body: { status: 'approved' } });
});

let cmdMenu;
test('5. open_menu: heartbeat la entrega una sola vez y device_command_result la deja done', async () => {
  const c = await http('/rest/v1/commands', { method: 'POST', token: admin.access_token, body: { device_id: devA, type: 'open_menu' }, headers: rep });
  assert.equal(c.status, 201, JSON.stringify(c.body));
  cmdMenu = c.body[0].id;
  const h1 = await hb(a, 'menu');
  assert.equal(h1.status, 200, JSON.stringify(h1.body));
  assert.equal(h1.body.status, 'approved');
  assert.deepEqual(h1.body.commands, [{ id: cmdMenu, type: 'open_menu', payload: null }]);
  const h2 = await hb(a);
  assert.deepEqual(h2.body.commands, []);
  let st = await adminGet(`commands?id=eq.${cmdMenu}&select=status,delivered_at`);
  assert.equal(st.body[0].status, 'delivered');
  assert.ok(st.body[0].delivered_at);
  const rr = await rpc('device_command_result', { p_id: cmdMenu, p_ok: true, p_result: 'ok' }, a.access_token);
  assert.equal(rr.status, 204);
  st = await adminGet(`commands?id=eq.${cmdMenu}&select=status,result,done_at`);
  assert.equal(st.body[0].status, 'done');
  assert.equal(st.body[0].result, 'ok');
});

test('6. una orden en un dispositivo pending no se entrega', async () => {
  const kidC = `test-c-${sufijo}`;
  const c = await signupAnon();
  const reg = await rpc('device_register', { p_kiosk_id: kidC, p_platform: 'ubuntu', p_sede: '', p_app_version: '' }, c.access_token);
  try {
    const viaAdmin = await http('/rest/v1/commands', { method: 'POST', token: admin.access_token, body: { device_id: reg.body.device_id, type: 'reload' } });
    assert.ok(viaAdmin.status >= 400, 'RLS debe rechazar órdenes a pending');
    await svc('/rest/v1/commands', { method: 'POST', body: { device_id: reg.body.device_id, type: 'reload', created_by: admin.user.id } });
    const h = await hb(c);
    assert.equal(h.body.status, 'pending');
    assert.deepEqual(h.body.commands, []);
  } finally {
    await svc(`/rest/v1/devices?kiosk_id=eq.${kidC}`, { method: 'DELETE' });
  }
});

test('7. disable cambia enabled y el heartbeat devuelve enabled: false', async () => {
  const d = await http('/rest/v1/commands', { method: 'POST', token: admin.access_token, body: { device_id: devA, type: 'disable' }, headers: rep });
  assert.equal(d.status, 201);
  const row = await adminGet(`commands?id=eq.${d.body[0].id}&select=status`);
  assert.equal(row.body[0].status, 'done');
  const h = await hb(a);
  assert.equal(h.body.enabled, false);
  assert.deepEqual(h.body.commands, []);
  await http('/rest/v1/commands', { method: 'POST', token: admin.access_token, body: { device_id: devA, type: 'enable' } });
  assert.equal((await hb(a)).body.enabled, true);
});

let cmdRep;
test('8. error_report + device_upload_report crea el reporte y el admin lo lee', async () => {
  const c = await http('/rest/v1/commands', { method: 'POST', token: admin.access_token, body: { device_id: devA, type: 'error_report' }, headers: rep });
  cmdRep = c.body[0].id;
  const h = await hb(a);
  assert.deepEqual(h.body.commands, [{ id: cmdRep, type: 'error_report', payload: null }]);
  const up = await rpc('device_upload_report', { p_command_id: cmdRep, p_content: 'línea 1\nlínea 2' }, a.access_token);
  assert.equal(up.status, 204, JSON.stringify(up.body));
  await rpc('device_command_result', { p_id: cmdRep, p_ok: true, p_result: 'enviado' }, a.access_token);
  const r = await adminGet(`reports?command_id=eq.${cmdRep}&select=content,device_id`);
  assert.equal(r.body.length, 1);
  assert.equal(r.body[0].content, 'línea 1\nlínea 2');
  assert.equal(r.body[0].device_id, devA);
});

test('9. un dispositivo no puede enviar resultados ni reportes de órdenes de otro', async () => {
  const c = await http('/rest/v1/commands', { method: 'POST', token: admin.access_token, body: { device_id: devA, type: 'error_report' }, headers: rep });
  const id = c.body[0].id;
  await hb(a); // A la recibe (delivered)
  const res = await rpc('device_command_result', { p_id: id, p_ok: false, p_result: 'intruso' }, b.access_token);
  assert.equal(res.status, 204); // no falla, pero no hace nada
  let st = await adminGet(`commands?id=eq.${id}&select=status,result`);
  assert.equal(st.body[0].status, 'delivered');
  const up = await rpc('device_upload_report', { p_command_id: id, p_content: 'intruso' }, b.access_token);
  assert.equal(up.status, 400);
  assert.match(JSON.stringify(up.body), /ORDEN_INVALIDA/);
  const n = await adminGet(`reports?command_id=eq.${id}&select=id`);
  assert.equal(n.body.length, 0);
});

test('10. un usuario autenticado que no es admin no ve nada', async () => {
  const email = `noadmin-${sufijo}@turneros.local`;
  await http('/auth/v1/admin/users', { method: 'POST', key: (await import('./lib.mjs')).config().service, token: (await import('./lib.mjs')).config().service, body: { email, password: 'Prueba-Local-2026', email_confirm: true } });
  const s = await http('/auth/v1/token?grant_type=password', { method: 'POST', body: { email, password: 'Prueba-Local-2026' } });
  assert.equal(s.status, 200);
  for (const t of ['devices', 'commands', 'reports']) {
    assert.ok(sinAcceso(await http(`/rest/v1/${t}?select=*`, { token: s.body.access_token })), t);
  }
  assert.equal((await rpc('is_admin', {}, s.body.access_token)).body, false);
  assert.equal((await rpc('is_admin', {}, admin.access_token)).body, true);
  const up = await http(`/rest/v1/devices?id=eq.${devA}`, { method: 'PATCH', token: s.body.access_token, body: { status: 'revoked' }, headers: rep });
  assert.ok(sinAcceso(up));
  await http(`/auth/v1/admin/users/${s.body.user.id}`, { method: 'DELETE', key: (await import('./lib.mjs')).config().service, token: (await import('./lib.mjs')).config().service });
});

test('11. set_config: p_config se guarda, payload llega al turnero y se borra con el resultado', async () => {
  // heartbeat sin p_config sigue funcionando y no borra la config
  assert.equal((await hb(a)).status, 200);
  const conf = { zoom: 125, sede: 'Norte', pinIsDefault: true };
  const h = await rpc('device_heartbeat', { p_screen: 'turnero', p_info: {}, p_config: conf }, a.access_token);
  assert.equal(h.status, 200, JSON.stringify(h.body));
  assert.deepEqual((await adminGet(`devices?id=eq.${devA}&select=config`)).body[0].config, conf);
  assert.equal((await hb(a)).status, 200);
  assert.deepEqual((await adminGet(`devices?id=eq.${devA}&select=config`)).body[0].config, conf);
  // el admin no puede escribir config
  const up = await http(`/rest/v1/devices?id=eq.${devA}`, { method: 'PATCH', token: admin.access_token, body: { config: { zoom: 1 } }, headers: rep });
  assert.ok(up.status >= 400, 'config no debe poder cambiarse');
  // el admin inserta set_config con payload y el turnero lo recibe
  const payload = { zoom: 150, pin: '4321' };
  const c = await http('/rest/v1/commands', { method: 'POST', token: admin.access_token, body: { device_id: devA, type: 'set_config', payload }, headers: rep });
  assert.equal(c.status, 201, JSON.stringify(c.body));
  const id = c.body[0].id;
  const h2 = await hb(a);
  assert.deepEqual(h2.body.commands, [{ id, type: 'set_config', payload }]);
  // tras el resultado el payload queda null
  await rpc('device_command_result', { p_id: id, p_ok: true, p_result: 'configuración aplicada' }, a.access_token);
  const st = await adminGet(`commands?id=eq.${id}&select=status,payload`);
  assert.equal(st.body[0].status, 'done');
  assert.equal(st.body[0].payload, null);
});
