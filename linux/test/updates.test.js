'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const U = require('../main/updates');

const BASE = 'https://github.com/Sabbag-Rad/KioskBrowser-updates/releases/download';
const asset = (tag, name, extra = {}) => ({ name, size: 100, browser_download_url: `${BASE}/${tag}/${name}`, ...extra });
const linux = (ver, extra = {}) => ({
  tag_name: `linux-v${ver}`, name: `KioskBrowser Linux ${ver}`, body: '- Nuevo\r\n- Arreglos', published_at: '2026-12-01T10:00:00Z', draft: false, prerelease: false,
  assets: [
    asset(`linux-v${ver}`, `kioskbrowser_${ver}_amd64.deb`, { digest: 'sha256:ABC123' }),
    asset(`linux-v${ver}`, `kioskbrowser_${ver}_amd64.deb.sig`),
    asset(`linux-v${ver}`, `kioskbrowser_${ver}_arm64.deb`),
    asset(`linux-v${ver}`, `kioskbrowser_${ver}_arm64.deb.sig`),
  ],
  ...extra,
});
const android = { tag_name: 'v1.8', name: 'Android 1.8', body: '', published_at: '2026-12-10T10:00:00Z', draft: false, prerelease: false, assets: [asset('v1.8', 'KioskBrowser-v1.8.apk')] };

test('isNewer compara partes numericas', () => {
  assert.ok(U.isNewer('1.7', '1.6'));
  assert.ok(U.isNewer('1.10', '1.9'));
  assert.equal(U.isNewer('1.7', '1.7.0'), false);
  assert.equal(U.isNewer('1.6', '1.7'), false);
  assert.ok(U.isNewer('v1.8', '1.7'));
  assert.ok(U.isNewer('linux-v1.0.1', '1.0.0'));
  assert.ok(U.isNewer('1.8-beta', '1.7'));
});

test('archFor mapea x64 y arm64', () => {
  assert.equal(U.archFor('x64'), 'amd64');
  assert.equal(U.archFor('arm64'), 'arm64');
  assert.equal(U.archFor('ia32'), null);
  assert.equal(U.archFor('arm'), null);
});

test('parseReleases elige la release de Linux mas nueva con su .deb y .sig', () => {
  const list = JSON.stringify([android, linux('1.0.0'), linux('1.1.0'), linux('1.0.5')]);
  const r = U.parseReleases(list, 'amd64');
  assert.equal(r.version, '1.1.0');
  assert.equal(r.deb.name, 'kioskbrowser_1.1.0_amd64.deb');
  assert.equal(r.sig.name, 'kioskbrowser_1.1.0_amd64.deb.sig');
  assert.equal(r.deb.sha256, 'abc123');
  assert.equal(r.sig.sha256, null);
  assert.equal(r.notes, '- Nuevo\n- Arreglos');
  assert.equal(U.parseReleases(list, 'arm64').deb.name, 'kioskbrowser_1.1.0_arm64.deb');
});

test('parseReleases ignora borradores, prereleases, Android y assets incompletos', () => {
  const list = JSON.stringify([
    linux('2.0.0', { draft: true }), linux('1.9.0', { prerelease: true }), android,
    { ...linux('1.5.0'), assets: linux('1.5.0').assets.filter((a) => !a.name.endsWith('amd64.deb.sig')) },
    linux('1.2.0'),
  ]);
  assert.equal(U.parseReleases(list, 'amd64').version, '1.2.0');
  assert.equal(U.parseReleases(JSON.stringify([android]), 'amd64'), null);
  assert.equal(U.parseReleases('[]', 'amd64'), null);
  assert.equal(U.parseReleases('[]', null), null);
  assert.throws(() => U.parseReleases('no json', 'amd64'));
});

test('parseReleases rechaza URLs de otro origen y nombres raros', () => {
  const evil = linux('1.3.0');
  evil.assets[0].browser_download_url = 'https://evil.test/kioskbrowser_1.3.0_amd64.deb';
  assert.equal(U.parseReleases(JSON.stringify([evil]), 'amd64'), null);
  const traversal = linux('1.3.0');
  traversal.assets = [asset('linux-v1.3.0', '../kioskbrowser_1.3.0_amd64.deb'), asset('linux-v1.3.0', '../kioskbrowser_1.3.0_amd64.deb.sig')];
  assert.equal(U.parseReleases(JSON.stringify([traversal]), 'amd64'), null);
});

test('requestText solo lleva nombres de archivo', () => {
  const r = U.parseReleases(JSON.stringify([linux('1.1.0')]), 'amd64');
  assert.equal(U.requestText(r), 'deb=kioskbrowser_1.1.0_amd64.deb\nsig=kioskbrowser_1.1.0_amd64.deb.sig\nversion=1.1.0\n');
});

function manager(over = {}) {
  const logs = [];
  let now = 1_000_000;
  const m = new U.UpdateManager({
    installedVersion: '1.0.0', arch: 'amd64', log: (...a) => logs.push(a), now: () => now,
    fetchText: async () => JSON.stringify([linux('1.1.0')]), ...over,
  });
  return { m, logs, tick: (ms) => { now += ms; } };
}
const settle = () => new Promise((r) => setImmediate(r));

test('UpdateManager: detecta actualizacion y no avisa si esta al dia', async () => {
  const { m } = manager();
  assert.equal(m.updateAvailable(), null);
  await new Promise((res) => m.check(res));
  assert.equal(m.updateAvailable().version, '1.1.0');
  const { m: m2 } = manager({ installedVersion: '1.1.0' });
  await new Promise((res) => m2.check(res));
  assert.equal(m2.updateAvailable(), null);
  assert.ok(m2.latest);
});

test('UpdateManager: una consulta en curso tambien avisa al segundo llamador (no se pierde el aviso)', async () => {
  const { m } = manager({ fetchText: async () => { await settle(); return JSON.stringify([linux('1.1.0')]); } });
  let a = 0; let b = 0;
  m.check(() => a++);
  m.checkIfStale(() => b++); // llega con la primera en curso
  for (let i = 0; i < 200 && !(a && b); i++) await new Promise((r) => setTimeout(r, 10)); // hasta 2 s, sin depender de la carga del equipo
  assert.equal(a, 1);
  assert.equal(b, 1);
});

test('UpdateManager: 404 = sin publicaciones; tras un error reintenta a los 2 min', async () => {
  const { m } = manager({ fetchText: async () => null });
  await new Promise((res) => m.check(res));
  assert.equal(m.latest, null);
  assert.equal(m.lastError, null);

  let fail = true;
  let calls = 0;
  const { m: e, logs, tick } = manager({ fetchText: async () => { calls++; if (fail) throw new Error('sin red'); return JSON.stringify([linux('1.1.0')]); } });
  await new Promise((res) => e.check(res));
  assert.equal(e.lastError, 'sin red');
  assert.equal(logs[0][0], 'UPDATE');
  tick(60_000);
  await new Promise((res) => e.checkIfStale(res));
  assert.equal(calls, 1); // a 1 min todavía no reintenta
  fail = false;
  tick(61_000);
  await new Promise((res) => e.checkIfStale(res));
  assert.equal(calls, 2); // pasados 2 min sí
  assert.equal(e.lastError, null);
  assert.equal(e.updateAvailable().version, '1.1.0');
  // Sin error: se espera 6 h.
  tick(60 * 60_000);
  await new Promise((res) => e.checkIfStale(res));
  assert.equal(calls, 2);
  tick(6 * 60 * 60_000);
  await new Promise((res) => e.checkIfStale(res));
  assert.equal(calls, 3);
});

test('UpdateManager: arquitectura no soportada es un error registrado', async () => {
  const { m, logs } = manager({ arch: null });
  await new Promise((res) => m.check(res));
  assert.match(m.lastError, /Arquitectura/);
  assert.equal(logs.length, 1);
});

test('download: verifica SHA-256 y escribe request al final (atomico)', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kb-upd-'));
  fs.writeFileSync(path.join(dir, 'viejo.deb'), 'x');
  const rel = U.parseReleases(JSON.stringify([linux('1.1.0')]), 'amd64');
  const progress = [];
  const files = [];
  const ok = manager({
    dir,
    downloadFile: async (url, dest, onBytes) => {
      onBytes?.(50, 100);
      files.push(path.basename(dest));
      assert.ok(!fs.existsSync(path.join(dir, 'request')), 'request no debe existir antes del final');
      fs.writeFileSync(dest, 'contenido');
      return dest.endsWith('.deb') ? 'abc123' : 'cualquiera';
    },
  }).m;
  await ok.download(rel, (p) => progress.push(p));
  assert.deepEqual(files, ['kioskbrowser_1.1.0_amd64.deb', 'kioskbrowser_1.1.0_amd64.deb.sig']);
  assert.ok(!fs.existsSync(path.join(dir, 'viejo.deb')));
  assert.equal(fs.readFileSync(path.join(dir, 'request'), 'utf8'), U.requestText(rel));
  assert.ok(progress.includes(50) && progress.at(-1) === 100);
  // Un segundo intento mientras hay una instalación en curso se rechaza.
  await assert.rejects(ok.download(rel), /en curso/);
});

test('download: SHA-256 distinto aborta sin dejar request', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kb-upd-'));
  const rel = U.parseReleases(JSON.stringify([linux('1.1.0')]), 'amd64');
  const { m, logs } = manager({ dir, downloadFile: async (u, dest) => { fs.writeFileSync(dest, 'x'); return 'otra'; } });
  await assert.rejects(m.download(rel), /SHA-256/);
  assert.ok(!fs.existsSync(path.join(dir, 'request')));
  assert.equal(logs.at(-1)[1], 'ERROR');
});

test('readStatus lee status.json y tolera archivos dañados', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kb-upd-'));
  assert.equal(U.readStatus(dir), null);
  fs.writeFileSync(path.join(dir, 'status.json'), JSON.stringify({ result: 'error', version: '1.1.0', time: '2026-12-01T10:00:00Z', message: 'Firma inválida' }));
  assert.deepEqual(U.readStatus(dir), { result: 'error', version: '1.1.0', time: '2026-12-01T10:00:00Z', message: 'Firma inválida' });
  fs.writeFileSync(path.join(dir, 'status.json'), '{ roto');
  assert.equal(U.readStatus(dir), null);
});
