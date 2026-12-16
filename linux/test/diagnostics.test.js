'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const D = require('../main/diagnostics');
const monitor = require('../main/monitor');
const { State, Server } = require('../main/connectivity');

const GB = 2 ** 30;
const snapshot = (o = {}) => ({
  manufacturer: 'Dell', model: 'OptiPlex', osVersion: 'Ubuntu 24.04', kernel: '6.8', arch: 'x64', appVersion: '1.0.0', engine: 'Electron 45',
  deviceUptimeMs: 3_600_000, appUptimeMs: 600_000, ramTotal: 2 * GB, ramAvailable: GB, lowMemory: false, storageTotal: 8 * GB,
  storageFree: 3 * GB, cacheBytes: 5_000_000, battery: null, thermalC: null, cpuPct: 10, cpuCores: 4, load1: 0.5, ...o,
});
const errorEntry = {
  id: 'e1', time: 1_800_000_000_000, category: 'HTTP', severity: 'ERROR', description: 'HTTP 500 · POST api/ventas',
  url: 'https://t.test/api?token=SECRETO', code: '500', details: 'body password=1234', appVersion: '1', osVersion: 'U', device: 'PC',
};
const warningEntry = { ...errorEntry, id: 'w1', category: 'NETWORK', severity: 'WARNING', description: 'Se perdió la conexión', url: '', details: '' };
const report = (selected, device = snapshot()) => ({
  generatedAt: 1_800_000_000_000, device, connectivity: State.ONLINE, transport: 'Wi-Fi', serverCheck: null,
  targetUrl: 'https://turnero.test/check-in?sede=3&token=abc#x', browserState: 'Funcionando', lastEngineError: null, selected,
});
const ALL = new Set(D.SECTION_KEYS);

test('solo secciones y registros elegidos', () => {
  const r = report([errorEntry, warningEntry]);
  assert.deepEqual(D.entries(r, new Set(['ERRORS'])).map((e) => e.id), ['e1']);
  const json = JSON.parse(D.toJson(r, new Set(['ERRORS', 'WARNINGS', 'MEMORY'])));
  assert.equal(json.records.length, 2);
  assert.ok('memory' in json);
  assert.ok(!('storage' in json) && !('connectivity' in json) && !('webview' in json));
});

test('diagnostico sin registros', () => {
  const r = report([]);
  assert.equal(JSON.parse(D.toJson(r, ALL)).records.length, 0);
  assert.ok(D.toTxt(r, ALL).includes('Sin registros de errores.'));
  assert.ok(D.summary(r, ALL).at(-1).includes('Sin registros'));
});

test('no salen datos sensibles', () => {
  const r = report([errorEntry]);
  for (const out of [D.toTxt(r, ALL), D.toJson(r, ALL)]) {
    assert.ok(!out.includes('SECRETO'));
    assert.ok(!out.includes('1234'));
    assert.ok(!out.includes('sede=3')); // la URL del turnero va sin parámetros
    assert.ok(!out.includes('token=abc'));
    assert.ok(out.includes('https://turnero.test/check-in'));
  }
});

test('nombre y zip', () => {
  assert.match(D.baseName(1_800_000_000_000), /^KioskBrowser_Diagnostic_\d{4}-\d{2}-\d{2}_\d{4}$/);
  assert.deepEqual(D.zipNames(D.makeZip('diag', 'texto', '{}')), ['diag.txt', 'diag.json']);
});

test('umbrales del monitor', () => {
  const s = (o) => ({ ...snapshot(), ...o });
  assert.equal(monitor.ramLevel(s({ ramAvailable: GB })), monitor.Level.OK); // 50 % usado
  assert.equal(monitor.ramLevel(s({ ramAvailable: Math.floor(0.3 * GB) })), monitor.Level.WARNING); // 85 %
  assert.equal(monitor.ramLevel(s({ ramAvailable: Math.floor(0.1 * GB) })), monitor.Level.CRITICAL); // 95 %
  assert.equal(monitor.storageLevel(s({ storageFree: Math.floor(0.8 * GB) })), monitor.Level.WARNING); // 10 % libre
  assert.equal(monitor.storageLevel(s({ storageFree: 100 * 2 ** 20 })), monitor.Level.CRITICAL); // < 200 MB
  // Equipo sin batería: no se inventan valores.
  assert.equal(monitor.batteryLevel(null), monitor.Level.UNAVAILABLE);
  assert.equal(monitor.temperatureLevel(null), monitor.Level.UNAVAILABLE);
  assert.equal(monitor.batteryLevel({ percent: 5, charging: 'Sin cargar', tempC: 30 }), monitor.Level.CRITICAL);
  assert.equal(monitor.temperatureLevel(47), monitor.Level.WARNING);
  assert.equal(monitor.formatUptime(3_600_000), '1 h 0 min');
  assert.equal(monitor.formatUptime(2 * 86_400_000 + 3 * 3_600_000 + 15 * 60_000), '2 d 3 h 15 min');
  assert.ok(D.toTxt(report([]), new Set(['DEVICE'])).includes('No disponible (equipo sin batería)'));
});

test('el servidor comprobado aparece en el informe', () => {
  const r = { ...report([]), serverCheck: { status: Server.OK, detail: 'HTTP 200', time: 1_800_000_000_000 } };
  assert.ok(D.toTxt(r, new Set(['CONNECTIVITY'])).includes('Disponible (HTTP 200'));
});

test('exportacion: USB si hay, si no la carpeta de datos; permisos 0600', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'kb-dx-'));
  const media = path.join(root, 'media');
  fs.mkdirSync(path.join(media, 'USB1'), { recursive: true });
  assert.deepEqual(D.findUsbDirs(media), [path.join(media, 'USB1')]);
  assert.deepEqual(D.findUsbDirs(path.join(root, 'no-existe')), []);
  const r = report([errorEntry]);
  const onUsb = D.writeReport({ report: r, sections: ALL, format: 'json', usbDirs: D.findUsbDirs(media), fallbackDir: root });
  assert.equal(onUsb.location, 'usb');
  assert.ok(onUsb.path.startsWith(path.join(media, 'USB1')));
  JSON.parse(fs.readFileSync(onUsb.path, 'utf8'));
  const local = D.writeReport({ report: r, sections: ALL, format: 'zip', usbDirs: [], fallbackDir: root });
  assert.equal(local.location, 'app');
  assert.ok(process.platform === 'win32' || (fs.statSync(local.path).mode & 0o777) === 0o600); // NTFS no tiene modos POSIX
  assert.equal(D.zipNames(fs.readFileSync(local.path)).length, 2);
  assert.throws(() => D.writeReport({ report: r, sections: ALL, format: '../x', usbDirs: [], fallbackDir: root }));
});
