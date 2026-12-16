'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const c = require('../main/config');

test('normalizeUrl agrega https y rechaza lo que no es http(s)', () => {
  assert.equal(c.normalizeUrl('turnero.test/check'), 'https://turnero.test/check');
  assert.equal(c.normalizeUrl('  http://a.test  '), 'http://a.test');
  assert.equal(c.normalizeUrl('ftp://a.test'), null);
  assert.equal(c.normalizeUrl('javascript:alert(1)'), null);
  assert.equal(c.normalizeUrl(''), null);
});

test('parametros vacios no se envian (KioskLogicTest)', () => {
  assert.deepEqual([...c.buildParams('3', ' ', 'caja=2\nvacio=\n=x')], [['sede', '3'], ['caja', '2']]);
  assert.deepEqual([...c.buildParams('', 'K1', '')], [['kiosk_id', 'K1']]);
  // Los adicionales pueden sobrescribir a sede/kiosk_id; admite "a=1&b=2".
  assert.deepEqual([...c.buildParams('3', '', 'sede=9&b=2')], [['sede', '9'], ['b', '2']]);
});

test('buildUrl reemplaza claves repetidas y conserva el resto', () => {
  const url = c.buildUrl('https://t.test/p?a=1&sede=1&a=2#f', new Map([['sede', '3']]));
  const u = new URL(url);
  assert.deepEqual(u.searchParams.getAll('a'), ['1', '2']);
  assert.deepEqual(u.searchParams.getAll('sede'), ['3']);
  assert.equal(u.hash, '#f');
  assert.equal(c.buildUrl('https://t.test/', new Map()), 'https://t.test/');
});

test('effectiveParams entrega lo que recibe la pagina', () => {
  assert.deepEqual(c.effectiveParams('t.test/?x=1&sede=1', '3', 'K1', 'caja=2'), { x: '1', sede: '3', kiosk_id: 'K1', caja: '2' });
});

test('navegacion: solo http y https (como Android)', () => {
  assert.ok(c.isAllowedNavigation('https://otro.test/x'));
  assert.ok(c.isAllowedNavigation('http://otro.test/x'));
  for (const bad of ['file:///etc/passwd', 'intent://x', 'tel:123', 'javascript:1', 'data:text/html,hi', 'no es url']) {
    assert.equal(c.isAllowedNavigation(bad), false, bad);
  }
});

test('accelerators: validacion, captura y comparacion', () => {
  for (const ok of ['F2', 'F12', 'Ctrl+Shift+K', 'Alt+F4', 'PageDown', 'Space']) assert.ok(c.isValidAccelerator(ok), ok);
  for (const bad of ['', 'Escape', 'Tab', 'Ctrl', 'Ctrl+Ctrl+A', 'f2', 'F25', 'a', 'Ctrl+', 'Foo', 5]) assert.equal(c.isValidAccelerator(bad), false, String(bad));
  assert.equal(c.eventToAccelerator({ key: 'F2' }), 'F2');
  assert.equal(c.eventToAccelerator({ key: 'k', ctrlKey: true, shiftKey: true }), 'Ctrl+Shift+K');
  assert.equal(c.eventToAccelerator({ key: 'ArrowUp' }), 'Up');
  assert.equal(c.eventToAccelerator({ key: 'Escape' }), null);
  assert.equal(c.eventToAccelerator({ key: 'Shift', shiftKey: true }), null);
  assert.ok(c.matchAccelerator('F12', { key: 'F12', control: false, alt: false, shift: false, meta: false }));
  assert.equal(c.matchAccelerator('F2', { key: 'F2', control: true }), false);
});

test('orientacion: Android a xrandr', () => {
  assert.equal(c.orientationFromAndroid(6), 'normal');
  assert.equal(c.orientationFromAndroid(7), 'left');
  assert.equal(c.orientationFromAndroid(14), 'keep');
  assert.equal(c.orientationFromAndroid(4), 'keep');
  assert.equal(c.xrandrRotation('inverted'), 'inverted');
  assert.equal(c.xrandrRotation('keep'), null);
  assert.equal(c.xrandrRotation('rm -rf'), null);
});

test('PIN: hash con sal, verificacion y PIN por defecto', async () => {
  const rec = await c.hashPin('4321');
  assert.ok(!JSON.stringify(rec).includes('4321'));
  assert.ok(await c.verifyPin('4321', rec));
  assert.equal(await c.verifyPin('1234', rec), false);
  assert.equal(await c.verifyPin('', rec), false);
  const rec2 = await c.hashPin('4321');
  assert.notEqual(rec.salt, rec2.salt);
  assert.notEqual(rec.hash, rec2.hash);
  // Sin PIN configurado vale el de Android.
  assert.ok(await c.verifyPin('1234', null));
  assert.equal(await c.verifyPin('12345', null), false);
  assert.equal(await c.verifyPin('x'.repeat(100), null), false);
});

test('PinGuard: espera creciente tras 5 fallos', () => {
  let t = 1_000_000;
  const g = new c.PinGuard(() => t);
  for (let i = 0; i < 4; i++) g.fail();
  assert.equal(g.waitMs(), 0);
  g.fail();
  assert.equal(g.waitMs(), 30_000);
  t += 30_000;
  assert.equal(g.waitMs(), 0);
  g.fail();
  assert.equal(g.waitMs(), 60_000);
  g.success();
  assert.equal(g.waitMs(), 0);
  assert.equal(g.failures, 0);
});

const valid = { targetUrl: 'turnero.test', sede: ' 3 ', deviceId: 'K1', customParams: '', pin: '', pinConfirm: '', settingsKey: 'F2', exitKey: 'F12', showProgress: true, orientation: 'normal', theme: 'dark', zoom: 150 };

test('validateSettings acepta lo correcto y normaliza', () => {
  const r = c.validateSettings(valid);
  assert.ok(r.ok);
  assert.equal(r.value.targetUrl, 'https://turnero.test');
  assert.equal(r.value.sede, '3');
  assert.equal(r.value.pin, '');
});

test('validateSettings rechaza URL, PIN, teclas, orientacion y tema invalidos', () => {
  assert.ok(c.validateSettings({ ...valid, targetUrl: 'ftp://x' }).errors.targetUrl);
  assert.ok(c.validateSettings({ ...valid, pin: '1111', pinConfirm: '2222' }).errors.pin);
  assert.ok(c.validateSettings({ ...valid, exitKey: 'F2' }).errors.keys);
  assert.ok(c.validateSettings({ ...valid, exitKey: 'Escape' }).errors.keys);
  assert.ok(c.validateSettings({ ...valid, orientation: 'diagonal' }).errors.orientation);
  assert.ok(c.validateSettings({ ...valid, theme: 'x' }).errors.theme);
  assert.equal(c.validateSettings(null).ok, false);
  assert.equal(c.validateSettings({ ...valid, pin: '1111', pinConfirm: '1111' }).value.pin, '1111');
});

test('ConfigStore: valores por defecto, persistencia 0600 y archivo dañado', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kb-cfg-'));
  const s = new c.ConfigStore(dir);
  assert.equal(s.get('targetUrl'), c.DEFAULT_URL);
  assert.equal(s.get('settingsKey'), 'F2');
  assert.equal(s.get('exitKey'), 'F12');
  assert.ok(s.pinIsDefault);
  s.set({ sede: '3', deviceId: 'K1', customParams: 'caja=2' });
  assert.ok(process.platform === 'win32' || (fs.statSync(path.join(dir, 'config.json')).mode & 0o777) === 0o600); // NTFS no tiene modos POSIX
  const again = new c.ConfigStore(dir);
  assert.equal(again.buildTargetUrl(), c.DEFAULT_URL + '?sede=3&kiosk_id=K1&caja=2');
  fs.writeFileSync(path.join(dir, 'config.json'), '{ roto');
  assert.equal(new c.ConfigStore(dir).get('sede'), '');
  fs.writeFileSync(path.join(dir, 'config.json'), JSON.stringify({ exitKey: 'F2', settingsKey: 'F2', targetUrl: 'ftp://x' }));
  const fixed = new c.ConfigStore(dir);
  assert.equal(fixed.get('exitKey'), 'F12');
  assert.equal(fixed.get('targetUrl'), c.DEFAULT_URL);
});

test('zoom: por defecto 100, load valida y validateSettings convierte el texto', () => {
  assert.equal(c.DEFAULTS.zoom, 100);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kb-zoom-'));
  fs.writeFileSync(path.join(dir, 'config.json'), JSON.stringify({ zoom: 150 }));
  assert.equal(new c.ConfigStore(dir).get('zoom'), 150);
  fs.writeFileSync(path.join(dir, 'config.json'), JSON.stringify({ zoom: 300 }));
  assert.equal(new c.ConfigStore(dir).get('zoom'), 100);
  assert.equal(c.validateSettings({ ...valid, zoom: '150' }).value.zoom, 150);
  assert.ok(c.validateSettings({ ...valid, zoom: '300' }).errors.zoom);
});

test('isBlockedShortcut bloquea atajos del navegador y respeta la tecla de salida', () => {
  assert.ok(c.isBlockedShortcut({ key: '=', control: true }, 'F12'));
  assert.ok(c.isBlockedShortcut({ key: 'r', control: true }, 'F12'));
  assert.ok(c.isBlockedShortcut({ key: 'ArrowLeft', alt: true }, 'F12'));
  assert.ok(c.isBlockedShortcut({ key: 'F5' }, 'F12'));
  assert.equal(c.isBlockedShortcut({ key: 'a' }, 'F12'), false);
  assert.equal(c.isBlockedShortcut({ key: 'Enter' }, 'F12'), false);
  assert.ok(c.isBlockedShortcut({ key: 'F12' }, 'F10'));
  assert.equal(c.isBlockedShortcut({ key: 'F12' }, 'F12'), false);
});

test('el ID de kiosko es obligatorio y con formato válido', () => {
  const msg = 'El ID de kiosko es obligatorio (letras, números, punto, guion o guion bajo; máx. 40)';
  for (const bad of ['', '   ', 'a b', 'ñ1', 'x/y', 'a'.repeat(41), undefined]) {
    assert.equal(c.validateSettings({ ...valid, deviceId: bad }).errors.deviceId, msg, JSON.stringify(bad));
  }
  assert.equal(c.validateSettings({ ...valid, deviceId: ' Caja_1.a-b ' }).value.deviceId, 'Caja_1.a-b');
  assert.ok(c.validateSettings({ ...valid, deviceId: 'a'.repeat(40) }).ok);
});

test('validateSetup: ID obligatorio, sede opcional (máx. 80)', () => {
  assert.ok(c.validateSetup({ deviceId: 'K1', sede: '' }).ok);
  assert.deepEqual(c.validateSetup({ deviceId: ' K1 ', sede: ' Norte ' }).value, { deviceId: 'K1', sede: 'Norte' });
  assert.ok(c.validateSetup({ deviceId: '', sede: 'x' }).errors.deviceId);
  assert.ok(c.validateSetup({ deviceId: 'K1', sede: 'x'.repeat(81) }).errors.sede);
  assert.equal(c.validateSetup(null).ok, false);
});

test('remoteEnabled: por defecto true y se conserva en disco', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kb-cfg-'));
  const s = new c.ConfigStore(dir);
  assert.equal(s.get('remoteEnabled'), true);
  s.set({ remoteEnabled: false });
  assert.equal(new c.ConfigStore(dir).get('remoteEnabled'), false);
});
