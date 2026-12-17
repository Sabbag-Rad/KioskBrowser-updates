'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { RemoteAgent, loadRemoteConfig, REVOKED_MS, HEARTBEAT_MS } =require('../main/remote');

const URL_ = 'https://x.supabase.test';

/** fetch falso: `routes` = { ruta: (body, headers, n) => { status, json } | [respuestas en orden] }. Guarda todas las llamadas. */
function fakeFetch(routes) {
  const calls = [];
  const counts = {};
  const fn = async (url, opts) => {
    const route = url.slice(URL_.length);
    const body = JSON.parse(opts.body);
    calls.push({ route, body, headers: opts.headers });
    counts[route] = (counts[route] ?? 0) + 1;
    let h = routes[route];
    if (Array.isArray(h)) h = h[Math.min(counts[route], h.length) - 1];
    const r = typeof h === 'function' ? await h(body, opts.headers) : h;
    if (r instanceof Error) throw r;
    const status = r.status ?? 200;
    return { ok: status < 400, status, text: async () => JSON.stringify(r.json ?? null) };
  };
  fn.calls = calls;
  fn.route = (r) => calls.filter((c) => c.route === r);
  return fn;
}

const AUTH = (n) => ({ json: { access_token: `AT${n}`, refresh_token: `RT${n}`, expires_in: 3600 } });
const REFRESH = '/auth/v1/token?grant_type=refresh_token';
const RPC = (n) => `/rest/v1/rpc/${n}`;
const HB = (extra = {}) => ({ json: { status: 'approved', enabled: true, commands: [], ...extra } });

function setup(routes, over = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kb-rem-'));
  const store = { deviceId: 'K1', sede: 'Norte', targetUrl: 'https://turnero.test/app?token=zzz', remoteEnabled: true, ...over.config };
  const config = { get: (k) => store[k], set: (p) => { Object.assign(store, p); return true; } };
  const logs = [];
  const timers = [];
  const kiosk = {
    ov: { mode: 'none' }, state: 'Funcionando', panelWc: null, rendererGone: false, pageError: false, disabledCalls: [],
    openPanel() { this.panelWc = {}; this.opened = (this.opened ?? 0) + 1; },
    closePanel() { this.panelWc = null; this.closed = true; },
    loadTarget() { this.loads = (this.loads ?? 0) + 1; },
    recoverNavigation() { this.recovers = (this.recovers ?? 0) + 1; },
    isSetup() { return this.ov.mode === 'setup'; },
    setDisabled(on) { this.disabledCalls.push(on); },
    ...over.kiosk,
  };
  const fetch = fakeFetch(routes);
  let t = 1_000_000;
  const events = [];
  const agent = new RemoteAgent({
    url: URL_, anonKey: 'ANON', fetch, config, kiosk, dir, startedAt: t - 5000, log: (...a) => logs.push(a),
    setTimeout: (fn, ms) => { const x = { fn, ms }; timers.push(x); return x; }, clearTimeout: (x) => { if (x) x.cancelled = true; },
    now: () => t, errorsLoad: () => over.errors ?? [], buildReport: async () => 'REPORTE', netState: () => over.net ?? { name: 'ONLINE', label: 'Conectado' },
    deviceInfo: { version: '1.0.2', os: 'Ubuntu', model: 'PC' }, restart: () => events.push('exit'), ...over.deps,
  });
  const advance = (ms) => { t += ms; };
  const pending = () => timers.filter((x) => !x.cancelled && !x.done);
  /** Ejecuta el siguiente temporizador pendiente. */
  const step = async () => { const x = pending()[0]; x.done = true; await x.fn(); return x; };
  return { agent, fetch, store, logs, kiosk, dir, advance, step, pending, events };
}

const happy = () => ({
  '/auth/v1/signup': AUTH(1),
  [REFRESH]: AUTH(2),
  [RPC('device_register')]: { json: { device_id: 'uuid-1', status: 'pending', enabled: true } },
  [RPC('device_heartbeat')]: HB(),
  [RPC('device_command_result')]: { json: null },
  [RPC('device_upload_report')]: { json: null },
});

test('signup → register → heartbeat, con latido cada 5 s', async () => {
  const s = setup(happy());
  s.agent.start();
  const x = await s.step();
  assert.equal(x.ms, 0);
  assert.deepEqual(s.fetch.calls.map((c) => c.route), ['/auth/v1/signup', RPC('device_register'), RPC('device_heartbeat')]);
  const reg = s.fetch.route(RPC('device_register'))[0];
  assert.deepEqual(reg.body, { p_kiosk_id: 'K1', p_platform: 'ubuntu', p_sede: 'Norte', p_app_version: '1.0.2' });
  assert.equal(reg.headers.Authorization, 'Bearer AT1');
  assert.equal(reg.headers.apikey, 'ANON');
  const hb = s.fetch.route(RPC('device_heartbeat'))[0].body;
  assert.equal(hb.p_screen, 'turnero');
  assert.equal(hb.p_info.url_host, 'turnero.test');
  assert.equal(hb.p_info.version, '1.0.2');
  assert.ok(!JSON.stringify(hb).includes('zzz')); // sin parámetros de la URL
  assert.equal(s.pending()[0].ms, 5000);
  const file = path.join(s.dir, 'remote.json');
  assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')), { refresh_token: 'RT1', device_id: 'uuid-1' });
  if (process.platform !== 'win32') assert.equal(fs.statSync(file).mode & 0o777, 0o600);
  assert.equal(s.agent.status().state, 'conectada');
  // segundo latido: no vuelve a registrar
  await s.step();
  assert.equal(s.fetch.route(RPC('device_register')).length, 1);
  assert.equal(s.fetch.route(RPC('device_heartbeat')).length, 2);
});

test('con token guardado: refresh y se guarda el token nuevo', async () => {
  const s = setup(happy());
  fs.writeFileSync(path.join(s.dir, 'remote.json'), JSON.stringify({ refresh_token: 'RT0', device_id: 'uuid-1' }));
  s.agent.start();
  await s.step();
  assert.equal(s.fetch.route('/auth/v1/signup').length, 0);
  assert.deepEqual(s.fetch.route(REFRESH)[0].body, { refresh_token: 'RT0' });
  assert.equal(JSON.parse(fs.readFileSync(path.join(s.dir, 'remote.json'), 'utf8')).refresh_token, 'RT2');
});

test('401 → refresh y reintento; y renueva antes de caducar', async () => {
  const routes = happy();
  routes[RPC('device_heartbeat')] = [{ status: 401, json: { message: 'JWT expired' } }, HB()];
  const s = setup(routes);
  s.agent.start();
  await s.step();
  assert.equal(s.fetch.route(RPC('device_heartbeat')).length, 2);
  assert.equal(s.fetch.route(REFRESH).length, 1);
  assert.equal(s.fetch.route(RPC('device_heartbeat'))[1].headers.Authorization, 'Bearer AT2');
  assert.equal(s.agent.status().state, 'conectada');
  s.advance(3600 * 1000); // caduca el access_token
  await s.step();
  assert.equal(s.fetch.route(REFRESH).length, 2);
});

test('refresh inválido → signup nuevo', async () => {
  const routes = happy();
  routes[REFRESH] = { status: 400, json: { error_description: 'Invalid Refresh Token' } };
  const s = setup(routes);
  fs.writeFileSync(path.join(s.dir, 'remote.json'), JSON.stringify({ refresh_token: 'RT0', device_id: 'viejo' }));
  s.agent.start();
  await s.step();
  assert.equal(s.fetch.route('/auth/v1/signup').length, 1);
  assert.equal(s.fetch.route(RPC('device_register')).length, 1);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(s.dir, 'remote.json'), 'utf8')), { refresh_token: 'RT1', device_id: 'uuid-1' });
});

test('KIOSK_ID_EN_USO se registra una sola vez, reintenta cada 15 s y no bloquea', async () => {
  const routes = happy();
  routes[RPC('device_register')] = { status: 400, json: { message: 'KIOSK_ID_EN_USO', code: 'P0001' } };
  const s = setup(routes);
  s.agent.start();
  await s.step();
  assert.equal(s.pending()[0].ms, 15000);
  await s.step();
  await s.step();
  assert.equal(s.fetch.route(RPC('device_register')).length, 3);
  const remote = s.logs.filter((l) => l[0] === 'REMOTE');
  assert.equal(remote.length, 1);
  assert.equal(remote[0][1], 'WARNING');
  assert.match(remote[0][2], /ya está registrado por otro equipo/);
  assert.equal(s.agent.status().state, 'sin_conexion');
  assert.equal(s.fetch.route(RPC('device_heartbeat')).length, 0);
  s.advance(11 * 60_000); // pasados 10 min vuelve a registrarse
  await s.step();
  assert.equal(s.logs.filter((l) => l[0] === 'REMOTE').length, 2);
});

test('los errores de red se registran como mucho una vez cada 10 min', async () => {
  const routes = happy();
  routes['/auth/v1/signup'] = new TypeError('fetch failed');
  const s = setup(routes);
  s.agent.start();
  for (let i = 0; i < 5; i++) await s.step();
  assert.equal(s.logs.length, 1);
  assert.equal(s.pending()[0].ms, 15000);
});

test('screen según el estado del kiosko', () => {
  const mk = (kiosk, over = {}) => setup(happy(), { kiosk, ...over }).agent.screen();
  assert.equal(mk({ ov: { mode: 'setup' } }), 'configuracion_inicial');
  assert.equal(mk({ ov: { mode: 'setup' } }, { config: { remoteEnabled: false } }), 'configuracion_inicial');
  assert.equal(mk({}, { config: { remoteEnabled: false } }), 'deshabilitado');
  assert.equal(mk({ panelWc: {} }, { config: { remoteEnabled: false } }), 'deshabilitado');
  assert.equal(mk({ panelWc: {}, rendererGone: true }), 'menu');
  assert.equal(mk({ rendererGone: true }), 'recuperacion');
  assert.equal(mk({ pageError: true }), 'error');
  assert.equal(mk({}, { net: { name: 'NO_NETWORK', label: 'Sin red' } }), 'error');
  assert.equal(mk({ state: 'Cargando página' }), 'cargando');
  assert.equal(mk({}), 'turnero');
});

test('info: sin parámetros de URL, último error y errores de 24 h', () => {
  const now = 1_000_000;
  const errors = [{ time: now - 1000, category: 'HTTP', description: 'x'.repeat(300) }, { time: now - 90_000_000, category: 'NETWORK', description: 'viejo' }];
  const i = setup(happy(), { errors }).agent.info();
  assert.equal(i.url_host, 'turnero.test');
  assert.equal(i.errors_24h, 1);
  assert.equal(i.last_error.category, 'HTTP');
  assert.equal(i.last_error.message.length, 200);
  assert.equal(i.uptime_s, 5);
});

function withCommands(list, over) {
  const routes = happy();
  routes[RPC('device_heartbeat')] = [HB({ commands: list }), HB()];
  return setup(routes, over);
}
const results = (s) => s.fetch.route(RPC('device_command_result')).map((c) => c.body);

test('órdenes: abrir menú, volver, recargar', async () => {
  const s = withCommands([{ id: 1, type: 'open_menu' }, { id: 2, type: 'open_menu' }, { id: 3, type: 'back_to_kiosk' }, { id: 4, type: 'back_to_kiosk' }, { id: 5, type: 'reload' }]);
  s.agent.start();
  await s.step();
  assert.equal(s.kiosk.opened, 1);
  assert.ok(s.kiosk.closed);
  assert.equal(s.kiosk.loads, 1);
  assert.deepEqual(results(s).map((r) => [r.p_id, r.p_ok, r.p_result]), [
    [1, true, 'menú abierto'], [2, true, 'ya estaba abierto'], [3, true, 'vuelto al turnero'], [4, true, 'el menú no estaba abierto'], [5, true, 'turnero recargado'],
  ]);
});

test('reload con el motor caído recupera la navegación; en configuración inicial falla', async () => {
  const a = withCommands([{ id: 1, type: 'reload' }], { kiosk: { rendererGone: true } });
  a.agent.start();
  await a.step();
  assert.equal(a.kiosk.recovers, 1);
  assert.equal(a.kiosk.loads, undefined);
  const b = withCommands([{ id: 1, type: 'reload' }], { kiosk: { ov: { mode: 'setup' } } });
  b.agent.start();
  await b.step();
  assert.equal(results(b)[0].p_ok, false);
});

test('orden desconocida → failed', async () => {
  const s = withCommands([{ id: 9, type: 'formatear' }]);
  s.agent.start();
  await s.step();
  assert.deepEqual(results(s)[0], { p_id: 9, p_ok: false, p_result: 'orden no soportada' });
});

test('restart envía el resultado antes de salir', async () => {
  const s = withCommands([{ id: 7, type: 'restart' }]);
  const order = [];
  const origRpc = s.agent.rpc.bind(s.agent);
  s.agent.rpc = async (n, b, r) => { const out = await origRpc(n, b, r); if (n === 'device_command_result') order.push('resultado'); return out; };
  s.agent.d.restart = () => order.push('salir');
  s.agent.start();
  await s.step();
  assert.deepEqual(order, ['resultado', 'salir']);
  assert.equal(results(s)[0].p_ok, true);
});

test('error_report sube el reporte y luego envía el resultado', async () => {
  const s = withCommands([{ id: 5, type: 'error_report' }]);
  s.agent.start();
  await s.step();
  const calls = s.fetch.calls.map((c) => c.route);
  assert.ok(calls.indexOf(RPC('device_upload_report')) < calls.indexOf(RPC('device_command_result')));
  assert.deepEqual(s.fetch.route(RPC('device_upload_report'))[0].body, { p_command_id: 5, p_content: 'REPORTE' });
  assert.equal(results(s)[0].p_ok, true);
});

test('error_report: si falla la subida, el resultado es failed', async () => {
  const routes = happy();
  routes[RPC('device_heartbeat')] = HB({ commands: [{ id: 5, type: 'error_report' }] });
  routes[RPC('device_upload_report')] = { status: 400, json: { message: 'ORDEN_INVALIDA' } };
  const s = setup(routes);
  s.agent.start();
  await s.step();
  assert.equal(results(s)[0].p_ok, false);
});

test('enabled = false → «Fuera de servicio» y se guarda; true lo quita', async () => {
  const routes = happy();
  routes[RPC('device_heartbeat')] = [HB({ enabled: false }), HB({ enabled: true })];
  const s = setup(routes);
  s.agent.start();
  await s.step();
  assert.equal(s.kiosk.disabledCalls.at(-1), true);
  assert.equal(s.store.remoteEnabled, false);
  assert.equal(s.agent.screen(), 'deshabilitado');
  await s.step();
  assert.equal(s.store.remoteEnabled, true);
  assert.equal(s.kiosk.disabledCalls.at(-1), false);
  assert.equal(s.agent.screen(), 'turnero');
});

test('el último enabled guardado se respeta al arrancar sin red', () => {
  const s = setup(happy(), { config: { remoteEnabled: false } });
  assert.equal(s.agent.status().enabled, false);
  assert.equal(s.agent.screen(), 'deshabilitado');
});

test('sin URL configurada no hace nada', async () => {
  const s = setup(happy(), { deps: { url: '', anonKey: '' } });
  s.agent.start();
  assert.equal(s.pending().length, 0);
  assert.equal(s.fetch.calls.length, 0);
  assert.equal(s.agent.status().state, 'no_configurada');
  assert.equal(s.agent.status().configured, false);
});

test('revoked sigue latiendo a REVOKED_MS, ignora órdenes y retoma al volver a approved', async () => {
  const routes = happy();
  routes[RPC('device_heartbeat')] = [
    HB({ status: 'revoked', commands: [{ id: 'c1', type: 'reload' }] }),
    HB({ status: 'revoked' }),
    HB({ status: 'approved', commands: [{ id: 'c2', type: 'reload' }] }),
  ];
  const s = setup(routes);
  s.agent.start();
  await s.step();
  assert.equal(s.agent.status().state, 'revocada');
  assert.equal(s.pending()[0].ms, REVOKED_MS);
  assert.equal(s.kiosk.loads, undefined); // la orden se ignora
  assert.equal(s.fetch.route(RPC('device_command_result')).length, 0);
  assert.ok(s.logs.some((l) => l[2].includes('quitado del panel')));
  // onConfigChanged ya no se bloquea: vuelve a registrar enseguida
  s.agent.onConfigChanged();
  assert.equal(s.pending()[0].ms, 0);
  await s.step();
  assert.equal(s.pending()[0].ms, REVOKED_MS);
  // el servidor lo vuelve a aprobar: HEARTBEAT_MS y órdenes otra vez
  await s.step();
  assert.equal(s.agent.status().state, 'conectada');
  assert.equal(s.pending()[0].ms, HEARTBEAT_MS);
  assert.equal(s.kiosk.loads, 1);
  assert.ok(s.logs.some((l) => l[1] === 'INFO' && l[2].includes('se volvió a agregar')));
});

test('sin ID de kiosko no registra; al ponerlo, onConfigChanged lo registra enseguida', async () => {
  const s = setup(happy(), { config: { deviceId: '' } });
  s.agent.start();
  await s.step();
  assert.equal(s.fetch.calls.length, 0);
  s.store.deviceId = 'K9';
  s.agent.onConfigChanged();
  assert.equal(s.pending()[0].ms, 0);
  await s.step();
  assert.equal(s.fetch.route(RPC('device_register'))[0].body.p_kiosk_id, 'K9');
});

test('cambiar sede o ID vuelve a registrar', async () => {
  const s = setup(happy());
  s.agent.start();
  await s.step();
  s.store.sede = 'Sur';
  await s.step();
  assert.equal(s.fetch.route(RPC('device_register')).length, 2);
  assert.equal(s.fetch.route(RPC('device_register'))[1].body.p_sede, 'Sur');
});

test('los tokens nunca aparecen en los registros ni en el estado', async () => {
  const routes = happy();
  routes[RPC('device_heartbeat')] = { status: 500, json: { message: 'fallo con AT1 y RT1 dentro' } };
  const s = setup(routes);
  s.agent.start();
  await s.step();
  const text = JSON.stringify([s.logs, s.agent.status()]);
  assert.ok(s.logs.length > 0);
  assert.ok(!/AT1|RT1|ANON/.test(text), text);
});

test('loadRemoteConfig: vacía, https, y variables de entorno solo sin empaquetar', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kb-rc-'));
  const file = path.join(dir, 'rc.json');
  assert.equal(loadRemoteConfig({ packaged: false, env: {}, file }), null);
  fs.writeFileSync(file, JSON.stringify({ supabaseUrl: '', supabaseAnonKey: '' }));
  assert.equal(loadRemoteConfig({ packaged: true, env: {}, file }), null);
  fs.writeFileSync(file, JSON.stringify({ supabaseUrl: 'https://a.supabase.co/', supabaseAnonKey: 'k' }));
  assert.deepEqual(loadRemoteConfig({ packaged: true, env: {}, file }), { url: 'https://a.supabase.co', anonKey: 'k' });
  fs.writeFileSync(file, JSON.stringify({ supabaseUrl: 'http://evil.test', supabaseAnonKey: 'k' }));
  assert.equal(loadRemoteConfig({ packaged: true, env: {}, file }), null);
  const env = { KB_SUPABASE_URL: 'http://127.0.0.1:54321', KB_SUPABASE_ANON_KEY: 'local' };
  assert.deepEqual(loadRemoteConfig({ packaged: false, env, file }), { url: 'http://127.0.0.1:54321', anonKey: 'local' });
  assert.equal(loadRemoteConfig({ packaged: true, env, file }), null); // empaquetada ignora el entorno
  assert.equal(loadRemoteConfig({ packaged: false, env: { ...env, KB_SUPABASE_URL: 'http://otro.test' }, file }), null);
  assert.ok(loadRemoteConfig({ packaged: false, env: { ...env, KB_SUPABASE_URL: 'http://localhost:54321' }, file }));
});

test('pending sigue enviando latidos y se muestra como pendiente', async () => {
  const routes = happy();
  routes[RPC('device_heartbeat')] = HB({ status: 'pending' });
  const s = setup(routes);
  s.agent.start();
  await s.step();
  assert.equal(s.agent.status().state, 'pendiente');
  assert.equal(s.pending()[0].ms, 5000);
});

test('set_config aplica con lo actual completado, pin con confirmación, y responde ok', async () => {
  const llamadas = [];
  const deps = {
    currentConfig: () => ({ targetUrl: 'https://t.test', zoom: 100, qaMode: false, pinIsDefault: true }),
    applySettings: async (a, o) => { llamadas.push([a, o]); return { ok: true }; },
  };
  const s = withCommands([{ id: 3, type: 'set_config', payload: { zoom: 125, pin: '9876' } }], { deps });
  s.agent.start();
  await s.step();
  assert.deepEqual(llamadas, [[{ targetUrl: 'https://t.test', zoom: 125, qaMode: false, pin: '9876', pinConfirm: '9876' }, { fromRemote: true }]]);
  assert.deepEqual(results(s)[0], { p_id: 3, p_ok: true, p_result: 'configuración aplicada' });
});

test('set_config: error de validación → failed con el texto; en configuración inicial falla', async () => {
  const deps = {
    currentConfig: () => ({}),
    applySettings: async () => ({ ok: false, errors: { zoom: 'Zoom no válido', keys: 'Tecla mala' } }),
  };
  const a = withCommands([{ id: 1, type: 'set_config', payload: { zoom: 1 } }], { deps });
  a.agent.start();
  await a.step();
  assert.deepEqual(results(a)[0], { p_id: 1, p_ok: false, p_result: 'Zoom no válido; Tecla mala' });
  const b = withCommands([{ id: 1, type: 'set_config', payload: {} }], { deps, kiosk: { ov: { mode: 'setup' } } });
  b.agent.start();
  await b.step();
  assert.deepEqual(results(b)[0], { p_id: 1, p_ok: false, p_result: 'configuración inicial pendiente' });
});

test('p_config va en el heartbeat y el payload (PIN) no aparece en los registros', async () => {
  const deps = { currentConfig: () => ({ zoom: 100 }), applySettings: async () => { throw new Error('fallo interno'); } };
  const s = withCommands([{ id: 4, type: 'set_config', payload: { pin: 'PIN-SECRETO' } }], { deps });
  s.agent.start();
  await s.step();
  assert.deepEqual(s.fetch.route(RPC('device_heartbeat'))[0].body.p_config, { zoom: 100 });
  assert.equal(results(s)[0].p_ok, false);
  assert.ok(!JSON.stringify(s.logs).includes('PIN-SECRETO'));
  assert.ok(!JSON.stringify(results(s)).includes('PIN-SECRETO'));
});
