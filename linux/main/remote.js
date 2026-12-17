'use strict';
/*
 * Agente de administración remota (Supabase). Contrato: ../supabase/CONTRATO.md.
 * Reglas: sin URL configurada no hace nada; nunca bloquea ni recarga el turnero por sí solo; nunca registra
 * ni muestra tokens. Sin dependencias: usa fetch. Lógica inyectable (fetch, reloj, temporizadores) para las pruebas.
 */
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { writeFileAtomic } = require('./config');

const HEARTBEAT_MS = 5_000;
const REVOKED_MS = 60_000; // equipo quitado del panel: sigue informando, pero más espaciado
const RETRY_MS = 15_000;
const REQUEST_TIMEOUT_MS = 10_000;
const LOG_EVERY_MS = 600_000; // como máximo un registro cada 10 min por tipo de error
const TOKEN_MARGIN_MS = 60_000;
const ID_EN_USO = 'Este ID de kiosko ya está registrado por otro equipo: elimínalo desde el panel de administración o usa otro ID';

/**
 * Lee la configuración pública (main/remote-config.json). Solo sin empaquetar, las variables de entorno
 * KB_SUPABASE_URL y KB_SUPABASE_ANON_KEY la sustituyen. Devuelve { url, anonKey } o null si no hay (o no es válida).
 */
function loadRemoteConfig({ packaged, env = process.env, file = path.join(__dirname, 'remote-config.json') }) {
  let url = '';
  let anonKey = '';
  try {
    const j = JSON.parse(fs.readFileSync(file, 'utf8'));
    url = String(j.supabaseUrl ?? '').trim();
    anonKey = String(j.supabaseAnonKey ?? '').trim();
  } catch { /* sin archivo: no configurada */ }
  if (!packaged && env.KB_SUPABASE_URL) {
    url = String(env.KB_SUPABASE_URL).trim();
    anonKey = String(env.KB_SUPABASE_ANON_KEY ?? '').trim();
  }
  if (!url || !anonKey) return null;
  let u;
  try { u = new URL(url); } catch { return null; }
  const local = u.hostname === '127.0.0.1' || u.hostname === 'localhost';
  if (!(u.protocol === 'https:' || (u.protocol === 'http:' && local && !packaged))) return null;
  return { url: url.replace(/\/+$/, ''), anonKey };
}

class RpcError extends Error {
  constructor(code, message, status) {
    super(message);
    this.code = code;
    this.status = status;
  }
}

class RemoteAgent {
  /**
   * @param {object} d
   *  config {get,set}; kiosk (Kiosk o falso); log(category, level, msg); dir (userData);
   *  url, anonKey; fetch; setTimeout/clearTimeout/now; errorsLoad() → errores (el más reciente primero);
   *  buildReport() → Promise<string>; restart(); applySettings(a, {fromRemote}); currentConfig(); netState() → {name}; deviceInfo {version, os, model}; startedAt
   */
  constructor(d) {
    this.d = d;
    this.fetch = d.fetch ?? globalThis.fetch;
    this.setT = d.setTimeout ?? setTimeout;
    this.clearT = d.clearTimeout ?? clearTimeout;
    this.now = d.now ?? Date.now;
    this.configured = !!(d.url && d.anonKey);
    this.file = path.join(d.dir, 'remote.json');
    this.cred = null; // { refresh_token, device_id }
    this.access = null;
    this.accessExp = 0;
    this.registered = false;
    this.regKey = '';
    this.status_ = '';
    this.enabled = d.config.get('remoteEnabled') !== false;
    this.lastOkAt = 0;
    this.lastError = '';
    this.failing = false;
    this.revoked = false;
    this.running = false;
    this.stopped = false;
    this.timer = null;
    this.lastLogged = new Map();
  }

  // ---------------------------------------------------------------- ciclo

  start() {
    if (!this.configured) return;
    try { this.cred = JSON.parse(fs.readFileSync(this.file, 'utf8')); } catch { this.cred = null; }
    this.schedule(0);
  }

  stop() {
    this.stopped = true;
    if (this.timer) this.clearT(this.timer);
    this.timer = null;
  }

  schedule(ms) {
    if (this.stopped) return;
    if (this.timer) this.clearT(this.timer);
    this.timer = this.setT(() => this.tick(), ms);
  }

  async tick() {
    this.timer = null;
    if (this.running || this.stopped) return;
    this.running = true;
    try {
      await this.cycle();
      this.failing = false;
    } catch (e) {
      this.failing = true;
      this.recordError(e);
    }
    this.running = false;
    this.schedule(this.failing ? RETRY_MS : (this.revoked ? REVOKED_MS : HEARTBEAT_MS));
  }

  /** Cambió el ID de kiosko o la sede: se vuelve a registrar enseguida. */
  onConfigChanged() {
    if (!this.configured || this.running) return;
    this.schedule(0);
  }

  async cycle() {
    const id = this.d.config.get('deviceId');
    if (!id) return; // sin ID (configuración inicial) no hay nada que registrar
    await this.ensureAuth();
    const sede = this.d.config.get('sede');
    const key = `${id}|${sede}`;
    if (!this.registered || key !== this.regKey) await this.register(id, sede, key);
    await this.heartbeat();
  }

  // ---------------------------------------------------------------- autenticación

  async ensureAuth() {
    if (this.access && this.now() < this.accessExp - TOKEN_MARGIN_MS) return;
    await this.authenticate();
  }

  async authenticate() {
    let r;
    if (this.cred?.refresh_token) {
      try {
        r = await this.http('/auth/v1/token?grant_type=refresh_token', { refresh_token: this.cred.refresh_token });
      } catch (e) {
        if (e.status !== 400 && e.status !== 401) throw e;
        // Token inválido: se descarta y se pide un usuario anónimo nuevo (el equipo volverá a quedar «pendiente»).
        this.cred = null;
        this.registered = false;
        try { fs.rmSync(this.file, { force: true }); } catch { /* sin archivo */ }
      }
    }
    if (!r) r = await this.http('/auth/v1/signup', {});
    if (!r?.access_token || !r?.refresh_token) throw new RpcError('AUTH', 'Respuesta de autenticación incompleta');
    this.access = r.access_token;
    this.accessExp = this.now() + (Number(r.expires_in) || 3600) * 1000;
    this.cred = { ...(this.cred ?? {}), refresh_token: r.refresh_token };
    this.saveCred();
  }

  saveCred() {
    try { writeFileAtomic(this.file, JSON.stringify(this.cred)); } catch { /* no se pudo guardar: se pedirá otro usuario */ }
  }

  // ---------------------------------------------------------------- HTTP

  async http(pathName, body, bearer) {
    let res;
    try {
      res = await this.fetch(this.d.url + pathName, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', apikey: this.d.anonKey, Authorization: `Bearer ${bearer ?? this.d.anonKey}` },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
    } catch (e) {
      throw new RpcError('RED', `Sin respuesta del servidor (${e?.name === 'TimeoutError' ? 'tiempo agotado' : (e?.cause?.code ?? e?.message ?? 'error de red')})`);
    }
    const text = await res.text().catch(() => '');
    let json = null;
    try { json = text ? JSON.parse(text) : null; } catch { /* no es JSON */ }
    if (!res.ok) {
      const msg = String(json?.message ?? json?.msg ?? json?.error_description ?? json?.error ?? text).slice(0, 200);
      throw new RpcError(/^[A-Z_]{3,}$/.test(msg) ? msg : `HTTP_${res.status}`, msg || `HTTP ${res.status}`, res.status);
    }
    return json;
  }

  /** RPC autenticada; ante un 401 renueva el token y reintenta una vez. */
  async rpc(name, body, retry = true) {
    try {
      return await this.http(`/rest/v1/rpc/${name}`, body, this.access);
    } catch (e) {
      if (e.status === 401 && retry) {
        this.access = null;
        await this.authenticate();
        return this.rpc(name, body, false);
      }
      throw e;
    }
  }

  // ---------------------------------------------------------------- registro, latido y órdenes

  async register(id, sede, key) {
    const r = await this.rpc('device_register', {
      p_kiosk_id: id, p_platform: 'ubuntu', p_sede: String(sede ?? '').slice(0, 80), p_app_version: String(this.d.deviceInfo.version).slice(0, 40),
    });
    this.registered = true;
    this.regKey = key;
    if (r?.device_id && this.cred && this.cred.device_id !== r.device_id) { this.cred.device_id = r.device_id; this.saveCred(); }
    this.applyReply(r);
  }

  applyReply(r) {
    if (!r) return;
    if (typeof r.status === 'string') {
      const was = this.status_;
      this.status_ = r.status;
      this.revoked = r.status === 'revoked';
      if (this.revoked && was !== 'revoked') this.logOnce('REVOCADO', 'Este equipo fue quitado del panel de administración: no recibirá órdenes hasta que lo vuelvan a agregar');
      else if (!this.revoked && was === 'revoked') this.d.log('REMOTE', 'INFO', 'El equipo se volvió a agregar al panel de administración');
    }
    if (typeof r.enabled === 'boolean') {
      this.enabled = r.enabled;
      if (this.d.config.get('remoteEnabled') !== r.enabled) this.d.config.set({ remoteEnabled: r.enabled });
      this.d.kiosk.setDisabled?.(!r.enabled);
    }
  }

  async heartbeat() {
    let r;
    try {
      r = await this.rpc('device_heartbeat', { p_screen: this.screen(), p_info: this.info(), p_config: this.d.currentConfig?.() ?? null });
    } catch (e) {
      if (e.code === 'NO_REGISTRADO') this.registered = false;
      throw e;
    }
    this.lastOkAt = this.now();
    this.lastError = '';
    this.applyReply(r);
    if (this.revoked) return; // sin órdenes mientras esté quitado del panel
    for (const c of Array.isArray(r?.commands) ? r.commands : []) await this.runCommand(c);
  }

  async sendResult(id, ok, text) {
    try {
      await this.rpc('device_command_result', { p_id: id, p_ok: ok, p_result: String(text).slice(0, 500) });
    } catch (e) { this.recordError(e); }
  }

  async runCommand({ id, type, payload }) {
    const k = this.d.kiosk;
    let ok = true;
    let text = '';
    try {
      switch (type) {
        case 'open_menu':
          if (k.panelWc) text = 'ya estaba abierto';
          else { k.openPanel({}); text = 'menú abierto'; }
          break;
        case 'back_to_kiosk':
          if (k.panelWc) { k.closePanel(); text = 'vuelto al turnero'; } else text = 'el menú no estaba abierto';
          break;
        case 'reload':
          if (k.isSetup?.()) { ok = false; text = 'configuración inicial pendiente'; break; }
          if (k.rendererGone) k.recoverNavigation(); else k.loadTarget();
          text = 'turnero recargado';
          break;
        case 'restart':
          await this.sendResult(id, true, 'reiniciando');
          this.d.restart();
          return;
        case 'set_config': {
          if (k.isSetup?.()) { ok = false; text = 'configuración inicial pendiente'; break; }
          // El payload puede llevar el PIN: no se registra ni se incluye en errores.
          const { pinIsDefault, ...actual } = this.d.currentConfig();
          const p = payload && typeof payload === 'object' ? payload : {};
          const r = await this.d.applySettings({ ...actual, ...p, pinConfirm: p.pin }, { fromRemote: true });
          if (r.ok) text = 'configuración aplicada';
          else { ok = false; text = Object.values(r.errors ?? {}).join('; ') || 'configuración no válida'; }
          break;
        }
        case 'error_report': {
          const content = await this.d.buildReport();
          await this.rpc('device_upload_report', { p_command_id: id, p_content: content.slice(0, 300_000) });
          text = `reporte subido (${Math.min(content.length, 300_000)} caracteres)`;
          break;
        }
        default:
          ok = false;
          text = 'orden no soportada';
      }
    } catch (e) {
      ok = false;
      text = this.scrub(e.message ?? e).slice(0, 200);
      this.recordError(e);
    }
    await this.sendResult(id, ok, text);
  }

  // ---------------------------------------------------------------- estado que se informa

  screen() {
    const k = this.d.kiosk;
    if (k.ov?.mode === 'setup') return 'configuracion_inicial';
    if (this.d.config.get('remoteEnabled') === false) return 'deshabilitado';
    if (k.panelWc) return 'menu';
    if (k.rendererGone) return 'recuperacion';
    if (k.pageError || this.d.netState().name === 'NO_NETWORK') return 'error';
    if (k.state === 'Cargando página') return 'cargando';
    return 'turnero';
  }

  info() {
    const k = this.d.kiosk;
    let host = '';
    try { host = new URL(this.d.config.get('targetUrl')).host; } catch { /* URL rara */ }
    const all = this.d.errorsLoad();
    const dayAgo = this.now() - 86_400_000;
    const last = all[0];
    const ip = Object.values(os.networkInterfaces()).flat().find((a) => a && a.family === 'IPv4' && !a.internal)?.address ?? '';
    return {
      browserState: k.state, connectivity: this.d.netState().label, url_host: host,
      uptime_s: Math.round((this.now() - this.d.startedAt) / 1000),
      version: this.d.deviceInfo.version, os: this.d.deviceInfo.os, model: this.d.deviceInfo.model, ip_local: ip,
      last_error: last ? { at: new Date(last.time).toISOString(), category: last.category, message: String(last.description).slice(0, 200) } : null,
      errors_24h: all.filter((e) => e.time >= dayAgo).length,
    };
  }

  /** Para la fila «Administración remota» del panel local. */
  status() {
    let state = 'conectando';
    if (!this.configured) state = 'no_configurada';
    else if (this.revoked) state = 'revocada';
    else if (this.failing) state = 'sin_conexion';
    else if (this.lastOkAt) state = this.status_ === 'pending' ? 'pendiente' : 'conectada';
    return {
      configured: this.configured, registered: this.registered, status: this.status_, enabled: this.enabled,
      lastOkAt: this.lastOkAt, lastError: this.lastError, state,
    };
  }

  // ---------------------------------------------------------------- errores (sin tokens, sin inundar el centro de errores)

  scrub(text) {
    let t = String(text);
    for (const secret of [this.access, this.cred?.refresh_token]) if (secret) t = t.split(secret).join('***');
    return t;
  }

  logOnce(type, message) {
    const last = this.lastLogged.get(type);
    if (last !== undefined && this.now() - last < LOG_EVERY_MS) return;
    this.lastLogged.set(type, this.now());
    this.d.log('REMOTE', 'WARNING', message);
  }

  recordError(e) {
    const code = e.code ?? 'ERROR';
    const message = code === 'KIOSK_ID_EN_USO' ? ID_EN_USO : this.scrub(`Administración remota: ${e.message ?? e}`);
    this.lastError = message;
    this.logOnce(code, message);
  }
}

module.exports = { RemoteAgent, loadRemoteConfig, ID_EN_USO, HEARTBEAT_MS, RETRY_MS, REVOKED_MS };
