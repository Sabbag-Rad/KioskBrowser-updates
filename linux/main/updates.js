'use strict';
/*
 * Actualizaciones desde GitHub Releases (equivalente a UpdateManager.kt). Sin servicios ni sondeos: se
 * consulta al abrir la app, al volver al inicio del panel si la última consulta es vieja y cuando el
 * usuario lo pide. La app NO instala nada: deja el .deb y su firma en /var/lib/kioskbrowser/updates/ y un
 * servicio de systemd (root) verifica la firma Ed25519 y lo instala con apt.
 */
const crypto = require('node:crypto');
const fs = require('node:fs');
const https = require('node:https');
const path = require('node:path');

const OWNER_REPO = 'Sabbag-Rad/KioskBrowser-updates';
const RELEASES_URL = `https://api.github.com/repos/${OWNER_REPO}/releases?per_page=30`;
const DOWNLOAD_PREFIX = `https://github.com/${OWNER_REPO}/releases/download/`;
const UPDATES_DIR = '/var/lib/kioskbrowser/updates';
const TIMEOUT_MS = 8_000;
const STALE_MS = 6 * 60 * 60 * 1000;
const RETRY_MS = 2 * 60 * 1000;
const MAX_DEB_BYTES = 600 * 1024 * 1024;
const TAG_RE = /^linux-v(\d+(?:\.\d+){0,3})$/;
const DEB_RE = /^kioskbrowser_(\d+(?:\.\d+){0,3})_(amd64|arm64)\.deb$/;

// ---------------------------------------------------------------- lógica pura

/** Arquitectura de Node → arquitectura de dpkg. null si no está soportada. */
function archFor(nodeArch) {
  return { x64: 'amd64', arm64: 'arm64' }[nodeArch] ?? null;
}

/** Compara partes numéricas ("1.10" > "1.9", "1.7" == "1.7.0"); ignora sufijos no numéricos. */
function isNewer(remote, installed) {
  const parts = (v) => String(v).replace(/^(linux-)?v/, '').split('.').map((p) => parseInt(/^\d*/.exec(p)[0], 10) || 0);
  const r = parts(remote);
  const l = parts(installed);
  for (let i = 0; i < Math.max(r.length, l.length); i++) {
    const d = (r[i] ?? 0) - (l[i] ?? 0);
    if (d !== 0) return d > 0;
  }
  return false;
}

const digestOf = (a) => (typeof a.digest === 'string' && a.digest.startsWith('sha256:') ? a.digest.slice(7).toLowerCase() : null);

function assetInfo(a) {
  if (!a || typeof a.name !== 'string' || typeof a.browser_download_url !== 'string') return null;
  if (!a.browser_download_url.startsWith(DOWNLOAD_PREFIX)) return null;
  return { name: a.name, url: a.browser_download_url, size: Number.isFinite(a.size) ? a.size : 0, sha256: digestOf(a) };
}

/**
 * De la lista de releases elige la más nueva, no borrador ni prerelease, con etiqueta linux-vX.Y.Z y con su
 * .deb y su .sig para la arquitectura dada. Las releases de Android (vX.Y) se ignoran. null si no hay ninguna.
 */
function parseReleases(text, arch) {
  const list = JSON.parse(text);
  if (!Array.isArray(list) || !arch) return null;
  let best = null;
  for (const rel of list) {
    if (!rel || rel.draft === true || rel.prerelease === true || typeof rel.tag_name !== 'string') continue;
    const m = TAG_RE.exec(rel.tag_name);
    if (!m) continue;
    const version = m[1];
    const assets = Array.isArray(rel.assets) ? rel.assets : [];
    const debName = `kioskbrowser_${version}_${arch}.deb`;
    const deb = assetInfo(assets.find((a) => a?.name === debName));
    const sig = assetInfo(assets.find((a) => a?.name === `${debName}.sig`));
    if (!deb || !sig || !DEB_RE.test(deb.name)) continue;
    const cand = {
      version, tag: rel.tag_name, title: String(rel.name ?? ''), notes: String(rel.body ?? '').replace(/\r\n?/g, '\n'),
      publishedAt: String(rel.published_at ?? ''), deb, sig,
    };
    if (!best || isNewer(cand.version, best.version) || (!isNewer(best.version, cand.version) && cand.publishedAt > best.publishedAt)) best = cand;
  }
  return best;
}

/** Contenido del archivo `request` que lee apply-update (dos nombres de archivo y la versión; sin rutas). */
function requestText(release) {
  return `deb=${release.deb.name}\nsig=${release.sig.name}\nversion=${release.version}\n`;
}

/** Lee status.json que escribe apply-update. null si no existe o está dañado. */
function readStatus(dir = UPDATES_DIR) {
  try {
    const o = JSON.parse(fs.readFileSync(path.join(dir, 'status.json'), 'utf8'));
    if ((o.result !== 'ok' && o.result !== 'error') || typeof o.time !== 'string') return null;
    return { result: o.result, version: String(o.version ?? ''), time: o.time, message: String(o.message ?? '') };
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------- red

/** GET https con redirecciones (solo a https). resolve(response) con status 200; 404 → null. */
function httpsGet(url, { timeout = TIMEOUT_MS, headers = {}, redirects = 5 } = {}) {
  return new Promise((resolve, reject) => {
    if (!url.startsWith('https://')) return reject(new Error('Solo se permite https'));
    const req = https.get(url, { timeout, headers: { 'User-Agent': 'KioskBrowser', ...headers } }, (res) => {
      const code = res.statusCode;
      if ([301, 302, 303, 307, 308].includes(code) && res.headers.location) {
        res.resume();
        if (redirects <= 0) return reject(new Error('Demasiadas redirecciones'));
        return resolve(httpsGet(new URL(res.headers.location, url).toString(), { timeout, headers, redirects: redirects - 1 }));
      }
      if (code === 404) { res.resume(); return resolve(null); }
      if (code !== 200) { res.resume(); return reject(new Error(`HTTP ${code}`)); }
      resolve(res);
    });
    req.on('timeout', () => req.destroy(new Error('Tiempo de espera agotado')));
    req.on('error', reject);
  });
}

async function fetchText(url) {
  const res = await httpsGet(url, { headers: { Accept: 'application/vnd.github+json' } });
  if (!res) return null;
  const chunks = [];
  let size = 0;
  for await (const c of res) {
    size += c.length;
    if (size > 5_000_000) throw new Error('Respuesta demasiado grande');
    chunks.push(c);
  }
  return Buffer.concat(chunks).toString('utf8');
}

/** Descarga a `dest` (por un .part que se renombra al final). Devuelve el SHA-256 en hexadecimal. */
async function downloadFile(url, dest, onBytes, expectedSize) {
  const res = await httpsGet(url, { timeout: 15_000 });
  if (!res) throw new Error('HTTP 404 al descargar');
  const total = Number(res.headers['content-length']) || expectedSize || 0;
  if (total > MAX_DEB_BYTES) throw new Error('El archivo es demasiado grande');
  const hash = crypto.createHash('sha256');
  const part = `${dest}.part`;
  const out = fs.createWriteStream(part, { mode: 0o640 });
  let read = 0;
  try {
    await new Promise((resolve, reject) => {
      res.on('data', (c) => {
        hash.update(c);
        read += c.length;
        if (read > MAX_DEB_BYTES) return res.destroy(new Error('El archivo es demasiado grande'));
        onBytes?.(read, total);
      });
      res.on('error', reject);
      out.on('error', reject);
      out.on('finish', resolve);
      res.pipe(out);
    });
  } catch (e) {
    out.destroy();
    fs.rmSync(part, { force: true });
    throw e;
  }
  fs.renameSync(part, dest);
  return hash.digest('hex');
}

// ---------------------------------------------------------------- gestor

class UpdateManager {
  /**
   * @param {{installedVersion:string, arch:string|null, log:Function, dir?:string, fetchText?:Function,
   *          downloadFile?:Function, now?:()=>number}} deps
   */
  constructor(deps) {
    this.d = { dir: UPDATES_DIR, fetchText, downloadFile, now: Date.now, ...deps };
    this.latest = null;
    this.lastCheckAt = 0;
    this.lastError = null;
    this.checking = false;
    this.waiting = [];
  }

  installedVersion() { return this.d.installedVersion; }

  /** La versión publicada si es más nueva que la instalada. */
  updateAvailable() {
    return this.latest && isNewer(this.latest.version, this.d.installedVersion) ? this.latest : null;
  }

  /** Si ya hay una consulta en curso, su final avisa también a este llamador. */
  check(done) {
    if (done) this.waiting.push(done);
    if (this.checking) return;
    this.checking = true;
    (async () => {
      try {
        if (!this.d.arch) throw new Error('Arquitectura no soportada');
        const text = await this.d.fetchText(RELEASES_URL);
        this.latest = text === null ? null : parseReleases(text, this.d.arch); // 404: aún no hay publicaciones
        this.lastError = null;
      } catch (e) {
        this.lastError = e.message || e.name;
        this.d.log('UPDATE', 'WARNING', 'No se pudo consultar actualizaciones', RELEASES_URL, '', String(e));
      } finally {
        this.lastCheckAt = this.d.now();
        this.checking = false;
        const cbs = this.waiting.splice(0);
        cbs.forEach((cb) => { try { cb(); } catch { /* el aviso no debe romper la consulta */ } });
      }
    })();
  }

  /** Tras un fallo (p. ej. sin red al encender) se reintenta a los 2 min en vez de esperar horas. */
  checkIfStale(done, maxAgeMs = STALE_MS) {
    const maxAge = this.lastError ? RETRY_MS : maxAgeMs;
    if (this.checking || this.lastCheckAt === 0 || this.d.now() - this.lastCheckAt > maxAge) this.check(done);
    else done?.();
  }

  /** Descarga .deb y .sig, verifica los SHA-256 publicados y por último escribe `request`. */
  async download(release, onProgress) {
    const dir = this.d.dir;
    try {
      if (!DEB_RE.test(release.deb.name) || release.sig.name !== `${release.deb.name}.sig`) throw new Error('Nombre de archivo no válido');
      fs.accessSync(dir, fs.constants.W_OK);
      if (fs.existsSync(path.join(dir, 'request'))) throw new Error('Ya hay una instalación en curso');
      for (const f of fs.readdirSync(dir)) {
        if (/\.(deb|sig|part)$/.test(f) || f === 'request.tmp') fs.rmSync(path.join(dir, f), { force: true });
      }
      const debPath = path.join(dir, release.deb.name);
      const sigPath = path.join(dir, release.sig.name);
      const debSha = await this.d.downloadFile(release.deb.url, debPath, (r, t) => onProgress?.(t > 0 ? Math.min(100, Math.floor((r * 100) / t)) : 0), release.deb.size);
      if (release.deb.sha256 && debSha !== release.deb.sha256) throw new Error('La suma SHA-256 del paquete no coincide');
      const sigSha = await this.d.downloadFile(release.sig.url, sigPath, null, release.sig.size);
      if (release.sig.sha256 && sigSha !== release.sig.sha256) throw new Error('La suma SHA-256 de la firma no coincide');
      onProgress?.(100);
      const tmp = path.join(dir, 'request.tmp');
      fs.writeFileSync(tmp, requestText(release), { mode: 0o660 });
      fs.renameSync(tmp, path.join(dir, 'request')); // escritura atómica: el servicio solo ve el archivo completo
    } catch (e) {
      this.d.log('UPDATE', 'ERROR', `Falló la descarga de la actualización ${release.version}`, release.deb.url, '', String(e));
      throw e;
    }
  }
}

module.exports = {
  RELEASES_URL, UPDATES_DIR, STALE_MS, RETRY_MS,
  archFor, isNewer, parseReleases, requestText, readStatus, httpsGet, fetchText, downloadFile, UpdateManager,
};
