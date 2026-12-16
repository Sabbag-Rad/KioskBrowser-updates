'use strict';
/*
 * Configuración del kiosko (equivalente a ConfigManager.kt). Lógica pura: no depende de Electron.
 * El PIN nunca se guarda en claro: se guarda un hash scrypt con sal.
 */
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const DEFAULT_URL = 'https://checkin.sabbagradiologos.com/frontdesk/check-in/welcome';
const DEFAULT_PIN = '1234';
const DEFAULT_SETTINGS_KEY = 'F2';
const DEFAULT_EXIT_KEY = 'F12';
const ORIENTATIONS = ['keep', 'normal', 'left', 'right', 'inverted'];
const THEMES = ['system', 'light', 'dark'];
const ZOOMS = [100, 110, 125, 150, 175, 200]; // % de zoom permitido para el turnero

const DEFAULTS = Object.freeze({
  targetUrl: DEFAULT_URL,
  sede: '',
  deviceId: '',
  qaMode: false,
  customParams: '',
  pinRecord: null, // null = vale el PIN por defecto de Android (1234)
  exitKey: DEFAULT_EXIT_KEY,
  settingsKey: DEFAULT_SETTINGS_KEY,
  showProgress: true,
  orientation: 'keep', // no tocar el giro que ya tenga el sistema
  theme: 'system',
  zoom: 100, // % de zoom de la página del turnero
  logMaxRecords: 1000,
  logRetentionDays: 30,
  remoteEnabled: true, // último estado «habilitado» recibido de la administración remota (se aplica aunque no haya red)
  updateStatusSeen: '', // hora del último status.json de actualización ya registrado en el centro de errores
});

/** ID de kiosko: obligatorio, igual que el formato que valida Supabase (supabase/CONTRATO.md). */
const DEVICE_ID_RE = /^[A-Za-z0-9._-]{1,40}$/;
const DEVICE_ID_MSG = 'El ID de kiosko es obligatorio (letras, números, punto, guion o guion bajo; máx. 40)';

/** Pantalla de configuración inicial: ID de kiosko (obligatorio) y sede (opcional). */
function validateSetup(input) {
  const i = input && typeof input === 'object' ? input : {};
  const deviceId = typeof i.deviceId === 'string' ? i.deviceId.trim() : '';
  const sede = typeof i.sede === 'string' ? i.sede.trim() : '';
  const errors = {};
  if (!DEVICE_ID_RE.test(deviceId)) errors.deviceId = DEVICE_ID_MSG;
  if (sede.length > 80) errors.sede = 'La sede admite 80 caracteres como máximo';
  const ok = Object.keys(errors).length === 0;
  return { ok, errors, value: ok ? { deviceId, sede } : null };
}

// ---------------------------------------------------------------- URL y parámetros

/** Agrega https:// si falta el esquema; null si no es una URL http(s) válida. */
function normalizeUrl(raw) {
  let url = String(raw ?? '').trim();
  if (url && !url.includes('://')) url = `https://${url}`;
  try {
    const u = new URL(url);
    if ((u.protocol !== 'http:' && u.protocol !== 'https:') || !u.hostname) return null;
    return url;
  } catch {
    return null;
  }
}

/** "a=1&b=2" o una pareja por línea. Ignora entradas sin clave o sin valor. */
function parseParams(raw) {
  const map = new Map();
  for (const piece of String(raw ?? '').split(/[\n&]/)) {
    const entry = piece.trim();
    if (!entry) continue;
    const i = entry.indexOf('=');
    const key = (i < 0 ? entry : entry.slice(0, i)).trim();
    const value = i < 0 ? '' : entry.slice(i + 1).trim();
    if (key && value) map.set(key, value);
  }
  return map;
}

/** sede y kiosk_id primero, luego los adicionales (que pueden sobrescribirlos). Un campo vacío no se envía. */
function buildParams(sede, kioskId, custom) {
  const map = new Map();
  if (String(sede ?? '').trim()) map.set('sede', String(sede).trim());
  if (String(kioskId ?? '').trim()) map.set('kiosk_id', String(kioskId).trim());
  for (const [k, v] of parseParams(custom)) map.set(k, v);
  return map;
}

/**
 * base + parámetros como query, sin claves repetidas: un parámetro configurado reemplaza al de la URL
 * base con la misma clave; los demás de la base se conservan (con todos sus valores).
 */
function buildUrl(base, params) {
  const u = new URL(base);
  const sp = new URLSearchParams();
  for (const [k, v] of u.searchParams) if (!params.has(k)) sp.append(k, v);
  for (const [k, v] of params) sp.append(k, v);
  u.search = sp.toString();
  return u.toString();
}

/** Los mismos parámetros que recibe la página (para el puente AndroidConfig). */
function effectiveParams(targetUrl, sede, deviceId, customParams) {
  const url = normalizeUrl(targetUrl);
  if (!url) return {};
  const u = new URL(buildUrl(url, buildParams(sede, deviceId, customParams)));
  const out = {};
  for (const [k, v] of u.searchParams) if (!(k in out)) out[k] = v;
  return out;
}

/** Android permite http y https en cualquier host y bloquea otros esquemas (intent:, tel:, file:…). */
function isAllowedNavigation(url) {
  try {
    const u = new URL(url);
    return u.protocol === 'http:' || u.protocol === 'https:';
  } catch {
    return false;
  }
}

// ---------------------------------------------------------------- teclas (accelerators de Electron)

const KEY_RE = new RegExp(
  '^(?:(?:Ctrl|Alt|Shift|Meta)\\+)*(?:F(?:[1-9]|1\\d|2[0-4])|[A-Z0-9]|Insert|Delete|Home|End|PageUp|PageDown|' +
    'Up|Down|Left|Right|Space|Pause|ScrollLock|PrintScreen|Enter|Backspace)$',
);

function isValidAccelerator(a) {
  if (typeof a !== 'string' || a.length > 40 || !KEY_RE.test(a)) return false;
  const parts = a.split('+');
  return new Set(parts).size === parts.length; // sin modificadores repetidos
}

const KEY_ALIASES = {
  ArrowUp: 'Up', ArrowDown: 'Down', ArrowLeft: 'Left', ArrowRight: 'Right', ' ': 'Space',
};

/** Convierte un evento de teclado (KeyboardEvent o input de before-input-event) en un accelerator. */
function eventToAccelerator(ev) {
  let key = KEY_ALIASES[ev.key] ?? ev.key;
  if (typeof key !== 'string' || !key) return null;
  if (key.length === 1) key = key.toUpperCase();
  const mods = [];
  if (ev.control || ev.ctrlKey) mods.push('Ctrl');
  if (ev.alt || ev.altKey) mods.push('Alt');
  if (ev.shift || ev.shiftKey) mods.push('Shift');
  if (ev.meta || ev.metaKey) mods.push('Meta');
  const accel = [...mods, key].join('+');
  return isValidAccelerator(accel) ? accel : null;
}

function matchAccelerator(accel, input) {
  return eventToAccelerator(input) === accel;
}

// Atajos del navegador que el turnero no debe permitir (zoom, recargar, atrás/adelante, imprimir, DevTools…).
const BLOCKED_SHORTCUTS = new Set([
  'Ctrl+R', 'Ctrl+Shift+R', 'F5', 'Ctrl+F5',
  'Alt+Left', 'Alt+Right',
  'Ctrl+P', 'Ctrl+S', 'Ctrl+O', 'Ctrl+U', 'Ctrl+F', 'Ctrl+W',
  'F11', 'Ctrl+Shift+I', 'Ctrl+Shift+J', 'F12', 'Ctrl+0',
]);
const ZOOM_KEYS = new Set(['+', '=', '-', '_']); // no son accelerators válidos, se comparan aparte

/** true si el atajo del navegador debe bloquearse en el turnero. La tecla de salida (p. ej. F12) se respeta. */
function isBlockedShortcut(input, exitKey) {
  if ((input.control || input.ctrlKey) && ZOOM_KEYS.has(input.key)) return true;
  const a = eventToAccelerator(input);
  return a !== null && a !== exitKey && BLOCKED_SHORTCUTS.has(a);
}

// ---------------------------------------------------------------- orientación

/** Valores ActivityInfo.SCREEN_ORIENTATION_* de Android → los cuatro de xrandr (o "keep" = no girar). */
function orientationFromAndroid(value) {
  switch (value) {
    case 14: return 'keep'; // LOCKED: mantener la actual
    case 4: return 'keep'; // SENSOR: sin sensor en el escritorio, no se gira
    case 6: return 'normal'; // SENSOR_LANDSCAPE
    case 7: return 'left'; // SENSOR_PORTRAIT
    default: return 'normal';
  }
}

/** Argumento de `xrandr --rotate` para el ajuste, o null si no hay que girar. */
function xrandrRotation(orientation) {
  return ['normal', 'left', 'right', 'inverted'].includes(orientation) ? orientation : null;
}

// ---------------------------------------------------------------- PIN (scrypt con sal)

const SCRYPT = { N: 16384, r: 8, p: 1, keylen: 32 };

function scryptAsync(pin, salt, o) {
  return new Promise((resolve, reject) => {
    crypto.scrypt(pin, salt, o.keylen, { N: o.N, r: o.r, p: o.p }, (err, key) => (err ? reject(err) : resolve(key)));
  });
}

async function hashPin(pin) {
  const salt = crypto.randomBytes(16);
  const key = await scryptAsync(String(pin), salt, SCRYPT);
  return { v: 1, ...SCRYPT, salt: salt.toString('base64'), hash: key.toString('base64') };
}

/** record = null → PIN por defecto de Android. Comparación en tiempo constante. */
async function verifyPin(pin, record) {
  const input = String(pin ?? '');
  if (input.length === 0 || input.length > 64) return false;
  if (!record) {
    const a = Buffer.from(input);
    const b = Buffer.from(DEFAULT_PIN);
    return a.length === b.length && crypto.timingSafeEqual(a, b);
  }
  if (!record.salt || !record.hash) return false;
  const expected = Buffer.from(record.hash, 'base64');
  const key = await scryptAsync(input, Buffer.from(record.salt, 'base64'), {
    N: record.N, r: record.r, p: record.p, keylen: expected.length,
  });
  return key.length === expected.length && crypto.timingSafeEqual(key, expected);
}

/** Limita intentos fallidos: tras 5 fallos seguidos espera 30 s, y se duplica con cada fallo extra (máx. 1 h). */
class PinGuard {
  constructor(now = Date.now) {
    this.now = now;
    this.failures = 0;
    this.blockedUntil = 0;
  }

  /** ms que faltan para poder intentar de nuevo (0 = se puede). */
  waitMs() {
    return Math.max(0, this.blockedUntil - this.now());
  }

  fail() {
    this.failures += 1;
    if (this.failures >= 5) {
      this.blockedUntil = this.now() + Math.min(3_600_000, 30_000 * 2 ** (this.failures - 5));
    }
  }

  success() {
    this.failures = 0;
    this.blockedUntil = 0;
  }
}

// ---------------------------------------------------------------- validación de los ajustes

/**
 * Valida lo que envía la pantalla de Ajustes. `pin` vacío = no cambiar. Devuelve { ok, errors, value }.
 */
function validateSettings(input) {
  const errors = {};
  const i = input && typeof input === 'object' ? input : {};
  const str = (v, max) => (typeof v === 'string' ? v.slice(0, max) : '');
  const url = normalizeUrl(str(i.targetUrl, 2000));
  if (!url) errors.targetUrl = 'URL inválida: debe empezar por http:// o https://';
  const pin = str(i.pin, 64).trim();
  if (pin && pin !== str(i.pinConfirm, 64).trim()) errors.pin = 'Los dos PIN no coinciden';
  if (!isValidAccelerator(i.settingsKey) || !isValidAccelerator(i.exitKey)) {
    errors.keys = 'Esa tecla no se puede asignar';
  } else if (i.settingsKey === i.exitKey) {
    errors.keys = 'Las teclas de salir y de ajustes deben ser distintas';
  }
  if (!ORIENTATIONS.includes(i.orientation)) errors.orientation = 'Orientación no válida';
  if (!THEMES.includes(i.theme)) errors.theme = 'Tema no válido';
  const deviceId = str(i.deviceId, 200).trim();
  if (!DEVICE_ID_RE.test(deviceId)) errors.deviceId = DEVICE_ID_MSG;
  const zoom = Number(i.zoom); // el select envía texto
  if (!ZOOMS.includes(zoom)) errors.zoom = 'Zoom no válido';
  const ok = Object.keys(errors).length === 0;
  return {
    ok,
    errors,
    value: ok
      ? {
          targetUrl: url,
          sede: str(i.sede, 200).trim(),
          deviceId,
          customParams: str(i.customParams, 4000).trim(),
          pin,
          settingsKey: i.settingsKey,
          exitKey: i.exitKey,
          showProgress: i.showProgress === true,
          orientation: i.orientation,
          theme: i.theme,
          zoom,
        }
      : null,
  };
}

// ---------------------------------------------------------------- persistencia (userData, permisos 0600)

function writeFileAtomic(file, text) {
  const tmp = `${file}.tmp`;
  fs.writeFileSync(tmp, text, { mode: 0o600 });
  fs.chmodSync(tmp, 0o600);
  fs.renameSync(tmp, file);
}

class ConfigStore {
  constructor(dir) {
    this.file = path.join(dir, 'config.json');
    this.data = { ...DEFAULTS };
    this.load();
  }

  load() {
    let raw = {};
    try {
      raw = JSON.parse(fs.readFileSync(this.file, 'utf8'));
    } catch {
      /* primera ejecución o archivo dañado: valores por defecto */
    }
    const d = { ...DEFAULTS };
    if (typeof raw.targetUrl === 'string' && normalizeUrl(raw.targetUrl)) d.targetUrl = raw.targetUrl;
    for (const k of ['sede', 'deviceId', 'customParams']) if (typeof raw[k] === 'string') d[k] = raw[k];
    for (const k of ['qaMode', 'showProgress', 'remoteEnabled']) if (typeof raw[k] === 'boolean') d[k] = raw[k];
    if (raw.pinRecord && typeof raw.pinRecord.salt === 'string' && typeof raw.pinRecord.hash === 'string') d.pinRecord = raw.pinRecord;
    if (isValidAccelerator(raw.exitKey)) d.exitKey = raw.exitKey;
    if (isValidAccelerator(raw.settingsKey)) d.settingsKey = raw.settingsKey;
    if (d.exitKey === d.settingsKey) {
      d.exitKey = DEFAULT_EXIT_KEY;
      d.settingsKey = DEFAULT_SETTINGS_KEY;
    }
    if (ORIENTATIONS.includes(raw.orientation)) d.orientation = raw.orientation;
    if (THEMES.includes(raw.theme)) d.theme = raw.theme;
    if (ZOOMS.includes(raw.zoom)) d.zoom = raw.zoom;
    if (Number.isInteger(raw.logMaxRecords) && raw.logMaxRecords > 0) d.logMaxRecords = raw.logMaxRecords;
    if (Number.isInteger(raw.logRetentionDays) && raw.logRetentionDays >= 0) d.logRetentionDays = raw.logRetentionDays;
    if (typeof raw.updateStatusSeen === 'string') d.updateStatusSeen = raw.updateStatusSeen;
    this.data = d;
  }

  save() {
    try {
      writeFileAtomic(this.file, JSON.stringify(this.data, null, 2));
      return true;
    } catch {
      return false;
    }
  }

  get(k) { return this.data[k]; }

  set(patch) {
    Object.assign(this.data, patch);
    return this.save();
  }

  get pinIsDefault() { return this.data.pinRecord === null; }
  params() { return buildParams(this.data.sede, this.data.deviceId, this.data.customParams); }
  buildTargetUrl() {
    return buildUrl(normalizeUrl(this.data.targetUrl) ?? DEFAULT_URL, this.params());
  }
  effectiveParams() {
    return effectiveParams(this.data.targetUrl, this.data.sede, this.data.deviceId, this.data.customParams);
  }
}

module.exports = {
  DEFAULT_URL, DEFAULT_PIN, DEFAULTS, ORIENTATIONS, THEMES, ZOOMS,
  DEVICE_ID_RE, validateSetup, normalizeUrl, parseParams, buildParams, buildUrl, effectiveParams, isAllowedNavigation,
  isValidAccelerator, eventToAccelerator, matchAccelerator, isBlockedShortcut,
  orientationFromAndroid, xrandrRotation,
  hashPin, verifyPin, PinGuard, validateSettings, writeFileAtomic, ConfigStore,
};
