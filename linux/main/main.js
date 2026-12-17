'use strict';
/*
 * KioskBrowser para Ubuntu: arranque, ciclo de vida e IPC del panel. La lógica pura vive en config.js,
 * errorlog.js, updates.js, monitor.js, connectivity.js y diagnostics.js (probadas con node --test).
 */
const dns = require('node:dns');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { app, ipcMain, session, nativeTheme, clipboard, powerSaveBlocker, Menu, screen } = require('electron');
const IN_KIOSK_SESSION = process.env.XDG_CURRENT_DESKTOP === 'KioskBrowser'; // lo fija system/session.sh

const cfg = require('./config');
const {
  ErrorLog, CATEGORY, SEVERITY, MAX_RECORDS_OPTIONS, RETENTION_OPTIONS, MAX_BYTES, shortUrl, filterEntries, activeFilterCount, localDay, detailText,
} = require('./errorlog');
const U = require('./updates');
const monitor = require('./monitor');
const conn = require('./connectivity');
const D = require('./diagnostics');
const { applyOrientation } = require('./display');
const { Kiosk } = require('./windows');
const { RemoteAgent, loadRemoteConfig } = require('./remote');

/** Código con el que la app pide a la sesión (session.sh) terminar en vez de relanzarla. */
const SESSION_EXIT_CODE = 42;
const startedAt = Date.now();

// Sin llavero: en una sesión con autologin el llavero de GNOME quedaría bloqueado y pediría contraseña.
app.commandLine.appendSwitch('password-store', 'basic');
// Sin pellizco ni deslizar para ir atrás/adelante en el turnero.
app.commandLine.appendSwitch('disable-pinch');
app.commandLine.appendSwitch('disable-features', 'OverscrollHistoryNavigation,TouchpadOverscrollHistoryNavigation');
if (!app.isPackaged && process.env.KIOSK_USER_DATA) app.setPath('userData', process.env.KIOSK_USER_DATA); // pruebas

if (!app.requestSingleInstanceLock()) app.exit(0);

const root = path.join(__dirname, '..');
const monitorJsPath = app.isPackaged
  ? path.join(process.resourcesPath, 'kiosk_monitor.js')
  : path.join(root, '..', 'app', 'src', 'main', 'assets', 'kiosk_monitor.js');

let config;
let errors;
let kiosk;
let updates;
let remote;
let monitorJs = '';
let deviceName = '';
let installing = false;
let installStartedAt = 0;
const pinGuard = new cfg.PinGuard();

const log = (...a) => errors?.log(...a);
const pathSize = (p) => {
  try {
    const st = fs.statSync(p);
    return st.isDirectory() ? monitor.dirSize(p) : st.size;
  } catch { return 0; }
};
const osName = () => (/^PRETTY_NAME="?([^"\n]+)"?/m.exec(fs.readFileSync('/etc/os-release', 'utf8')) ?? [])[1] ?? `${os.type()} ${os.release()}`;

// ---------------------------------------------------------------- IPC

/**
 * Registra un canal del panel. Solo responde a las ventanas locales de la app (panel u overlay según `from`),
 * y los canales protegidos exigen que el PIN se haya escrito en esta visita al panel (o modo mantenimiento).
 * Cada manejador valida tipo y rango de sus argumentos.
 */
function register(channel, fn, { from = 'panel', protectedChannel = true } = {}) {
  ipcMain.handle(channel, async (event, arg) => {
    const id = event.sender.id;
    const okSender =
      (from === 'panel' && kiosk.panelWc?.id === id) ||
      (from === 'overlay' && kiosk.overlayWc?.id === id);
    if (!okSender || !event.senderFrame?.url.startsWith('file://')) throw new Error('Origen no permitido');
    if (protectedChannel && !kiosk.panelState?.unlocked) throw new Error('Acceso protegido');
    try {
      return await fn(arg ?? {}, event);
    } catch (e) {
      log('CRASH', 'ERROR', `Error en el panel (${channel}): ${e.message}`, '', '', String(e.stack ?? e));
      return { error: e.message };
    }
  });
}

const isStr = (v, max = 1000) => typeof v === 'string' && v.length <= max;

/** Comprueba el PIN con espera creciente tras fallos. */
async function checkPin(pin) {
  if (!isStr(pin, 64) || !pin) return { ok: false };
  const wait = pinGuard.waitMs();
  if (wait > 0) return { ok: false, waitMs: wait };
  const ok = await cfg.verifyPin(pin, config.get('pinRecord'));
  if (!ok) { pinGuard.fail(); return { ok: false, waitMs: pinGuard.waitMs() }; }
  pinGuard.success();
  return { ok: true };
}

const levelOf = (l) => ({ name: l.name, label: l.label });

function networkInfo() {
  const iface = conn.activeInterface();
  const last = conn.getLastServerCheck();
  return {
    state: { name: conn.state().name, label: conn.state().label },
    transport: iface?.transport ?? null,
    iface: iface?.name ?? null,
    address: iface?.address ?? '',
    server: last ? { status: last.status.name, label: last.status.label, detail: last.detail, time: last.time } : null,
  };
}

async function snapshot() {
  return monitor.capture({
    appVersion: app.getVersion(), startedAt, dataPath: app.getPath('userData'), cachePath: app.getPath('sessionData'),
    engine: `Electron ${process.versions.electron} · Chromium ${process.versions.chrome}`,
  });
}

function updateInfo() {
  const latest = updates.latest;
  const status = U.readStatus();
  if (status?.result === 'error' && status.time !== config.get('updateStatusSeen')) {
    config.set({ updateStatusSeen: status.time });
    log('UPDATE', 'ERROR', `La instalación de la actualización ${status.version} falló`, '', '', status.message);
  }
  const requestPending = fs.existsSync(path.join(U.UPDATES_DIR, 'request'));
  if (installing && !requestPending && status && Date.parse(status.time) >= installStartedAt - 2000) installing = false;
  return {
    installed: updates.installedVersion(),
    latest: latest ? { version: latest.version, title: latest.title, notes: latest.notes, publishedAt: latest.publishedAt, size: latest.deb.size } : null,
    newer: !!updates.updateAvailable(),
    lastError: updates.lastError,
    lastCheckAt: updates.lastCheckAt,
    checking: updates.checking,
    status,
    requestPending,
    installing,
    supported: updates.d.arch !== null,
  };
}

async function diagnose() {
  const target = cfg.normalizeUrl(config.get('targetUrl'));
  const iface = conn.activeInterface();
  const lines = [];
  const add = (ok, name, value) => lines.push({ ok, name, value });
  add(!!target, 'URL configurada', target ? new URL(target).host : 'no válida');
  add(!!iface, 'Red', iface ? iface.transport : 'sin red');
  add(conn.state() === conn.State.ONLINE, 'Internet', conn.state().label);
  if (target && iface) {
    const host = new URL(target).hostname;
    const addr = await dns.promises.lookup(host).then((r) => r.address, () => null);
    add(!!addr, `DNS (${host})`, addr ?? 'no se pudo resolver');
    if (addr) {
      const s = await conn.probeServer(target);
      add(s.status === conn.Server.OK, 'Servidor del turnero', `${s.status.label} (${s.detail})`);
    }
  }
  add(true, 'Motor de la página', `Electron ${process.versions.electron} · Chromium ${process.versions.chrome}`);
  add(kiosk.state !== 'Motor caído · esperando recuperación' && kiosk.state !== 'La página no cargó', 'Navegador', kiosk.state);
  const snap = await snapshot();
  add(snap.storageFree >= monitor.LOW_STORAGE_BYTES, 'Almacenamiento', `${D.formatBytes(snap.storageFree)} libres`);
  let canWrite = true;
  try { fs.accessSync(app.getPath('userData'), fs.constants.W_OK); } catch { canWrite = false; }
  add(canWrite, 'Registro de errores', canWrite ? 'escritura correcta' : 'sin permiso de escritura');
  const dayAgo = Date.now() - 86_400_000;
  const critical = errors.load().filter((e) => e.severity === 'CRITICAL' && e.time >= dayAgo).length;
  add(critical === 0, 'Errores críticos (24 h)', String(critical));
  return lines;
}

/** Datos del diagnóstico con los registros que cumplan `pick`. */
async function makeReport(pick) {
  const all = errors.load();
  return {
    generatedAt: Date.now(), device: await snapshot(), connectivity: conn.state(), transport: conn.transport(),
    serverCheck: conn.getLastServerCheck(), targetUrl: config.get('targetUrl'), browserState: kiosk.state,
    lastEngineError: all.find((e) => D.ENGINE_CATEGORIES.has(e.category)) ?? null, selected: all.filter(pick),
  };
}

/** Texto del reporte de fallas para la administración remota: todas las secciones y los errores de las últimas 24 h. */
async function buildReportText() {
  const dayAgo = Date.now() - 86_400_000;
  return D.toTxt(await makeReport((e) => e.time >= dayAgo), new Set(D.SECTION_KEYS));
}

/** Valida y aplica los ajustes (panel local o remoto). `fromRemote`: sin menú abierto, se aplica al momento. */
async function applySettings(a, { fromRemote = false } = {}) {
  const r = cfg.validateSettings(a);
  if (!r.ok) return { ok: false, errors: r.errors };
  const v = r.value;
  const patch = {
    targetUrl: v.targetUrl, sede: v.sede, deviceId: v.deviceId, customParams: v.customParams, settingsKey: v.settingsKey,
    exitKey: v.exitKey, showProgress: v.showProgress, orientation: v.orientation, theme: v.theme, zoom: v.zoom,
  };
  if (v.pin) patch.pinRecord = await cfg.hashPin(v.pin);
  const orientationChanged = v.orientation !== config.get('orientation');
  if (!config.set(patch)) return { ok: false, errors: { general: 'No se pudo guardar la configuración en el disco' } };
  nativeTheme.themeSource = v.theme;
  if (orientationChanged && IN_KIOSK_SESSION) {
    // Sin gestor de ventanas, una ventana a pantalla completa no se redimensiona al girar: se reinicia la app
    // (la sesión la relanza en 2 s) y arranca ya girada.
    log('STARTUP', 'WARNING', 'Orientación cambiada: se reinicia la app para aplicarla');
    setTimeout(() => app.exit(0), 1500);
  } else if (orientationChanged) applyOrientation(v.orientation);
  kiosk.applyZoom();
  remote?.onConfigChanged();
  if (typeof a?.qaMode === 'boolean' && fromRemote) config.set({ qaMode: a.qaMode }); // modo mantenimiento (solo remoto)
  if (kiosk.panelWc || !fromRemote) kiosk.panelState.saved = true; // al volver al turnero se aplica (como RESULT_OK en Android)
  else kiosk.onSettingsApplied();
  return { ok: true, pinIsDefault: config.pinIsDefault };
}

/** Config actual que se informa al panel remoto. NUNCA incluye el PIN (pinRecord). */
function currentConfig() {
  const g = (k) => config.get(k);
  return {
    targetUrl: g('targetUrl'), sede: g('sede'), deviceId: g('deviceId'), customParams: g('customParams'),
    settingsKey: g('settingsKey'), exitKey: g('exitKey'), showProgress: g('showProgress'),
    orientation: g('orientation'), theme: g('theme'), zoom: g('zoom'), qaMode: g('qaMode'), pinIsDefault: config.pinIsDefault,
  };
}

function registerIpc() {
  // --- panel: contexto, PIN y navegación
  register('panel:context', () => ({
    view: kiosk.panelState.startAtPin ? 'pin' : 'home', intent: kiosk.panelState.intent, unlocked: kiosk.panelState.unlocked,
    version: app.getVersion(),
  }), { protectedChannel: false });
  register('panel:close', () => { kiosk.closePanel(); return { ok: true }; }, { protectedChannel: false });
  register('pin:verify', async ({ pin }) => {
    const r = await checkPin(pin);
    if (!r.ok) return r;
    kiosk.panelState.unlocked = true;
    if (kiosk.panelState.intent === 'recover') {
      kiosk.recoverNavigation();
      kiosk.closePanel();
      return { ok: true, closed: true };
    }
    return { ok: true };
  }, { protectedChannel: false });

  // --- inicio, seguridad e información (sin PIN, como en Android)
  register('home:get', () => {
    const c = config;
    let host = c.get('targetUrl');
    try { host = new URL(c.get('targetUrl')).host; } catch { /* URL guardada rara */ }
    return {
      host, sede: c.get('sede'), deviceId: c.get('deviceId'), qaMode: c.get('qaMode'),
      update: updates.updateAvailable()?.version ?? null, installed: updates.installedVersion(),
      checked: !!updates.latest, unlocked: !!kiosk.panelState.unlocked,
    };
  }, { protectedChannel: false });
  register('updates:refresh', async () => {
    await new Promise((res) => updates.checkIfStale(res));
    return { update: updates.updateAvailable()?.version ?? null, installed: updates.installedVersion(), checked: !!updates.latest };
  }, { protectedChannel: false });
  register('security:get', () => ({
    qaMode: config.get('qaMode'), pinIsDefault: config.pinIsDefault, settingsKey: config.get('settingsKey'), exitKey: config.get('exitKey'),
  }), { protectedChannel: false });
  register('info:get', () => ({
    version: app.getVersion(), os: osName(), kernel: os.release(), arch: os.arch(), device: deviceName,
    engine: `Electron ${process.versions.electron} · Chromium ${process.versions.chrome}`,
  }), { protectedChannel: false });

  // --- configuración
  register('settings:get', () => ({
    targetUrl: config.get('targetUrl'), sede: config.get('sede'), deviceId: config.get('deviceId'), customParams: config.get('customParams'),
    settingsKey: config.get('settingsKey'), exitKey: config.get('exitKey'), showProgress: config.get('showProgress'),
    orientation: config.get('orientation'), theme: config.get('theme'), zoom: config.get('zoom'), pinIsDefault: config.pinIsDefault,
  }));
  register('settings:preview', (a) => {
    const url = cfg.normalizeUrl(isStr(a.targetUrl, 2000) ? a.targetUrl : '');
    if (!url) return { url: null };
    return { url: cfg.buildUrl(url, cfg.buildParams(isStr(a.sede, 200) ? a.sede : '', isStr(a.deviceId, 200) ? a.deviceId : '', isStr(a.customParams, 4000) ? a.customParams : '')) };
  });
  register('settings:save', (a) => applySettings(a));
  register('settings:theme', ({ theme }) => {
    if (!cfg.THEMES.includes(theme)) return { ok: false };
    config.set({ theme });
    nativeTheme.themeSource = theme;
    return { ok: true };
  });
  register('keys:fromEvent', (e) => {
    const ev = { key: e.key, ctrlKey: e.ctrlKey === true, altKey: e.altKey === true, shiftKey: e.shiftKey === true, metaKey: e.metaKey === true };
    return { accelerator: isStr(e.key, 20) ? cfg.eventToAccelerator(ev) : null };
  });

  // --- mantenimiento
  register('maintenance:get', async () => {
    const ses = session.defaultSession;
    const data = app.getPath('userData');
    const sessionData = app.getPath('sessionData');
    const pageData = ['Local Storage', 'IndexedDB', 'Session Storage', 'Cookies', 'Cookies-journal', 'Service Worker', 'WebStorage', 'Network']
      .reduce((s, n) => s + pathSize(path.join(sessionData, n)), 0);
    let free = 0;
    let total = 0;
    try { const st = fs.statfsSync(data); free = st.bavail * st.bsize; total = st.blocks * st.bsize; } catch { /* sin datos */ }
    const stats = errors.stats();
    return {
      qaMode: config.get('qaMode'),
      storage: {
        cache: await ses.getCacheSize().catch(() => null), temp: pathSize(path.join(data, 'exports')), pageData, free, total,
        logs: { count: stats.count, bytes: stats.bytes, max: MAX_BYTES }, low: free < monitor.LOW_STORAGE_BYTES,
      },
      policy: { maxRecords: config.get('logMaxRecords'), retentionDays: config.get('logRetentionDays') },
      options: { maxRecords: MAX_RECORDS_OPTIONS, retentionDays: RETENTION_OPTIONS },
    };
  });
  register('maintenance:setMode', async ({ on, pin }) => {
    if (on === true) {
      const r = await checkPin(pin);
      if (!r.ok) return r;
      config.set({ qaMode: true });
      return { ok: true, qaMode: true };
    }
    config.set({ qaMode: false });
    return { ok: true, qaMode: false };
  });
  register('maintenance:clearCache', async () => {
    // Solo la caché HTTP: no toca cookies, sesiones, localStorage, IndexedDB ni datos de formularios.
    await session.defaultSession.clearCache();
    await session.defaultSession.clearCodeCaches({});
    return { ok: true };
  });
  register('maintenance:clearTemp', () => {
    const dir = path.join(app.getPath('userData'), 'exports');
    const bytes = pathSize(dir);
    fs.rmSync(dir, { recursive: true, force: true });
    return { ok: true, freed: bytes };
  });
  register('maintenance:pruneLogs', () => ({ removed: errors.prune() }));
  register('maintenance:clearLogs', () => { errors.clearAll(); return { ok: true }; });
  register('maintenance:diagnose', () => diagnose());
  register('maintenance:policy', ({ maxRecords, retentionDays }) => {
    if (!MAX_RECORDS_OPTIONS.includes(maxRecords) || !RETENTION_OPTIONS.includes(retentionDays)) return { ok: false };
    config.set({ logMaxRecords: maxRecords, logRetentionDays: retentionDays });
    return { ok: true };
  });

  // --- centro de errores y exportación de diagnóstico
  register('errors:list', (f) => {
    const asStr = (v, max) => (isStr(v, max) ? v : '');
    const category = asStr(f.category, 30);
    const severity = asStr(f.severity, 30);
    if ((category && !(category in CATEGORY)) || (severity && !(severity in SEVERITY))) return { error: 'Filtro no válido' };
    const from = f.from ? localDay(asStr(f.from, 10), false) : null;
    const to = f.to ? localDay(asStr(f.to, 10), true) : null;
    if ((f.from && from === null) || (f.to && to === null)) return { error: 'Fecha no válida' };
    if (from !== null && to !== null && from > to) return { error: 'La fecha inicial no puede ser posterior a la final' };
    const filter = { from, to, category, severity, query: asStr(f.query, 200) };
    const all = errors.load();
    return {
      total: all.length, critical: all.filter((e) => e.severity === 'CRITICAL').length, warning: all.filter((e) => e.severity === 'WARNING').length,
      last: all[0] ? { time: all[0].time, description: all[0].description } : null,
      active: activeFilterCount(filter),
      entries: filterEntries(all, filter).map((e) => ({ ...e, detail: detailText(e) })),
      categories: CATEGORY, severities: SEVERITY, sections: D.SECTIONS,
    };
  });
  register('errors:delete', ({ ids }) => {
    if (!Array.isArray(ids) || ids.length > 5000 || !ids.every((i) => isStr(i, 64))) return { ok: false };
    errors.remove(ids);
    return { ok: true };
  });
  register('errors:preview', async ({ ids, sections }) => {
    if (!Array.isArray(ids) || ids.length > 5000 || !ids.every((i) => isStr(i, 64))) return { error: 'Selección no válida' };
    if (!Array.isArray(sections) || !sections.every((s) => D.SECTION_KEYS.includes(s))) return { error: 'Secciones no válidas' };
    const set = new Set(ids);
    const report = await makeReport((e) => set.has(e.id));
    kiosk.panelState.report = { report, sections: new Set(sections), content: '' };
    return { summary: D.summary(report, new Set(sections)), usb: D.findUsbDirs(`/media/${os.userInfo().username}`).length > 0 };
  });
  register('errors:export', ({ format }) => {
    const pending = kiosk.panelState.report;
    if (!pending) return { error: 'Primero revisa el resumen' };
    const r = D.writeReport({
      report: pending.report, sections: pending.sections, format,
      usbDirs: D.findUsbDirs(`/media/${os.userInfo().username}`), fallbackDir: app.getPath('userData'),
    });
    pending.content = r.content;
    return { path: r.path, location: r.location };
  });
  register('clipboard:write', () => {
    const content = kiosk.panelState.report?.content;
    if (!content) return { ok: false };
    clipboard.writeText(content);
    return { ok: true };
  });

  // --- monitor y conectividad
  register('monitor:get', async () => {
    const s = await snapshot();
    return {
      device: s,
      levels: {
        ram: levelOf(monitor.ramLevel(s)), storage: levelOf(monitor.storageLevel(s)), battery: levelOf(monitor.batteryLevel(s.battery)),
        batteryTemp: levelOf(monitor.temperatureLevel(s.battery?.tempC ?? null)), cpuTemp: levelOf(monitor.cpuTempLevel(s.thermalC)),
      },
      thresholds: {
        ramWarning: monitor.RAM_WARNING_PCT, ramCritical: monitor.RAM_CRITICAL_PCT, storageWarning: monitor.STORAGE_WARNING_PCT,
        lowStorage: monitor.LOW_STORAGE_BYTES, batteryWarning: monitor.BATTERY_WARNING_PCT, batteryCritical: monitor.BATTERY_CRITICAL_PCT,
        tempWarning: monitor.CPU_TEMP_WARNING_C, tempCritical: monitor.CPU_TEMP_CRITICAL_C,
      },
      network: networkInfo(), browserState: kiosk.state,
    };
  });
  register('connectivity:check', async () => {
    const check = await conn.probeServer(config.get('targetUrl'));
    if (check.status !== conn.Server.OK) await conn.probeInternet();
    return networkInfo();
  });

  // --- actualizaciones
  register('updates:get', () => updateInfo());
  register('updates:check', async () => {
    await new Promise((res) => updates.check(res));
    return updateInfo();
  });
  register('updates:install', async (_a, event) => {
    if (installing) return { error: 'Ya hay una instalación en curso' };
    const release = updates.updateAvailable();
    if (!release) return { error: 'No hay una actualización disponible' };
    installing = true;
    installStartedAt = Date.now();
    try {
      await updates.download(release, (pct) => { if (!event.sender.isDestroyed()) event.sender.send('updates:progress', { pct }); });
      return { ok: true };
    } catch (e) {
      installing = false;
      if (e.code === 'EACCES') {
        return { error: 'Este usuario no puede instalar actualizaciones (no pertenece al grupo kioskbrowser). Ejecuta «sudo kioskbrowser-setup» y reinicia, o instala el .deb a mano.' };
      }
      return { error: e.message };
    }
  });

  // --- sesión
  register('session:logout', async ({ pin }) => {
    if (!config.get('qaMode')) {
      const r = await checkPin(pin);
      if (!r.ok) return r;
    }
    log('STARTUP', 'WARNING', 'Se cerró la sesión del kiosko desde el panel');
    setTimeout(() => app.exit(SESSION_EXIT_CODE), 200);
    return { ok: true };
  });

  // --- administración remota: estado (solo lectura) y configuración inicial
  register('remote:status', () => remote.status(), { protectedChannel: false });
  register('setup:save', async (a) => {
    if (config.get('deviceId')) return { error: 'El equipo ya está configurado' }; // solo mientras falte el ID de kiosko
    const r = cfg.validateSetup(a);
    if (!r.ok) return { ok: false, errors: r.errors };
    if (!config.set(r.value)) return { ok: false, errors: { deviceId: 'No se pudo guardar la configuración en el disco' } };
    kiosk.finishSetup();
    remote.onConfigChanged();
    return { ok: true };
  }, { from: 'overlay', protectedChannel: false });

  // --- capa de estado del kiosko (sin PIN: la recuperación pide el PIN en el panel)
  register('overlay:action', ({ id }) => {
    if (['retry', 'check'].includes(id)) kiosk.overlayAction(id);
    return { ok: true };
  }, { from: 'overlay', protectedChannel: false });

  // --- puente de la página del turnero (solo desde su marco principal)
  const fromPage = (e) => kiosk.pageWc && e.sender === kiosk.pageWc && e.senderFrame && e.senderFrame.parent === null;
  ipcMain.on('kiosk:params', (e) => { e.returnValue = fromPage(e) ? JSON.stringify(config.effectiveParams()) : '{}'; });
  ipcMain.on('kiosk:monitor-js', (e) => { e.returnValue = fromPage(e) ? monitorJs : ''; });
  ipcMain.on('kiosk:report', (e, json) => { if (fromPage(e)) errors.addFromWeb(json); });
}

// ---------------------------------------------------------------- seguridad de la sesión

function hardenSession() {
  const ses = session.defaultSession;
  // Android deniega todos los permisos (cámara, micrófono, ubicación…): aquí igual.
  ses.setPermissionRequestHandler((_wc, _permission, callback) => callback(false));
  ses.setPermissionCheckHandler(() => false);
  ses.setDevicePermissionHandler(() => false);
  ses.on('will-download', (event) => event.preventDefault()); // descargas ignoradas
  app.on('web-contents-created', (_e, wc) => {
    wc.on('will-attach-webview', (e) => e.preventDefault());
  });
  // Nunca se aceptan certificados inválidos; se registran en el centro de errores.
  app.on('certificate-error', (event, _wc, url, error, certificate, callback) => {
    event.preventDefault();
    log('SSL', 'ERROR', `Certificado inválido (bloqueado) · ${shortUrl(url)}`, url, error,
      `${error}\nSujeto: ${certificate?.subjectName ?? ''}\nEmisor: ${certificate?.issuerName ?? ''}`);
    callback(false);
  });
}

function setupErrorHandlers() {
  process.on('uncaughtException', (e) => {
    errors?.logNow('CRASH', 'CRITICAL', `La app se cerró: ${e.name}: ${e.message}`, String(e.stack ?? e));
    app.exit(1); // la sesión relanza la app
  });
  process.on('unhandledRejection', (e) => {
    log('CRASH', 'ERROR', `Promesa rechazada sin controlar: ${e?.message ?? e}`, '', '', String(e?.stack ?? e));
  });
}

// ---------------------------------------------------------------- arranque

async function main() {
  await app.whenReady();
  Menu.setApplicationMenu(null);
  const dir = app.getPath('userData');
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  try { fs.chmodSync(dir, 0o700); } catch { /* sistema de archivos sin permisos */ }

  config = new cfg.ConfigStore(dir);
  deviceName = os.arch();
  try {
    const dmi = (f) => fs.readFileSync(`/sys/class/dmi/id/${f}`, 'utf8').trim();
    deviceName = `${dmi('sys_vendor')} ${dmi('product_name')}`;
  } catch { /* sin DMI (p. ej. ARM) */ }
  errors = new ErrorLog(dir, {
    appVersion: app.getVersion(), osVersion: osName(), device: deviceName,
    getPolicy: () => ({ maxRecords: config.get('logMaxRecords'), retentionDays: config.get('logRetentionDays') }),
  });
  setupErrorHandlers();
  nativeTheme.themeSource = config.get('theme');
  hardenSession();
  powerSaveBlocker.start('prevent-display-sleep'); // la pantalla no se apaga (equivale a FLAG_KEEP_SCREEN_ON)

  try { monitorJs = fs.readFileSync(monitorJsPath, 'utf8'); } catch (e) {
    log('STARTUP', 'ERROR', 'No se encontró kiosk_monitor.js: no se registrarán las APIs con error', monitorJsPath, '', String(e));
  }
  updates = new U.UpdateManager({ installedVersion: app.getVersion(), arch: U.archFor(process.arch), log });
  kiosk = new Kiosk({ config, log, root });
  registerIpc();

  // Girar ANTES de crear la ventana: sin gestor de ventanas no se redimensiona después.
  // Se escucha el cambio de medidas antes de llamar a xrandr para no perder el evento.
  // ponytail: si ya estaba girada no hay evento y se esperan los 2 s del límite; leer la rotación actual si molesta.
  const settled = new Promise((resolve) => {
    const t = setTimeout(resolve, 2000);
    screen.once('display-metrics-changed', () => { clearTimeout(t); setTimeout(resolve, 300); });
  });
  if (await applyOrientation(config.get('orientation'))) await settled;
  try {
    kiosk.start();
  } catch (e) {
    // Sin motor de página: se registra y se abre el panel para que un administrador lo vea.
    log('STARTUP', 'CRITICAL', 'No se pudo iniciar el navegador', '', '', String(e.stack ?? e));
    kiosk.openPanel({});
  }

  remote = new RemoteAgent({
    ...(loadRemoteConfig({ packaged: app.isPackaged }) ?? {}), config, kiosk, log, dir, startedAt,
    errorsLoad: () => errors.load(), buildReport: buildReportText, netState: () => conn.state(),
    deviceInfo: { version: app.getVersion(), os: osName(), model: deviceName },
    restart: () => { if (!IN_KIOSK_SESSION) app.relaunch(); app.exit(0); },
    applySettings, currentConfig,
  });
  remote.start();

  updates.check(); // consulta al abrir, en segundo plano y sin UI
  updateInfo(); // registra en el centro de errores el resultado de una instalación fallida anterior
  try {
    const st = fs.statfsSync(dir);
    const free = st.bavail * st.bsize;
    if (free < monitor.LOW_STORAGE_BYTES) {
      log('STORAGE', 'WARNING', 'Poco espacio libre en el almacenamiento interno', '', '',
        `Libre: ${D.formatBytes(free)}. El navegador puede fallar al guardar caché o datos de la página.`);
    }
  } catch { /* sin datos de disco */ }
}

app.on('window-all-closed', () => app.quit());
main();

module.exports = { SESSION_EXIT_CODE };
