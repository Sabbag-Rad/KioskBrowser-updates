'use strict';
/*
 * Informe de diagnóstico (equivalente a DiagnosticExporter.kt): TXT, JSON o ZIP con ambos.
 * Usa solo los registros que el administrador seleccionó y solo las secciones que marcó. Nunca incluye PIN,
 * cookies, tokens, contenido de formularios, parámetros de URL ni datos del almacenamiento de la página.
 */
const fs = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');
const { redactBody, detailText, formatTime, CATEGORY } = require('./errorlog');
const monitor = require('./monitor');

const SECTIONS = Object.freeze({
  ERRORS: 'Errores seleccionados',
  WARNINGS: 'Advertencias seleccionadas',
  DEVICE: 'Información del dispositivo',
  APP: 'Información de la aplicación',
  CONNECTIVITY: 'Estado de conectividad',
  STORAGE: 'Almacenamiento',
  MEMORY: 'Memoria',
  WEBVIEW: 'Motor de la página (Chromium)',
});
const SECTION_KEYS = Object.keys(SECTIONS);

/** Categorías que indican un problema del motor de la página. */
const ENGINE_CATEGORIES = new Set(['RENDERER', 'LOAD', 'STARTUP']);

/** Sin parámetros ni fragmento: la sede, el ID o cualquier token no salen del equipo. */
const cleanUrl = (url) => String(url ?? '').split('#')[0].split('?')[0];

const p2 = (n) => String(n).padStart(2, '0');
function baseName(ms) {
  const d = new Date(ms);
  return `KioskBrowser_Diagnostic_${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())}_${p2(d.getHours())}${p2(d.getMinutes())}`;
}

function formatBytes(b) {
  if (b < 1024) return `${b} B`;
  const units = ['KB', 'MB', 'GB', 'TB'];
  let v = b / 1024;
  let i = 0;
  while (v >= 1024 && i < units.length - 1) { v /= 1024; i++; }
  return `${v.toFixed(1)} ${units[i]}`;
}

/** Solo los registros seleccionados cuya gravedad corresponde a las secciones marcadas, otra vez sin datos sensibles. */
function entries(r, sections) {
  const has = (s) => sections.has(s);
  return r.selected
    .filter((e) => (e.severity === 'WARNING' ? has('WARNINGS') : has('ERRORS')))
    .map((e) => ({ ...e, description: redactBody(e.description), url: redactBody(e.url), details: redactBody(e.details) }));
}

function batteryText(d) {
  const b = d.battery;
  if (!b) return 'No disponible (equipo sin batería)';
  return [b.percent != null ? `${b.percent} %` : 'nivel no disponible', b.charging, b.tempC != null ? `${b.tempC} °C` : 'temperatura no disponible'].join(' · ');
}

const serverText = (r) => (r.serverCheck ? `${r.serverCheck.status.label} (${r.serverCheck.detail}, ${formatTime(r.serverCheck.time)})` : 'No comprobado');

/** Líneas para la pantalla de confirmación previa a guardar. */
function summary(r, sections) {
  const records = entries(r, sections);
  const lines = ['Datos generales: aplicación, versión, fecha, fabricante, modelo y versión del sistema'];
  for (const k of SECTION_KEYS) if (k !== 'ERRORS' && k !== 'WARNINGS' && sections.has(k)) lines.push(SECTIONS[k]);
  const errs = records.filter((e) => e.severity !== 'WARNING').length;
  lines.push(
    records.length === 0
      ? 'Sin registros de errores'
      : `${records.length} registros seleccionados (${errs} errores, ${records.length - errs} advertencias)`,
  );
  return lines;
}

function toTxt(r, sections) {
  const d = r.device;
  let out = 'DIAGNÓSTICO DE KIOSKBROWSER\n';
  const section = (t) => { out += `\n== ${t} ==\n`; };
  const line = (k, v) => { out += `${k}: ${v}\n`; };
  line('Generado', formatTime(r.generatedAt));
  line('Aplicación', `KioskBrowser ${d.appVersion}`);
  line('Dispositivo', `${d.manufacturer} ${d.model}`);
  line('Sistema', `${d.osVersion} (kernel ${d.kernel}, ${d.arch})`);

  if (sections.has('DEVICE')) {
    section('Información del dispositivo');
    line('Fabricante', d.manufacturer);
    line('Modelo', d.model);
    line('Tiempo desde el inicio del equipo', monitor.formatUptime(d.deviceUptimeMs));
    line('Batería', batteryText(d));
    line('Temperatura del sistema', d.thermalC != null ? `${d.thermalC.toFixed(1)} °C` : 'No disponible');
    line('CPU', d.cpuPct != null ? `${d.cpuPct} % (${d.cpuCores} núcleos)` : `${d.cpuCores} núcleos`);
  }
  if (sections.has('APP')) {
    section('Información de la aplicación');
    line('Versión', d.appVersion);
    line('Funcionando desde hace', monitor.formatUptime(d.appUptimeMs));
    line('URL del turnero (sin parámetros)', cleanUrl(r.targetUrl));
  }
  if (sections.has('MEMORY')) {
    section('Memoria');
    line('RAM total', formatBytes(d.ramTotal));
    line('RAM disponible', formatBytes(d.ramAvailable));
    line('RAM usada (aprox.)', `${formatBytes(monitor.ramUsed(d))} (${monitor.ramUsedPct(d)} %)`);
    line('Estado', monitor.ramLevel(d).label);
  }
  if (sections.has('STORAGE')) {
    section('Almacenamiento');
    line('Total', formatBytes(d.storageTotal));
    line('Libre', `${formatBytes(d.storageFree)} (${monitor.storageFreePct(d)} %)`);
    line('Usado', formatBytes(monitor.storageUsed(d)));
    line('Caché de la app', d.cacheBytes != null ? formatBytes(d.cacheBytes) : 'No disponible');
    line('Estado', monitor.storageLevel(d).label);
  }
  if (sections.has('CONNECTIVITY')) {
    section('Conectividad');
    line('Estado de red', r.connectivity.label);
    line('Tipo de conexión', r.transport ?? 'Ninguna');
    line('Acceso a Internet', r.connectivity.name === 'ONLINE' ? 'Sí' : 'No');
    line('Servidor del turnero', serverText(r));
  }
  if (sections.has('WEBVIEW')) {
    section('Motor de la página (Chromium)');
    line('Versión del motor', d.engine);
    line('Estado del navegador', r.browserState);
    const e = r.lastEngineError;
    line('Último error del motor', e ? `${formatTime(e.time)} · ${CATEGORY[e.category]} · ${redactBody(e.description)}` : 'Ninguno');
  }
  const records = entries(r, sections);
  section(`Registros seleccionados (${records.length})`);
  if (records.length === 0) out += 'Sin registros de errores.\n';
  for (const e of records) out += `\n${detailText(e)}`;
  return out;
}

function toJson(r, sections) {
  const d = r.device;
  const o = {
    generatedAt: formatTime(r.generatedAt),
    sections: SECTION_KEYS.filter((k) => sections.has(k)),
    general: { app: 'KioskBrowser', appVersion: d.appVersion, manufacturer: d.manufacturer, model: d.model, osVersion: d.osVersion, kernel: d.kernel, arch: d.arch },
  };
  if (sections.has('DEVICE')) {
    o.device = {
      uptimeMs: d.deviceUptimeMs,
      battery: d.battery ? { percent: d.battery.percent, charging: d.battery.charging, temperatureC: d.battery.tempC } : null,
      temperatureC: d.thermalC,
      cpuPercent: d.cpuPct,
      cpuCores: d.cpuCores,
    };
  }
  if (sections.has('APP')) o.app = { version: d.appVersion, uptimeMs: d.appUptimeMs, targetUrl: cleanUrl(r.targetUrl) };
  if (sections.has('MEMORY')) {
    o.memory = { totalBytes: d.ramTotal, availableBytes: d.ramAvailable, usedPct: monitor.ramUsedPct(d), lowMemory: d.lowMemory, level: monitor.ramLevel(d).name };
  }
  if (sections.has('STORAGE')) {
    o.storage = { totalBytes: d.storageTotal, freeBytes: d.storageFree, cacheBytes: d.cacheBytes ?? null, level: monitor.storageLevel(d).name };
  }
  if (sections.has('CONNECTIVITY')) {
    o.connectivity = {
      state: r.connectivity.name,
      transport: r.transport ?? null,
      internet: r.connectivity.name === 'ONLINE',
      server: r.serverCheck ? { status: r.serverCheck.status.name, detail: r.serverCheck.detail, checkedAt: formatTime(r.serverCheck.time) } : null,
    };
  }
  if (sections.has('WEBVIEW')) {
    const e = r.lastEngineError;
    o.webview = {
      version: d.engine,
      browserState: r.browserState,
      lastEngineError: e ? { time: formatTime(e.time), category: e.category, description: redactBody(e.description) } : null,
    };
  }
  o.records = entries(r, sections).map((e) => ({
    id: e.id, ts: e.time, cat: e.category, sev: e.severity, desc: e.description, url: e.url, code: e.code,
    det: e.details, app: e.appVersion, os: e.osVersion, dev: e.device,
  }));
  return JSON.stringify(o, null, 2);
}

// ---------------------------------------------------------------- ZIP (zlib de Node: sin dependencias)

function zipFile(name, data) {
  const nameBuf = Buffer.from(name, 'utf8');
  const raw = Buffer.from(data, 'utf8');
  const comp = zlib.deflateRawSync(raw);
  const crc = zlib.crc32(raw);
  const local = Buffer.alloc(30);
  local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(20, 4); local.writeUInt16LE(0x0800, 6); local.writeUInt16LE(8, 8);
  local.writeUInt32LE(crc, 14); local.writeUInt32LE(comp.length, 18); local.writeUInt32LE(raw.length, 22); local.writeUInt16LE(nameBuf.length, 26);
  return { nameBuf, crc, size: raw.length, csize: comp.length, bytes: Buffer.concat([local, nameBuf, comp]) };
}

/** ZIP con el informe en ambos formatos. */
function makeZip(base, txt, json) {
  const files = [zipFile(`${base}.txt`, txt), zipFile(`${base}.json`, json)];
  const parts = [];
  const central = [];
  let offset = 0;
  for (const f of files) {
    const c = Buffer.alloc(46);
    c.writeUInt32LE(0x02014b50, 0); c.writeUInt16LE(20, 4); c.writeUInt16LE(20, 6); c.writeUInt16LE(0x0800, 8); c.writeUInt16LE(8, 10);
    c.writeUInt32LE(f.crc, 16); c.writeUInt32LE(f.csize, 20); c.writeUInt32LE(f.size, 24); c.writeUInt16LE(f.nameBuf.length, 28);
    c.writeUInt32LE(offset, 42);
    central.push(Buffer.concat([c, f.nameBuf]));
    parts.push(f.bytes);
    offset += f.bytes.length;
  }
  const cd = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(files.length, 8); end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(cd.length, 12); end.writeUInt32LE(offset, 16);
  return Buffer.concat([...parts, cd, end]);
}

/** Nombres de los archivos de un ZIP (para las pruebas). */
function zipNames(buf) {
  const names = [];
  let off = buf.readUInt32LE(buf.length - 6);
  while (buf.readUInt32LE(off) === 0x02014b50) {
    const n = buf.readUInt16LE(off + 28);
    names.push(buf.toString('utf8', off + 46, off + 46 + n));
    off += 46 + n + buf.readUInt16LE(off + 30) + buf.readUInt16LE(off + 32);
  }
  return names;
}

// ---------------------------------------------------------------- destino del archivo

/** Memorias USB montadas en /media/<usuario>/*, con permiso de escritura. */
function findUsbDirs(mediaRoot) {
  let names;
  try { names = fs.readdirSync(mediaRoot); } catch { return []; }
  return names
    .map((n) => path.join(mediaRoot, n))
    .filter((p) => {
      try { fs.accessSync(p, fs.constants.W_OK); return fs.statSync(p).isDirectory(); } catch { return false; }
    });
}

const FORMATS = Object.freeze({ txt: 'txt', json: 'json', zip: 'zip' });

/**
 * Guarda el informe en la primera memoria USB montada; si no hay, en la carpeta de datos de la app (donde
 * solo queda la última exportación). Devuelve { path, location, content } (content = texto para copiar).
 */
function writeReport({ report, sections, format, usbDirs, fallbackDir }) {
  if (!Object.hasOwn(FORMATS, format)) throw new Error('Formato no válido');
  const base = baseName(report.generatedAt);
  const txt = toTxt(report, sections);
  const json = toJson(report, sections);
  const usb = usbDirs[0];
  const dir = usb ?? path.join(fallbackDir, 'exports');
  if (!usb) fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const file = path.join(dir, `${base}.${format}`);
  const data = format === 'txt' ? txt : format === 'json' ? json : makeZip(base, txt, json);
  fs.writeFileSync(file, data, { mode: 0o600 });
  return { path: file, location: usb ? 'usb' : 'app', content: format === 'json' ? json : txt };
}

module.exports = {
  SECTIONS, SECTION_KEYS, ENGINE_CATEGORIES, cleanUrl, baseName, formatBytes, entries, summary, toTxt, toJson,
  makeZip, zipNames, findUsbDirs, writeReport,
};
