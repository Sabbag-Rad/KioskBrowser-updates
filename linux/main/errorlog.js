'use strict';
/*
 * Registro de errores propio de KioskBrowser (equivalente a ErrorLogManager.kt).
 * Un archivo JSON Lines en userData (0600). Sin base de datos.
 * Privacidad: no guarda cookies, contraseñas, PIN, tokens ni el contenido de los formularios.
 */
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const SEVERITY = { CRITICAL: 'Crítico', ERROR: 'Error', WARNING: 'Advertencia' };
const CATEGORY = {
  NETWORK: 'Conexión', DNS: 'DNS', TIMEOUT: 'Tiempo de espera', HTTP: 'HTTP', SSL: 'SSL',
  LOAD: 'Carga de página', RESOURCE: 'Recursos', JAVASCRIPT: 'JavaScript', RENDERER: 'Renderizador',
  BRIDGE: 'Puente de la página', CRASH: 'Excepción no controlada', STARTUP: 'Inicio del navegador',
  CONFIG: 'Configuración', REMOTE: 'Administración remota', STORAGE: 'Almacenamiento', MEMORY: 'Memoria', UPDATE: 'Actualizaciones',
};

const MAX_RECORDS_OPTIONS = [200, 500, 1000, 2000];
const RETENTION_OPTIONS = [7, 30, 90, 0];
const DEFAULT_POLICY = { maxRecords: 1000, retentionDays: 30 };
const MAX_BYTES = 2_000_000;
const MAX_DETAILS = 4_000;
const MAX_FIELD = 2_000;
const PRUNE_SLACK = 50;
const DEDUP_MS = 30_000;
const DAY_MS = 86_400_000;

// ---------------------------------------------------------------- privacidad (funciones puras)

const SENSITIVE_HEADERS = new Set(['authorization', 'proxy-authorization', 'x-api-key', 'x-auth-token', 'x-csrf-token']);
const SENSITIVE_KEYS =
  'password|passwd|pass|pwd|contrase(?:ñ|n)a|clave|pin|token|access_token|refresh_token|id_token|secret|api_key|apikey|session|sessionid|jsessionid';
const SENSITIVE_JSON = new RegExp(`("(?:${SENSITIVE_KEYS})"\\s*:\\s*)"[^"]*"`, 'gi');
const SENSITIVE_FORM = new RegExp(`((?:^|[&?;\\s])(?:${SENSITIVE_KEYS})=)[^&\\s;]*`, 'gi');

/** Las cookies nunca se guardan; de las credenciales solo se deja ver el tipo ("Bearer eyJ…"). */
function redactHeader(name, value) {
  const n = String(name).toLowerCase();
  if (n === 'cookie' || n === 'set-cookie') return '***';
  value = String(value ?? '');
  if (SENSITIVE_HEADERS.has(n)) return value.length <= 12 ? '***' : `${value.slice(0, 10)}…***`;
  return value;
}

/** Oculta valores de claves sensibles en JSON, formularios y parámetros de URL. */
function redactBody(body) {
  return String(body ?? '').replace(SENSITIVE_JSON, '$1"***"').replace(SENSITIVE_FORM, '$1***');
}

function headersText(obj) {
  if (!obj || typeof obj !== 'object') return '';
  // Electron entrega los valores como arreglos en las cabeceras de respuesta.
  return Object.entries(obj)
    .map(([k, v]) => `${k}: ${redactHeader(k, Array.isArray(v) ? v.join(', ') : v)}`)
    .join('\n');
}

/** host + ruta, sin parámetros: la descripción queda corta y agrupa errores repetidos. */
function shortUrl(url) {
  const noQuery = String(url ?? '').split('?')[0].split('#')[0];
  const i = noQuery.indexOf('://');
  return (i < 0 ? noQuery : noQuery.slice(i + 3)).slice(0, 120);
}

/** Categoría del registro para un código de error de red de Chromium (net::ERR_*). */
function categoryForLoadError(code, online) {
  if (!online) return 'NETWORK'; // sin red fallan todos con el mismo código: es un problema de conexión
  if (code === -105 || code === -137) return 'DNS'; // NAME_NOT_RESOLVED, NAME_RESOLUTION_FAILED
  if (code === -7 || code === -118) return 'TIMEOUT'; // TIMED_OUT, CONNECTION_TIMED_OUT
  if ([-100, -101, -102, -104, -106, -109, -21].includes(code)) return 'NETWORK'; // cerrada, reiniciada, rechazada, fallida, sin Internet, inalcanzable, cambio de red
  if (code <= -200 && code > -300) return 'SSL'; // errores de certificado
  return 'LOAD';
}

// ---------------------------------------------------------------- política, filtros y formato (puras)

function applyPolicy(entries, policy, now) {
  const minTime = policy.retentionDays > 0 ? now - policy.retentionDays * DAY_MS : -Infinity;
  const kept = entries.filter((e) => e.time >= minTime);
  return kept.slice(Math.max(0, kept.length - policy.maxRecords));
}

/** Descarta las líneas más antiguas hasta que el total quepa en maxBytes. */
function capBytes(lines, maxBytes) {
  let total = lines.reduce((s, l) => s + Buffer.byteLength(l) + 1, 0);
  let drop = 0;
  while (total > maxBytes && drop < lines.length) {
    total -= Buffer.byteLength(lines[drop]) + 1;
    drop++;
  }
  return lines.slice(drop);
}

function filterEntries(entries, f = {}) {
  const query = (f.query ?? '').trim().toLowerCase();
  return entries.filter(
    (e) =>
      (f.from == null || e.time >= f.from) &&
      (f.to == null || e.time <= f.to) &&
      (!f.category || e.category === f.category) &&
      (!f.severity || e.severity === f.severity) &&
      (!query || e.description.toLowerCase().includes(query)),
  );
}

function activeFilterCount(f = {}) {
  return [f.from != null, f.to != null, !!f.category, !!f.severity, !!(f.query ?? '').trim()].filter(Boolean).length;
}

/** "yyyy-mm-dd" del selector de fecha → inicio (o fin) de ese día en hora local. */
function localDay(ymd, endOfDay) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(ymd));
  if (!m) return null;
  const [y, mo, d] = [Number(m[1]), Number(m[2]) - 1, Number(m[3])];
  return endOfDay ? new Date(y, mo, d + 1).getTime() - 1 : new Date(y, mo, d).getTime();
}

const pad = (n) => String(n).padStart(2, '0');
function formatTime(ms) {
  const d = new Date(ms);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

function detailText(e) {
  let s = `ID: ${e.id}\nFecha: ${formatTime(e.time)}\nCategoría: ${CATEGORY[e.category] ?? e.category}\n` +
    `Gravedad: ${SEVERITY[e.severity] ?? e.severity}\nDescripción: ${e.description}\n`;
  if (e.url && e.url.trim()) s += `URL: ${e.url}\n`;
  if (e.code && e.code.trim()) s += `Código: ${e.code}\n`;
  s += `Versión: KioskBrowser ${e.appVersion} · ${e.osVersion} · ${e.device}\n`;
  if (e.details && e.details.trim()) s += `\n${e.details}\n`;
  return s;
}

const toJsonObj = (e) => ({
  id: e.id, ts: e.time, cat: e.category, sev: e.severity, desc: e.description, url: e.url, code: e.code,
  det: e.details, app: e.appVersion, os: e.osVersion, dev: e.device,
});

function fromJsonObj(o) {
  if (!o || typeof o.id !== 'string' || !Number.isFinite(o.ts) || !(o.cat in CATEGORY) || !(o.sev in SEVERITY)) return null;
  const s = (v) => (typeof v === 'string' ? v : '');
  return {
    id: o.id, time: o.ts, category: o.cat, severity: o.sev, description: s(o.desc), url: s(o.url), code: s(o.code),
    details: s(o.det), appVersion: s(o.app), osVersion: s(o.os), device: s(o.dev),
  };
}

// ---------------------------------------------------------------- reporte del monitor de la página

const WEB_KEYS = ['kind', 'method', 'url', 'status', 'statusText', 'ms', 'error', 'page', 'requestBodySize', 'requestHeaders', 'responseHeaders', 'responseBody'];

/**
 * Acepta solo lo que envía kiosk_monitor.js: tipos y tamaños acotados, sin claves desconocidas.
 * Devuelve null si el texto no es un reporte válido.
 */
function sanitizeWebReport(text) {
  if (typeof text !== 'string' || text.length > 200_000) return null;
  let o;
  try { o = JSON.parse(text); } catch { return null; }
  if (!o || typeof o !== 'object' || Array.isArray(o)) return null;
  const str = (v, max) => (typeof v === 'string' ? v.slice(0, max) : '');
  const num = (v) => (Number.isFinite(v) ? Math.trunc(v) : 0);
  const hdrs = (h) => {
    const out = {};
    if (h && typeof h === 'object' && !Array.isArray(h)) {
      for (const k of Object.keys(h).slice(0, 60)) out[k.slice(0, 100)] = str(String(h[k]), 1000);
    }
    return out;
  };
  const r = {
    kind: o.kind === 'xhr' ? 'xhr' : 'fetch',
    method: str(o.method, 16).toUpperCase() || 'GET',
    url: str(o.url, 2000),
    status: num(o.status),
    statusText: str(o.statusText, 200),
    page: str(o.page, 2000),
    requestBodySize: num(o.requestBodySize),
    requestHeaders: hdrs(o.requestHeaders),
    responseHeaders: hdrs(o.responseHeaders),
    responseBody: str(o.responseBody, MAX_FIELD),
    error: str(o.error, 500),
  };
  if (Object.hasOwn(o, 'ms')) r.ms = num(o.ms);
  return Object.keys(r).every((k) => WEB_KEYS.includes(k)) ? r : null;
}

function webReportToEntry(r) {
  const target = shortUrl(r.url);
  const section = (name, content) => `\n── ${name} ──\n${content && content.trim() ? content : '(vacío)'}\n`;
  const details =
    `${r.method} ${r.url}\n` +
    (r.status === 0 ? `Sin respuesta: ${r.error || 'conexión fallida'}` : `Estado: ${r.status} ${r.statusText}`) +
    (r.ms !== undefined ? ` · ${r.ms} ms` : '') +
    `\nPágina: ${r.page}\nCuerpo de la petición: ${r.requestBodySize} caracteres (no se guarda)\n` +
    section('Cabeceras de la petición', headersText(r.requestHeaders)) +
    section('Cabeceras de la respuesta', headersText(r.responseHeaders)) +
    section('Respuesta', r.responseBody);
  if (r.status === 0) {
    return { category: 'NETWORK', severity: 'ERROR', description: `Fallo de red · ${r.method} ${target}`, url: r.url, code: '', details };
  }
  return {
    category: 'HTTP', severity: r.status >= 500 ? 'ERROR' : 'WARNING',
    description: `HTTP ${r.status} · ${r.method} ${target}`, url: r.url, code: String(r.status), details,
  };
}

// ---------------------------------------------------------------- registro en disco

class ErrorLog {
  /**
   * @param {string} dir carpeta (userData)
   * @param {{appVersion:string, osVersion:string, device:string, getPolicy:()=>{maxRecords:number,retentionDays:number}, now?:()=>number}} ctx
   */
  constructor(dir, ctx) {
    this.file = path.join(dir, 'error_log.jsonl');
    this.ctx = ctx;
    this.now = ctx.now ?? Date.now;
    this.recent = new Map();
    this.count = -1;
    this.webWindow = [];
    this.prune();
  }

  policy() {
    return this.ctx.getPolicy?.() ?? DEFAULT_POLICY;
  }

  newEntry(category, severity, description, url = '', code = '', details = '') {
    return {
      id: crypto.randomUUID(), time: this.now(), category, severity,
      description: redactBody(description).slice(0, 300),
      url: redactBody(url).slice(0, 500),
      code: String(code).slice(0, 50),
      details: redactBody(details).slice(0, MAX_DETAILS),
      appVersion: this.ctx.appVersion, osVersion: this.ctx.osVersion, device: this.ctx.device,
    };
  }

  isDuplicate(signature, now) {
    const last = this.recent.get(signature);
    if (last !== undefined && now - last < DEDUP_MS) return true;
    this.recent.set(signature, now);
    if (this.recent.size > 50) this.recent.delete(this.recent.keys().next().value);
    return false;
  }

  write(entry) {
    try {
      fs.appendFileSync(this.file, `${JSON.stringify(toJsonObj(entry))}\n`, { mode: 0o600 });
      return true;
    } catch {
      return false;
    }
  }

  /** Registra un evento; los repetidos en 30 s se descartan para no llenar el disco. */
  log(category, severity, description, url = '', code = '', details = '') {
    const entry = this.newEntry(category, severity, description, url, code, details);
    if (this.isDuplicate(`${category}|${entry.description}`, entry.time)) return null;
    if (this.write(entry) && this.count >= 0) this.count++;
    if (this.count > this.policy().maxRecords + PRUNE_SLACK || this.size() > MAX_BYTES) this.prune();
    return entry;
  }

  /** Escritura inmediata sin deduplicar (el proceso va a morir). */
  logNow(category, severity, description, details = '') {
    this.write(this.newEntry(category, severity, description, '', '', details));
  }

  /** Reporte del monitor de la página. Máximo 30 por minuto. */
  addFromWeb(text) {
    const now = this.now();
    this.webWindow = this.webWindow.filter((t) => now - t < 60_000);
    if (this.webWindow.length >= 30) return false;
    this.webWindow.push(now);
    const report = sanitizeWebReport(text);
    if (!report) {
      this.log('BRIDGE', 'WARNING', 'Reporte inválido recibido desde la página');
      return false;
    }
    const e = webReportToEntry(report);
    this.log(e.category, e.severity, e.description, e.url, e.code, e.details);
    return true;
  }

  size() {
    try { return fs.statSync(this.file).size; } catch { return 0; }
  }

  /** Todas las entradas, más recientes primero. */
  load() {
    return this.read().reverse();
  }

  read() {
    let text;
    try { text = fs.readFileSync(this.file, 'utf8'); } catch { return []; }
    const out = [];
    for (const line of text.split('\n')) {
      if (!line.trim()) continue;
      try {
        const e = fromJsonObj(JSON.parse(line));
        if (e) out.push(e);
      } catch { /* línea dañada (corte de luz a mitad de escritura): se ignora */ }
    }
    return out;
  }

  rewrite(entries) {
    const lines = entries.map((e) => JSON.stringify(toJsonObj(e)));
    const tmp = `${this.file}.tmp`;
    fs.writeFileSync(tmp, lines.length ? `${lines.join('\n')}\n` : '', { mode: 0o600 });
    fs.renameSync(tmp, this.file);
    this.count = entries.length;
  }

  /** Aplica la política ahora. Devuelve cuántos registros se eliminaron. */
  prune() {
    const all = this.read();
    const kept = applyPolicy(all, this.policy(), this.now());
    const lines = capBytes(kept.map((e) => JSON.stringify(toJsonObj(e))), MAX_BYTES);
    const final = kept.slice(kept.length - lines.length);
    if (final.length !== all.length) this.rewrite(final);
    this.count = final.length;
    return all.length - final.length;
  }

  remove(ids) {
    const set = new Set(ids);
    const kept = this.read().filter((e) => !set.has(e.id));
    this.rewrite(kept);
    return kept.length;
  }

  clearAll() {
    try { fs.rmSync(this.file, { force: true }); } catch { /* nada que borrar */ }
    this.count = 0;
  }

  stats() {
    return { count: this.read().length, bytes: this.size() };
  }
}

module.exports = {
  SEVERITY, CATEGORY, MAX_RECORDS_OPTIONS, RETENTION_OPTIONS, DEFAULT_POLICY, MAX_BYTES,
  redactHeader, redactBody, headersText, shortUrl, categoryForLoadError, applyPolicy, capBytes, filterEntries, activeFilterCount,
  localDay, formatTime, detailText, toJsonObj, fromJsonObj, sanitizeWebReport, webReportToEntry, ErrorLog,
};
