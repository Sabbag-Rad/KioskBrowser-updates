'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const m = require('../main/monitor');
const conn = require('../main/connectivity');

test('parseMeminfo y CPU', () => {
  const mi = m.parseMeminfo('MemTotal:       16384000 kB\nMemFree:  100 kB\nMemAvailable:    8192000 kB\n');
  assert.equal(mi.total, 16384000 * 1024);
  assert.equal(mi.available, 8192000 * 1024);
  assert.equal(m.parseMeminfo('nada').total, null);
  const a = m.parseCpuStat('cpu  100 0 100 800 0 0 0 0 0 0\ncpu0 1 1 1 1');
  const b = m.parseCpuStat('cpu  200 0 200 1000 0 0 0 0 0 0');
  assert.equal(m.cpuPercent(a, b), 50);
  assert.equal(m.cpuPercent(a, a), null);
  assert.equal(m.parseCpuStat('x'), null);
});

test('bateria: sin BAT* es "no disponible"; con BAT0 lee capacidad y estado', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'kb-ps-'));
  fs.mkdirSync(path.join(root, 'AC'));
  assert.equal(m.readBattery(root), null);
  assert.equal(m.readBattery(path.join(root, 'no-existe')), null);
  const bat = path.join(root, 'BAT0');
  fs.mkdirSync(bat);
  fs.writeFileSync(path.join(bat, 'capacity'), '73\n');
  fs.writeFileSync(path.join(bat, 'status'), 'Charging\n');
  fs.writeFileSync(path.join(bat, 'temp'), '312\n');
  assert.deepEqual(m.readBattery(root), { percent: 73, charging: 'Cargando', tempC: 31.2 });
  fs.rmSync(path.join(bat, 'temp'));
  fs.writeFileSync(path.join(bat, 'status'), 'Discharging\n');
  assert.deepEqual(m.readBattery(root), { percent: 73, charging: 'Sin cargar', tempC: null });
});

test('temperatura desde /sys/class/thermal toma la mas alta', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'kb-th-'));
  assert.equal(m.readThermal(root), null);
  for (const [z, t] of [['thermal_zone0', '45000'], ['thermal_zone1', '61500'], ['cooling_device0', '99000']]) {
    fs.mkdirSync(path.join(root, z));
    fs.writeFileSync(path.join(root, z, 'temp'), t);
  }
  assert.equal(m.readThermal(root), 61.5);
  assert.equal(m.cpuTempLevel(61.5), m.Level.OK);
  assert.equal(m.cpuTempLevel(85), m.Level.WARNING);
  assert.equal(m.cpuTempLevel(97), m.Level.CRITICAL);
  assert.equal(m.cpuTempLevel(null), m.Level.UNAVAILABLE);
});

test('capture devuelve datos coherentes del equipo real', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kb-cap-'));
  const s = await m.capture({ appVersion: '1.0.0', startedAt: Date.now() - 5000, dataPath: dir, cachePath: dir, engine: 'test' });
  assert.ok(s.ramTotal > 0 && s.ramAvailable > 0 && s.ramAvailable <= s.ramTotal);
  assert.ok(s.storageTotal > 0);
  assert.ok(s.appUptimeMs >= 5000);
  assert.ok(s.cpuCores > 0);
});

test('conectividad: tipo de red, interfaz activa y URL de prueba', () => {
  assert.equal(conn.transportOf('enp3s0'), 'Ethernet');
  assert.equal(conn.transportOf('wlp2s0'), 'Wi-Fi');
  assert.equal(conn.transportOf('wwan0'), 'Datos móviles');
  assert.equal(conn.transportOf('foo0'), 'Otra red');
  const lo = [{ family: 'IPv4', address: '127.0.0.1', internal: true }];
  assert.equal(conn.activeInterface({ lo }), null);
  assert.equal(conn.state({ lo }), conn.State.NO_NETWORK);
  const eth = [{ family: 'IPv4', address: '192.168.1.5', internal: false }];
  assert.equal(conn.activeInterface({ lo, docker0: eth, wlan0: eth, eno1: eth }).name, 'eno1');
  assert.equal(conn.activeInterface({ eth0: [{ family: 'IPv4', address: '169.254.1.1', internal: false }] }), null);
  assert.equal(conn.transport({ lo, wlan0: eth }), 'Wi-Fi');
  assert.equal(conn.probeUrl('https://t.test/check-in?sede=3&token=x#f'), 'https://t.test/check-in');
});

test('probeServer: <500 disponible, 500 con error, sin servidor no responde', async () => {
  let status = 200;
  let seen = '';
  const srv = http.createServer((req, res) => { seen = `${req.method} ${req.url}`; res.statusCode = status; res.end(); });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const url = `http://127.0.0.1:${srv.address().port}/x?sede=3`;
  let r = await conn.probeServer(url);
  assert.equal(r.status, conn.Server.OK);
  assert.equal(seen, 'HEAD /x'); // sin parámetros
  status = 404;
  assert.equal((await conn.probeServer(url)).status, conn.Server.OK);
  status = 503;
  r = await conn.probeServer(url);
  assert.equal(r.status, conn.Server.ERROR);
  assert.equal(r.detail, 'HTTP 503');
  assert.equal(conn.getLastServerCheck().status, conn.Server.ERROR);
  await new Promise((res) => srv.close(res));
  r = await conn.probeServer(url, 1000);
  assert.equal(r.status, conn.Server.UNREACHABLE);
  assert.equal((await conn.probeServer('no es url')).status, conn.Server.UNREACHABLE);
});
