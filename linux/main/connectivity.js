'use strict';
/*
 * Conectividad (equivalente a ConnectivityMonitor.kt). Tres niveles: hay red / hay Internet / responde el
 * servidor del turnero. El estado de la red se lee de las interfaces locales (sin tráfico); el servidor y
 * la salida a Internet se comprueban solo a pedido (error de carga o diagnóstico), nunca de forma periódica.
 */
const http = require('node:http');
const https = require('node:https');
const net = require('node:net');
const os = require('node:os');

const State = Object.freeze({
  NO_NETWORK: { name: 'NO_NETWORK', label: 'Sin red' },
  NO_INTERNET: { name: 'NO_INTERNET', label: 'Conectado a la red, sin acceso a Internet' },
  ONLINE: { name: 'ONLINE', label: 'Conectado a Internet' },
});
const Server = Object.freeze({
  OK: { name: 'OK', label: 'Disponible' },
  ERROR: { name: 'ERROR', label: 'Responde con error' },
  UNREACHABLE: { name: 'UNREACHABLE', label: 'No responde' },
});

const TIMEOUT_MS = 5_000;
const VIRTUAL = /^(lo|docker|veth|br-|virbr|vmnet|tun|tap|zt|tailscale)/;

/** Tipo de conexión según el nombre de la interfaz (convención de systemd/udev). */
function transportOf(name) {
  if (/^(en|eth)/.test(name)) return 'Ethernet';
  if (/^(wl|wlan)/.test(name)) return 'Wi-Fi';
  if (/^ww/.test(name)) return 'Datos móviles';
  return 'Otra red';
}

/** Interfaz activa con dirección utilizable (prefiere Ethernet). null si no hay red. */
function activeInterface(ifaces = os.networkInterfaces()) {
  const usable = Object.entries(ifaces)
    .filter(([name]) => !VIRTUAL.test(name))
    .filter(([, list]) =>
      (list ?? []).some(
        (a) => !a.internal && ((a.family === 'IPv4' && !a.address.startsWith('169.254.')) || (a.family === 'IPv6' && !a.address.toLowerCase().startsWith('fe80'))),
      ),
    )
    .map(([name, list]) => ({ name, transport: transportOf(name), address: list.find((a) => a.family === 'IPv4')?.address ?? '' }));
  usable.sort((a, b) => (a.transport === 'Ethernet' ? 0 : 1) - (b.transport === 'Ethernet' ? 0 : 1));
  return usable[0] ?? null;
}

let internetKnownDown = false; // lo fija una comprobación puntual fallida; se limpia con cualquier éxito
let lastServerCheck = null;

function state(ifaces) {
  if (!activeInterface(ifaces)) return State.NO_NETWORK;
  return internetKnownDown ? State.NO_INTERNET : State.ONLINE;
}

function transport(ifaces) {
  return activeInterface(ifaces)?.transport ?? null;
}

/** URL que se comprueba: la del turnero sin parámetros ni fragmento (no se envían sede, ID ni datos). */
function probeUrl(targetUrl) {
  const u = new URL(targetUrl);
  u.search = '';
  u.hash = '';
  return u.toString();
}

/** Una petición HEAD liviana con tiempo de espera. Cualquier respuesta < 500 significa que el servidor vive. */
function probeServer(targetUrl, timeoutMs = TIMEOUT_MS) {
  return new Promise((resolve) => {
    const finish = (status, detail) => {
      lastServerCheck = { status, detail, time: Date.now() };
      if (status !== Server.UNREACHABLE) internetKnownDown = false;
      resolve(lastServerCheck);
    };
    let url;
    try { url = probeUrl(targetUrl); } catch { return finish(Server.UNREACHABLE, 'URLInvalida'); }
    const lib = url.startsWith('https:') ? https : http;
    const req = lib.request(url, { method: 'HEAD', timeout: timeoutMs, headers: { 'User-Agent': 'KioskBrowser' } }, (res) => {
      res.resume();
      finish(res.statusCode < 500 ? Server.OK : Server.ERROR, `HTTP ${res.statusCode}`);
    });
    req.on('timeout', () => req.destroy(Object.assign(new Error('timeout'), { code: 'ETIMEDOUT' })));
    req.on('error', (e) => finish(Server.UNREACHABLE, e.code ?? e.name ?? 'Error'));
    req.end();
  });
}

/** ¿Hay salida a Internet? Un TCP a api.github.com:443 (el mismo host de las actualizaciones). Solo a pedido. */
function probeInternet(timeoutMs = 3_000, host = 'api.github.com', port = 443) {
  return new Promise((resolve) => {
    const s = net.connect({ host, port, timeout: timeoutMs });
    const done = (ok) => {
      s.destroy();
      internetKnownDown = !ok;
      resolve(ok);
    };
    s.once('connect', () => done(true));
    s.once('timeout', () => done(false));
    s.once('error', () => done(false));
  });
}

/** Avisa solo cuando cambia el estado de la red local. Consulta interfaces (sin tráfico) cada pocos segundos. */
class ConnectivityMonitor {
  constructor(onChange, intervalMs = 5_000) {
    this.onChange = onChange;
    this.intervalMs = intervalMs;
    this.last = null;
    this.timer = null;
  }

  start() {
    if (this.timer) return;
    this.tick();
    this.timer = setInterval(() => this.tick(), this.intervalMs);
    this.timer.unref?.();
  }

  stop() {
    clearInterval(this.timer);
    this.timer = null;
  }

  tick() {
    const now = state();
    if (now !== this.last) {
      this.last = now;
      this.onChange(now);
    }
  }
}

module.exports = {
  State, Server, transportOf, activeInterface, state, transport, probeUrl, probeServer, probeInternet,
  ConnectivityMonitor, getLastServerCheck: () => lastServerCheck,
  _resetForTests: () => { internetKnownDown = false; lastServerCheck = null; },
};
