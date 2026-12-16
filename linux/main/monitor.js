'use strict';
/*
 * Lectura puntual del estado del equipo (equivalente a DeviceMonitor.kt): solo cuando alguien la pide.
 * Sin servicios ni sondeos periódicos. RAM, CPU y disco desde /proc, os y fs.statfs; batería y temperatura
 * desde /sys. Si el equipo no tiene batería (escritorio) se informa "No disponible".
 */
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const Level = Object.freeze({
  OK: { name: 'OK', label: 'Normal' },
  WARNING: { name: 'WARNING', label: 'Advertencia' },
  CRITICAL: { name: 'CRITICAL', label: 'Crítico' },
  UNAVAILABLE: { name: 'UNAVAILABLE', label: 'No disponible' },
});

const RAM_WARNING_PCT = 80;
const RAM_CRITICAL_PCT = 90;
const STORAGE_WARNING_PCT = 15; // % libre
const LOW_STORAGE_BYTES = 200 * 1024 * 1024;
const BATTERY_WARNING_PCT = 20;
const BATTERY_CRITICAL_PCT = 10;
const TEMP_WARNING_C = 45;
const TEMP_CRITICAL_C = 55;
const CPU_TEMP_WARNING_C = 80;
const CPU_TEMP_CRITICAL_C = 95;

const readText = (f) => { try { return fs.readFileSync(f, 'utf8').trim(); } catch { return null; } };

// ---------------------------------------------------------------- parseo (puro)

/** MemTotal y MemAvailable de /proc/meminfo, en bytes. */
function parseMeminfo(text) {
  const get = (k) => {
    const m = new RegExp(`^${k}:\\s+(\\d+)\\s*kB`, 'm').exec(text ?? '');
    return m ? Number(m[1]) * 1024 : null;
  };
  return { total: get('MemTotal'), available: get('MemAvailable') };
}

/** Línea "cpu" de /proc/stat → { idle, total } en ticks. */
function parseCpuStat(text) {
  const m = /^cpu\s+(.+)$/m.exec(text ?? '');
  if (!m) return null;
  const v = m[1].trim().split(/\s+/).map(Number);
  if (v.length < 4 || v.some(Number.isNaN)) return null;
  return { idle: v[3] + (v[4] ?? 0), total: v.slice(0, 8).reduce((a, b) => a + b, 0) };
}

function cpuPercent(a, b) {
  if (!a || !b || b.total <= a.total) return null;
  return Math.round((1 - (b.idle - a.idle) / (b.total - a.total)) * 100);
}

/** Primera batería BAT* de /sys/class/power_supply, o null si el equipo no tiene. */
function readBattery(root = '/sys/class/power_supply') {
  let names;
  try { names = fs.readdirSync(root).filter((n) => /^BAT/.test(n)).sort(); } catch { return null; }
  if (!names.length) return null;
  const dir = path.join(root, names[0]);
  const capacity = Number(readText(path.join(dir, 'capacity')));
  const status = readText(path.join(dir, 'status'));
  const temp = Number(readText(path.join(dir, 'temp')));
  return {
    percent: Number.isFinite(capacity) && readText(path.join(dir, 'capacity')) !== null ? capacity : null,
    charging: { Charging: 'Cargando', Full: 'Carga completa', Discharging: 'Sin cargar', 'Not charging': 'Sin cargar' }[status] ?? 'Desconocido',
    tempC: Number.isFinite(temp) && temp > 0 && readText(path.join(dir, 'temp')) !== null ? temp / 10 : null, // décimas de grado
  };
}

/** Temperatura más alta de /sys/class/thermal (milésimas de grado → °C), o null. */
function readThermal(root = '/sys/class/thermal') {
  let zones;
  try { zones = fs.readdirSync(root).filter((n) => /^thermal_zone\d+$/.test(n)); } catch { return null; }
  const temps = zones
    .map((z) => readText(path.join(root, z, 'temp')))
    .filter((t) => t !== null)
    .map((t) => Number(t) / 1000)
    .filter((t) => Number.isFinite(t) && t > 0 && t < 150);
  return temps.length ? Math.max(...temps) : null;
}

function dirSize(dir) {
  let total = 0;
  let entries;
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return 0; }
  for (const e of entries) {
    const p = path.join(dir, e.name);
    try {
      if (e.isDirectory()) total += dirSize(p);
      else if (e.isFile()) total += fs.statSync(p).size;
    } catch { /* archivo que desaparece mientras se mide */ }
  }
  return total;
}

/** "2 d 3 h 15 min", "3 h 15 min" o "15 min". */
function formatUptime(ms) {
  const minutes = Math.floor(ms / 60_000);
  const days = Math.floor(minutes / 1_440);
  const hours = Math.floor((minutes % 1_440) / 60);
  const mins = minutes % 60;
  if (days > 0) return `${days} d ${hours} h ${mins} min`;
  if (hours > 0) return `${hours} h ${mins} min`;
  return `${mins} min`;
}

// ---------------------------------------------------------------- niveles (puros)

const ramUsed = (s) => s.ramTotal - s.ramAvailable;
const ramUsedPct = (s) => (s.ramTotal > 0 ? Math.floor((ramUsed(s) * 100) / s.ramTotal) : 0);
const storageUsed = (s) => s.storageTotal - s.storageFree;
const storageFreePct = (s) => (s.storageTotal > 0 ? Math.floor((s.storageFree * 100) / s.storageTotal) : 0);

function ramLevel(s) {
  if (s.ramTotal <= 0) return Level.UNAVAILABLE;
  if (s.lowMemory || ramUsedPct(s) >= RAM_CRITICAL_PCT) return Level.CRITICAL;
  return ramUsedPct(s) >= RAM_WARNING_PCT ? Level.WARNING : Level.OK;
}

function storageLevel(s) {
  if (s.storageTotal <= 0) return Level.UNAVAILABLE;
  if (s.storageFree < LOW_STORAGE_BYTES) return Level.CRITICAL;
  return storageFreePct(s) < STORAGE_WARNING_PCT ? Level.WARNING : Level.OK;
}

function batteryLevel(b) {
  if (!b || b.percent == null) return Level.UNAVAILABLE;
  if (b.charging === 'Cargando' || b.charging === 'Carga completa') return Level.OK;
  if (b.percent <= BATTERY_CRITICAL_PCT) return Level.CRITICAL;
  return b.percent <= BATTERY_WARNING_PCT ? Level.WARNING : Level.OK;
}

function temperatureLevel(tempC) {
  if (tempC == null) return Level.UNAVAILABLE;
  if (tempC >= TEMP_CRITICAL_C) return Level.CRITICAL;
  return tempC >= TEMP_WARNING_C ? Level.WARNING : Level.OK;
}

function cpuTempLevel(tempC) {
  if (tempC == null) return Level.UNAVAILABLE;
  if (tempC >= CPU_TEMP_CRITICAL_C) return Level.CRITICAL;
  return tempC >= CPU_TEMP_WARNING_C ? Level.WARNING : Level.OK;
}

// ---------------------------------------------------------------- captura

function osName() {
  const m = /^PRETTY_NAME="?([^"\n]+)"?/m.exec(readText('/etc/os-release') ?? '');
  return m ? m[1] : `${os.type()} ${os.release()}`;
}

function machine() {
  const dmi = (f) => readText(`/sys/class/dmi/id/${f}`);
  const vendor = dmi('sys_vendor');
  const model = dmi('product_name') ?? readText('/proc/device-tree/model')?.replace(/\0/g, '');
  return { manufacturer: vendor ?? 'Desconocido', model: model ?? os.arch() };
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * @param {{appVersion:string, startedAt:number, dataPath:string, cachePath:string, engine:string}} ctx
 */
async function capture(ctx) {
  const mem = parseMeminfo(readText('/proc/meminfo'));
  const ramTotal = mem.total ?? os.totalmem();
  const ramAvailable = mem.available ?? os.freemem();
  const cpuA = parseCpuStat(readText('/proc/stat'));
  await sleep(250);
  const cpuB = parseCpuStat(readText('/proc/stat'));
  let storageTotal = 0;
  let storageFree = 0;
  try {
    const st = fs.statfsSync(ctx.dataPath);
    storageTotal = st.blocks * st.bsize;
    storageFree = st.bavail * st.bsize;
  } catch { /* sin datos de disco */ }
  const { manufacturer, model } = machine();
  return {
    manufacturer, model,
    osVersion: osName(),
    kernel: os.release(),
    arch: os.arch(),
    appVersion: ctx.appVersion,
    engine: ctx.engine,
    deviceUptimeMs: Math.round(os.uptime() * 1000),
    appUptimeMs: Date.now() - ctx.startedAt,
    ramTotal, ramAvailable, lowMemory: false,
    storageTotal, storageFree,
    cacheBytes: dirSize(ctx.cachePath),
    battery: readBattery(),
    thermalC: readThermal(),
    cpuPct: cpuPercent(cpuA, cpuB),
    cpuCores: os.cpus().length,
    load1: Math.round(os.loadavg()[0] * 100) / 100,
  };
}

module.exports = {
  Level, RAM_WARNING_PCT, RAM_CRITICAL_PCT, STORAGE_WARNING_PCT, LOW_STORAGE_BYTES, BATTERY_WARNING_PCT,
  BATTERY_CRITICAL_PCT, TEMP_WARNING_C, TEMP_CRITICAL_C, CPU_TEMP_WARNING_C, CPU_TEMP_CRITICAL_C,
  parseMeminfo, parseCpuStat, cpuPercent, readBattery, readThermal, dirSize, formatUptime,
  ramUsed, ramUsedPct, storageUsed, storageFreePct, ramLevel, storageLevel, batteryLevel, temperatureLevel,
  cpuTempLevel, capture,
};
