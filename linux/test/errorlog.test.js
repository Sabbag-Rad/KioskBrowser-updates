'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const L = require('../main/errorlog');

const DAY = 86_400_000;
const NOW = 1_800_000_000_000;
const entry = (id, ageDays, category, severity, description) => ({
  id, time: NOW - ageDays * DAY, category, severity, description, url: `https://x.test/${id}`, code: '500', details: `detalle ${id}`,
  appVersion: '1.0.0', osVersion: 'Ubuntu', device: 'PC',
});
const sample = [
  entry('a', 40, 'NETWORK', 'ERROR', 'Fallo de red · GET api/ventas'),
  entry('b', 10, 'HTTP', 'WARNING', 'HTTP 404 · GET api/clientes'),
  entry('c', 2, 'RENDERER', 'CRITICAL', 'El motor de la página falló'),
  entry('d', 0, 'HTTP', 'ERROR', 'HTTP 500 · POST api/ventas'),
];

test('el registro oculta credenciales (KioskLogicTest)', () => {
  const json = L.redactBody('{"usuario":"ana","password":"secreta123","Token":"abc"}');
  assert.ok(!json.includes('secreta123'));
  assert.ok(!json.includes('"abc"'));
  assert.ok(json.includes('"usuario":"ana"'));
  assert.equal(L.redactBody('user=ana&pass=1234&sede=3'), 'user=ana&pass=***&sede=3');
  assert.equal(L.redactHeader('Authorization', 'Bearer eyJhbGciOiJIUzI1NiJ9.x.y'), 'Bearer eyJ…***');
  assert.equal(L.redactHeader('Content-Type', 'application/json'), 'application/json');
});

test('no guarda cookies ni tokens en URLs', () => {
  assert.equal(L.redactHeader('Cookie', 'JSESSIONID=abc123; usuario=ana'), '***');
  assert.equal(L.redactHeader('Set-Cookie', 'sid=1'), '***');
  assert.equal(L.redactHeader('X-Api-Key', 'corta'), '***');
  const url = L.redactBody('https://x.test/a?token=SECRETO&sede=3&pin=1234');
  assert.ok(!url.includes('SECRETO') && !url.includes('1234'));
  assert.ok(url.includes('sede=3'));
  assert.equal(L.shortUrl('https://x.test/api/ventas?token=1#f'), 'x.test/api/ventas');
  assert.equal(L.redactBody('{"contraseña":"x1"}'), '{"contraseña":"***"}');
});

test('filtros simultaneos', () => {
  assert.equal(L.filterEntries(sample, {}).length, 4);
  assert.deepEqual(L.filterEntries(sample, { category: 'HTTP', severity: 'ERROR', query: 'VENTAS' }).map((e) => e.id), ['d']);
  assert.deepEqual(L.filterEntries(sample, { from: NOW - 10 * DAY, to: NOW - 2 * DAY }).map((e) => e.id), ['b', 'c']);
  assert.equal(L.activeFilterCount({ from: 1, category: 'DNS', query: 'x' }), 3);
  assert.equal(L.activeFilterCount({ query: '  ' }), 0);
});

test('politica de conservacion', () => {
  assert.deepEqual(L.applyPolicy(sample, { maxRecords: 1000, retentionDays: 30 }, NOW).map((e) => e.id), ['b', 'c', 'd']);
  assert.deepEqual(L.applyPolicy(sample, { maxRecords: 2, retentionDays: 0 }, NOW).map((e) => e.id), ['c', 'd']);
  assert.equal(L.applyPolicy(sample, { maxRecords: 2000, retentionDays: 0 }, NOW).length, 4);
});

test('el tope de bytes borra primero lo mas antiguo', () => {
  const lines = ['aaaa', 'bbbb', 'cccc'];
  assert.deepEqual(L.capBytes(lines, 10), ['bbbb', 'cccc']);
  assert.deepEqual(L.capBytes(lines, 15), lines);
});

test('la entrada sobrevive ida y vuelta JSON', () => {
  assert.deepEqual(L.fromJsonObj(JSON.parse(JSON.stringify(L.toJsonObj(sample[2])))), sample[2]);
  assert.equal(L.fromJsonObj({ id: 'x', ts: 1, cat: 'NOPE', sev: 'ERROR' }), null);
});

test('la fecha del selector es el dia local', () => {
  const s = new Date(L.localDay('2026-11-20', false));
  const e = new Date(L.localDay('2026-11-20', true));
  assert.equal(s.getDate(), 20); assert.equal(s.getHours(), 0);
  assert.equal(e.getDate(), 20); assert.equal(e.getHours(), 23); assert.equal(e.getMilliseconds(), 999);
  assert.equal(L.localDay('20/11/2026', false), null);
});

test('reporte de la pagina: solo acepta lo que envia el monitor', () => {
  assert.equal(L.sanitizeWebReport('no es json'), null);
  assert.equal(L.sanitizeWebReport('[1]'), null);
  const r = L.sanitizeWebReport(JSON.stringify({
    kind: 'fetch', method: 'post', url: 'https://t.test/api?token=S', status: 500, statusText: 'x', ms: 12, page: 'https://t.test/',
    requestBodySize: 7, requestHeaders: { Authorization: 'Bearer abcdefghijklmnop' }, responseHeaders: { 'set-cookie': 'a=b' },
    responseBody: 'password=1234', evil: '<script>', constructor: 1,
  }));
  assert.ok(r);
  assert.ok(!('evil' in r));
  assert.equal(r.method, 'POST');
  const e = L.webReportToEntry(r);
  assert.equal(e.category, 'HTTP');
  assert.equal(e.severity, 'ERROR');
  assert.ok(e.details.includes('Authorization: Bearer abc…***'));
  assert.ok(e.details.includes('set-cookie: ***'));
  assert.equal(L.webReportToEntry({ ...r, status: 0, error: 'caída' }).category, 'NETWORK');
});

test('ErrorLog: escribe 0600, redacta, deduplica y aplica politica', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kb-log-'));
  let t = NOW;
  const log = new L.ErrorLog(dir, { appVersion: '1.0.0', osVersion: 'Ubuntu', device: 'PC', getPolicy: () => ({ maxRecords: 3, retentionDays: 0 }), now: () => t });
  log.log('HTTP', 'ERROR', 'HTTP 500 · x', 'https://x.test/?token=SECRETO', '500', 'password=1234');
  assert.ok(process.platform === 'win32' || (fs.statSync(log.file).mode & 0o777) === 0o600); // NTFS no tiene modos POSIX
  assert.ok(!fs.readFileSync(log.file, 'utf8').includes('SECRETO'));
  assert.ok(!fs.readFileSync(log.file, 'utf8').includes('1234'));
  assert.equal(log.log('HTTP', 'ERROR', 'HTTP 500 · x'), null); // repetido en 30 s
  t += 31_000;
  assert.ok(log.log('HTTP', 'ERROR', 'HTTP 500 · x'));
  for (let i = 0; i < 80; i++) { t += 31_000; log.log('DNS', 'ERROR', `otro ${i}`); }
  assert.ok(log.stats().count <= 3 + 50 + 1);
  assert.ok(log.prune() >= 0);
  assert.equal(log.stats().count, 3);
  const [first] = log.load();
  log.remove([first.id]);
  assert.equal(log.stats().count, 2);
  fs.appendFileSync(log.file, 'linea dañada\n');
  assert.equal(log.load().length, 2);
  log.clearAll();
  assert.equal(log.stats().count, 0);
});

test('ErrorLog.addFromWeb limita a 30 por minuto', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kb-log-'));
  const t = NOW;
  const log = new L.ErrorLog(dir, { appVersion: '1', osVersion: 'U', device: 'P', now: () => t });
  const rep = (i) => JSON.stringify({ kind: 'fetch', method: 'GET', url: `https://t.test/${i}`, status: 404 });
  let ok = 0;
  for (let i = 0; i < 40; i++) if (log.addFromWeb(rep(i))) ok++;
  assert.equal(ok, 30);
  assert.equal(log.addFromWeb('{'), false);
});

test('categoria del error de carga segun el codigo de Chromium', () => {
  assert.equal(L.categoryForLoadError(-105, true), 'DNS');
  assert.equal(L.categoryForLoadError(-105, false), 'NETWORK');
  assert.equal(L.categoryForLoadError(-7, true), 'TIMEOUT');
  assert.equal(L.categoryForLoadError(-102, true), 'NETWORK');
  assert.equal(L.categoryForLoadError(-201, true), 'SSL');
  assert.equal(L.categoryForLoadError(-324, true), 'LOAD');
});
