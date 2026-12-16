'use strict';
/*
 * Ventanas del kiosko (equivalente a MainActivity.kt). Regla principal: la página del turnero se carga una
 * vez al iniciar y NUNCA se recarga sola mientras funciona (sin intervalos, sin recarga por inactividad ni
 * al recuperar la conexión). Solo se recarga por acción del administrador, o cuando la carga había fallado
 * y vuelve la red (no hay contenido que perder).
 *
 * Estructura: una ventana kiosko con dos vistas: la página del turnero (siempre cargada) y una capa de
 * estado (cargando / error / sin conexión / avisos) que se dibuja encima solo cuando hace falta. El panel de
 * administración es una segunda ventana kiosko que se cierra al volver, sin recargar el turnero.
 */
const path = require('node:path');
const { app, BrowserWindow, WebContentsView, screen } = require('electron');
const { isAllowedNavigation, isBlockedShortcut, matchAccelerator, normalizeUrl } = require('./config');
const conn = require('./connectivity');
const { shortUrl, headersText, categoryForLoadError } = require('./errorlog');

const BrowserState = Object.freeze({
  NOT_STARTED: 'Sin iniciar',
  LOADING: 'Cargando página',
  OK: 'Funcionando',
  PAGE_ERROR: 'La página no cargó',
  RENDERER_GONE: 'Motor caído · esperando recuperación',
  CLOSED: 'Cerrado',
});

/**
 * Se inyecta en cada página: impide seleccionar texto (salvo en campos de texto), quita el menú de pulsación
 * larga, hace que window.open navegue en la misma vista y no deja abrir el selector de archivos.
 */
const KIOSK_JS = `(function () {
  if (!document.getElementById('kiosk-lock-style')) {
    var s = document.createElement('style');
    s.id = 'kiosk-lock-style';
    s.textContent = '*:not(input):not(textarea):not([contenteditable]){' +
      '-webkit-user-select:none!important;user-select:none!important;' +
      '-webkit-touch-callout:none!important}';
    (document.head || document.documentElement).appendChild(s);
  }
  window.open = function (u) { if (u) { location.href = u; } return window; };
  document.addEventListener('contextmenu', function (e) { e.preventDefault(); }, true);
  document.addEventListener('click', function (e) {
    var t = e.target;
    if (t && t.closest && t.closest('input[type=file]')) e.preventDefault();
  }, true);
  // No se pueden arrastrar enlaces ni soltar archivos (navegarían fuera del turnero).
  document.addEventListener('dragstart', function (e) { e.preventDefault(); }, true);
  document.addEventListener('drop', function (e) { e.preventDefault(); }, true);
})();`;

const FULL_MODES = new Set(['loading', 'error', 'recovery', 'prompt', 'setup', 'disabled']);

/** Opciones de seguridad comunes a TODAS las ventanas y vistas. */
function secureWebPreferences(preload, extra = {}) {
  return {
    preload,
    contextIsolation: true,
    sandbox: true,
    nodeIntegration: false,
    webSecurity: true,
    allowRunningInsecureContent: false,
    webviewTag: false,
    spellcheck: false,
    devTools: !app.isPackaged, // DevTools deshabilitadas en producción
    ...extra,
  };
}

class Kiosk {
  /**
   * @param {{config:object, log:Function, root:string, onSavedApply?:Function}} deps
   *   root = carpeta `linux/` (o el asar) para ubicar preload/ y panel/
   */
  constructor(deps) {
    this.config = deps.config;
    this.log = deps.log;
    this.root = deps.root;
    this.state = BrowserState.NOT_STARTED;
    this.win = null;
    this.pageView = null;
    this.overlayView = null;
    this.overlayReady = false;
    this.ov = { mode: 'none' };
    this.panel = null;
    this.panelState = null;
    this.pageError = false;
    this.rendererGone = false;
    this.wasOffline = false;
    this.sawOnline = false;
    this.serverCheckRunning = false;
    this.netState = conn.State.ONLINE;
    this.loadedTarget = null;
    this.bannerTimer = null;
    this.requestHeaders = new Map();
    this.monitor = new conn.ConnectivityMonitor((s) => this.onConnectivity(s));
    this.setupActive = false; // primer arranque sin ID de kiosko: pantalla de configuración inicial
    this.disabled = this.config.get('remoteEnabled') === false; // «Fuera de servicio» (lo decide la administración remota)
    this.suppressed = null; // último estado que no pudo mostrarse porque había un modo bloqueante
  }

  get pageWc() { return this.pageView && !this.pageView.webContents.isDestroyed() ? this.pageView.webContents : null; }
  get overlayWc() { return this.overlayView ? this.overlayView.webContents : null; }
  get panelWc() { return this.panel && !this.panel.webContents.isDestroyed() ? this.panel.webContents : null; }
  displayBounds() { return screen.getPrimaryDisplay().bounds; }
  preload(name) { return path.join(this.root, 'preload', name); }

  // ---------------------------------------------------------------- arranque

  start() {
    const b = this.displayBounds();
    this.win = new BrowserWindow({
      ...b, frame: false, kiosk: true, show: false, autoHideMenuBar: true, backgroundColor: '#0B1020', title: 'KioskBrowser',
      webPreferences: secureWebPreferences(undefined),
    });
    this.win.setMenu(null);
    this.state = BrowserState.LOADING;
    this.createOverlay();
    this.createPage();
    this.win.on('resize', () => this.fit());
    this.win.on('closed', () => { this.state = BrowserState.CLOSED; this.win = null; });
    screen.on('display-metrics-changed', () => this.refit());
    this.win.once('ready-to-show', () => { this.win.show(); this.win.focus(); });
    this.attachSession(this.pageWc.session);
    if (!this.config.get('deviceId')) {
      this.state = BrowserState.NOT_STARTED; // sin ID de kiosko no se carga el turnero
      this.setupActive = true;
      this.refreshLock();
    } else if (this.disabled) {
      this.refreshLock();
      this.loadTarget(); // carga detrás de «Fuera de servicio»
    } else this.loadTarget();
    this.monitor.start();
  }

  refit() {
    const b = this.displayBounds();
    if (this.win && !this.win.isDestroyed()) this.win.setBounds(b);
    this.fit();
  }

  fit() {
    if (!this.win || this.win.isDestroyed()) return;
    const [w, h] = this.win.getContentSize();
    this.pageView?.setBounds({ x: 0, y: 0, width: w, height: h });
    this.panel?.setBounds({ x: 0, y: 0, width: w, height: h });
    this.layoutOverlay();
  }

  // ---------------------------------------------------------------- la página del turnero

  createPage() {
    const view = new WebContentsView({
      webPreferences: secureWebPreferences(this.preload('kiosk.js'), { autoplayPolicy: 'no-user-gesture-required', backgroundThrottling: false }),
    });
    view.setBackgroundColor('#FFFFFF');
    this.pageView = view;
    this.win.contentView.addChildView(view);
    if (this.overlayView) this.win.contentView.addChildView(this.overlayView); // la capa de estado siempre encima
    if (this.panel) this.win.contentView.addChildView(this.panel); // y el panel por encima de todo
    this.fit();
    const wc = view.webContents;

    wc.setWindowOpenHandler(({ url }) => {
      // target=_blank y window.open se quedan en esta vista; solo http/https (nunca ventanas nuevas).
      if (isAllowedNavigation(url)) setImmediate(() => { if (!wc.isDestroyed()) wc.loadURL(url).catch(() => {}); });
      return { action: 'deny' };
    });
    const guard = (e) => { if (!isAllowedNavigation(e.url)) e.preventDefault(); };
    wc.on('will-navigate', guard);
    wc.on('will-redirect', guard);
    wc.on('will-frame-navigate', guard);

    wc.on('did-start-loading', () => {
      this.pageError = false;
      this.state = BrowserState.LOADING;
      if (this.config.get('showProgress') && this.ov.mode === 'none') this.setOverlay({ mode: 'progress' });
    });
    wc.on('did-stop-loading', () => {
      if (this.ov.mode === 'progress') this.setOverlay({ mode: 'none' });
      // did-start-loading también salta con iframes y subrecursos; did-finish-load solo con el marco principal.
      if (!this.pageError && this.state === BrowserState.LOADING) this.state = BrowserState.OK;
    });
    wc.on('did-finish-load', () => {
      wc.executeJavaScript(KIOSK_JS).catch(() => {});
      this.applyZoom();
      if (!this.pageError) {
        this.state = BrowserState.OK;
        this.hideOverlay();
      }
    });
    wc.on('did-fail-load', (_e, code, desc, url, isMainFrame) => {
      if (code === -3 || !isMainFrame) return; // -3 = navegación reemplazada por otra
      const online = conn.state() !== conn.State.NO_NETWORK;
      const category = categoryForLoadError(code, online);
      this.pageError = true;
      this.state = BrowserState.PAGE_ERROR;
      this.showLoadFailure(`net::${desc}`);
      if (category !== 'SSL') { // los certificados inválidos ya se registran en certificate-error
        const hdr = headersText(this.requestHeaders.get(url));
        this.log(category, 'ERROR', `No cargó la página · ${shortUrl(url)} · net::${desc}`, url, String(code),
          `GET ${url}\n\n── Cabeceras de la petición ──\n${hdr}`);
      }
    });
    wc.on('render-process-gone', (_e, details) => this.onRendererGone(details));
    wc.on('console-message', (e) => {
      if (e.level !== 'error') return;
      this.log('JAVASCRIPT', 'ERROR', String(e.message).split('\n')[0].slice(0, 200), e.sourceId ?? '', `línea ${e.lineNumber}`, String(e.message));
    });
    wc.on('before-input-event', (event, input) => this.onKey(event, input, true));
    wc.on('context-menu', (e) => e.preventDefault());
    wc.setVisualZoomLevelLimits(1, 1).catch(() => {}); // sin zoom con pellizco
    wc.on('zoom-changed', () => this.applyZoom()); // Ctrl + rueda no cambia el zoom configurado
  }

  /** Aplica el zoom configurado (% → factor) a la página del turnero. */
  applyZoom() {
    const wc = this.pageWc;
    if (wc && !wc.isDestroyed()) wc.setZoomFactor(this.config.get('zoom') / 100);
  }

  destroyPage() {
    const view = this.pageView;
    if (!view) return;
    this.pageView = null;
    try { this.win.contentView.removeChildView(view); } catch { /* ya quitada */ }
    if (!view.webContents.isDestroyed()) view.webContents.close();
  }

  /** Hooks de red de la sesión: HTTP de la página principal y recursos que no cargan. */
  attachSession(ses) {
    const filter = { urls: ['http://*/*', 'https://*/*'] };
    ses.webRequest.onSendHeaders(filter, (d) => {
      if (d.resourceType !== 'mainFrame' || d.webContentsId !== this.pageWc?.id) return;
      this.requestHeaders.set(d.url, d.requestHeaders);
      if (this.requestHeaders.size > 20) this.requestHeaders.delete(this.requestHeaders.keys().next().value);
    });
    ses.webRequest.onCompleted(filter, (d) => {
      if (d.resourceType !== 'mainFrame' || d.webContentsId !== this.pageWc?.id || d.statusCode < 400) return;
      this.log('HTTP', d.statusCode >= 500 ? 'ERROR' : 'WARNING', `HTTP ${d.statusCode} · página ${shortUrl(d.url)}`, d.url, String(d.statusCode),
        `${d.method} ${d.url}\nEstado: ${d.statusCode} ${d.statusLine ?? ''}` +
          `\n\n── Cabeceras de la petición ──\n${headersText(this.requestHeaders.get(d.url))}` +
          `\n\n── Cabeceras de la respuesta ──\n${headersText(d.responseHeaders)}`);
    });
    ses.webRequest.onErrorOccurred(filter, (d) => {
      // Sin red fallan todos los recursos a la vez: eso ya lo cuenta el aviso de conexión.
      if (d.resourceType === 'mainFrame' || d.webContentsId !== this.pageWc?.id || d.error === 'net::ERR_ABORTED') return;
      // ERR_CACHE_MISS: Chromium probó solo la caché y luego descarga el recurso normalmente; no es una falla.
      if (d.error === 'net::ERR_CACHE_MISS') return;
      if (conn.state() === conn.State.NO_NETWORK) return;
      let host = '';
      try { host = new URL(d.url).host; } catch { /* url rara */ }
      this.log('RESOURCE', 'WARNING', `Recurso no cargado · ${host} · ${d.error}`, d.url, d.error);
    });
  }

  onRendererGone(details) {
    if (details.reason === 'clean-exit') return;
    const crashed = details.reason !== 'oom';
    this.log('RENDERER', 'CRITICAL', crashed ? 'El motor de la página falló' : 'El sistema cerró el motor de la página por falta de memoria',
      this.pageWc?.getURL?.() ?? '',
      '', `Motivo: ${details.reason}. La navegación quedó detenida en la pantalla de recuperación. ` +
        'Se reanuda solo cuando un administrador la recupera con el PIN (sin reinicios automáticos).');
    this.rendererGone = true;
    this.state = BrowserState.RENDERER_GONE;
    this.showRecovery();
  }

  // ---------------------------------------------------------------- carga y reintentos

  loadTarget() {
    if (this.rendererGone || !this.pageWc) return;
    if (!normalizeUrl(this.config.get('targetUrl'))) {
      this.log('CONFIG', 'ERROR', 'La URL de destino configurada no es válida', this.config.get('targetUrl'));
    }
    this.showLoading();
    const url = this.config.buildTargetUrl();
    this.loadedTarget = url;
    this.pageWc.loadURL(url).catch(() => {}); // los fallos llegan por did-fail-load
  }

  /** Recarga explícita de una carga que falló. */
  retryLoad() {
    if (this.rendererGone || !this.pageWc) return;
    const current = this.pageWc.getURL();
    if (!current || current.startsWith('chrome-error:')) {
      this.loadTarget();
    } else {
      this.showLoading();
      this.pageWc.reload();
    }
  }

  /** Reintento manual: sin red no se intenta cargar (se informa); con red se recarga con indicador de carga. */
  manualRetry() {
    if (conn.state() === conn.State.NO_NETWORK) {
      this.netState = conn.State.NO_NETWORK;
      this.setConn('Sigue sin conexión. La página no se recargó.');
      return;
    }
    this.retryLoad();
  }

  /** Recuperar tras la caída del motor: se descarta la vista rota y se crea una nueva. */
  recoverNavigation() {
    this.rendererGone = false;
    this.pageError = false;
    this.destroyPage();
    this.createPage();
    this.loadTarget();
  }

  // ---------------------------------------------------------------- conectividad

  connectionLabel() {
    return `Red: ${conn.transport() ?? 'ninguna'} · ${this.netState.label}`;
  }

  /**
   * Cambio de conectividad (solo llega cuando el estado cambia). Nunca recarga la página:
   * A) la página no cargó -> se actualiza el indicador y el usuario decide cuándo reintentar;
   * B) la página ya funciona -> aviso discreto, la página sigue visible con su estado y sesión.
   */
  onConnectivity(state) {
    if (this.rendererGone || !this.pageView) return;
    this.netState = state;
    if (state === conn.State.ONLINE) this.sawOnline = true;
    const lost = state === conn.State.NO_NETWORK || (state === conn.State.NO_INTERNET && this.sawOnline);
    if (this.pageError || FULL_MODES.has(this.ov.mode)) {
      if (this.ov.mode === 'banner') this.setOverlay({ mode: 'none' });
      if (this.pageError) this.setConn(state === conn.State.ONLINE ? 'Conexión recuperada. Pulsa Reintentar.' : this.connectionLabel());
      return;
    }
    if (lost) {
      this.showBanner(false);
      if (!this.wasOffline) {
        this.wasOffline = true;
        this.log('NETWORK', 'WARNING', `Se perdió la conexión a Internet (${state.label})`, this.pageWc?.getURL() ?? '');
      }
    } else if (this.wasOffline) {
      this.wasOffline = false;
      this.showBanner(true);
    }
  }

  /** Situación A: la página principal no cargó. Se distingue sin red / sin Internet / servidor caído con una comprobación puntual. */
  async showLoadFailure(description) {
    const net = conn.state();
    this.netState = net;
    if (net === conn.State.NO_NETWORK) return this.showOffline();
    this.showErrorScreen({ title: 'No se pudo cargar la página', message: description, button: 'Reintentar', buttonIcon: 'refresh', icon: 'error' });
    this.setConn('Comprobando el servidor…');
    if (this.serverCheckRunning) return undefined;
    this.serverCheckRunning = true;
    const check = await conn.probeServer(this.config.get('targetUrl'));
    if (check.status !== conn.Server.OK && this.pageError) await conn.probeInternet();
    this.serverCheckRunning = false;
    if (!this.pageView || !this.pageError || this.rendererGone) return undefined;
    this.netState = conn.state();
    if (check.status === conn.Server.OK) {
      this.setConn(`${this.connectionLabel()} · servidor disponible`);
    } else if (this.netState === conn.State.NO_INTERNET) {
      this.showOffline();
    } else {
      this.showErrorScreen({
        title: 'El sistema no responde',
        message: 'Hay conexión a Internet, pero el servidor del turnero no está disponible. Inténtalo de nuevo en unos minutos.',
        button: 'Reintentar', buttonIcon: 'refresh', icon: 'error',
      });
      this.setConn(`Servidor: ${check.status.label} (${check.detail})`);
    }
    return undefined;
  }

  showOffline() {
    this.showErrorScreen({
      title: 'Sin conexión',
      message: 'No podemos establecer conexión con el sistema. Verifica la conexión de red',
      button: 'Reintentar', buttonIcon: 'refresh', icon: 'wifi_off',
    });
    this.setConn(this.connectionLabel());
  }

  // ---------------------------------------------------------------- capa de estado (overlay)

  createOverlay() {
    const view = new WebContentsView({ webPreferences: secureWebPreferences(this.preload('panel.js')) });
    view.setBackgroundColor('#00000000');
    view.setVisible(false);
    this.overlayView = view;
    this.win.contentView.addChildView(view);
    const wc = view.webContents;
    wc.on('did-finish-load', () => { this.overlayReady = true; this.sendOverlay(); });
    wc.on('will-navigate', (e) => e.preventDefault());
    wc.setWindowOpenHandler(() => ({ action: 'deny' }));
    wc.on('before-input-event', (event, input) => this.onKey(event, input));
    wc.loadFile(path.join(this.root, 'panel', 'overlay.html')).catch(() => {});
  }

  isFull() { return FULL_MODES.has(this.ov.mode); }

  layoutOverlay() {
    if (!this.overlayView || !this.win || this.win.isDestroyed()) return;
    const [w, h] = this.win.getContentSize();
    const bw = Math.min(680, w - 32);
    const bounds = {
      banner: { x: Math.round((w - bw) / 2), y: 16, width: bw, height: 84 },
      progress: { x: 0, y: 0, width: w, height: 4 },
    }[this.ov.mode] ?? { x: 0, y: 0, width: w, height: h };
    this.overlayView.setBounds(bounds);
  }

  sendOverlay() {
    if (this.overlayReady && this.overlayWc && !this.overlayWc.isDestroyed()) this.overlayWc.send('overlay:state', this.ov);
  }

  /** Modo que bloquea la capa de estado: nada (loading, banner, progress, error…) lo pisa; solo el panel queda encima. */
  lockMode() { return this.setupActive ? 'setup' : this.disabled ? 'disabled' : null; }

  isSetup() { return this.setupActive; }

  /** Muestra el modo bloqueante, o (si ya no hay ninguno) restaura lo que se había querido mostrar mientras tanto. */
  refreshLock() {
    const lock = this.lockMode();
    if (lock === 'setup') return this.setOverlay({ mode: 'setup' });
    if (lock === 'disabled') return this.setOverlay({ mode: 'disabled', kioskId: this.config.get('deviceId') });
    const s = this.suppressed;
    this.suppressed = null;
    return this.setOverlay(s && s.mode !== 'banner' && s.mode !== 'progress' ? s : { mode: 'none' });
  }

  /** «Fuera de servicio» sí/no. El turnero sigue cargado detrás y no se recarga. */
  setDisabled(on) {
    if (this.disabled === on) return;
    this.disabled = on;
    this.refreshLock();
  }

  /** Termina la configuración inicial (ya hay ID de kiosko) y carga el turnero. */
  finishSetup() {
    if (!this.setupActive) return;
    this.setupActive = false;
    this.refreshLock();
    this.loadTarget();
  }

  setOverlay(state) {
    const lock = this.lockMode();
    if (lock && state.mode !== lock) { this.suppressed = state; return; }
    clearTimeout(this.bannerTimer);
    this.ov = state;
    if (state.mode === 'none') {
      this.overlayView?.setVisible(false);
      if (!this.panelWc) this.pageWc?.focus();
      return;
    }
    this.layoutOverlay();
    this.overlayView?.setVisible(true);
    this.sendOverlay();
    if (this.isFull() && !this.panelWc) this.overlayWc?.focus();
  }

  showLoading() { this.setOverlay({ mode: 'loading', title: 'Cargando…' }); }

  hideOverlay() { if (this.ov.mode !== 'none' && this.ov.mode !== 'prompt') this.setOverlay({ mode: 'none' }); }

  showErrorScreen(s) {
    this.offlineBannerOff();
    this.setOverlay({ mode: 'error', connText: '', ...s });
  }

  /** Actualiza solo la línea de estado de la red de la pantalla de error. */
  setConn(text) {
    if (this.ov.mode !== 'error' && this.ov.mode !== 'recovery') return;
    this.ov = { ...this.ov, connText: text };
    this.sendOverlay();
  }

  offlineBannerOff() { if (this.ov.mode === 'banner') this.setOverlay({ mode: 'none' }); }

  showBanner(recovered) {
    this.setOverlay({
      mode: 'banner', variant: recovered ? 'recovered' : 'offline',
      text: recovered ? 'Conexión recuperada' : 'Sin conexión a Internet. La página sigue abierta.', check: !recovered,
    });
    if (recovered) this.bannerTimer = setTimeout(() => { if (this.ov.mode === 'banner') this.setOverlay({ mode: 'none' }); }, 4_000);
  }

  /** Aviso breve (no pisa pantallas de error ni el aviso de desconexión). */
  toast(text) {
    if (this.ov.mode !== 'none') return;
    this.setOverlay({ mode: 'banner', variant: 'recovered', text, check: false });
    this.bannerTimer = setTimeout(() => { if (this.ov.mode === 'banner') this.setOverlay({ mode: 'none' }); }, 2_500);
  }

  /** Pantalla de recuperación tras la caída del motor: el administrador decide cuándo seguir. */
  showRecovery() {
    this.setOverlay({
      mode: 'recovery', icon: 'error', connText: '', title: 'El navegador se detuvo',
      message: 'El motor de la página dejó de funcionar y el incidente quedó registrado. Para no perder información no se reinicia solo: ' +
        'un administrador debe recuperar la navegación con el PIN.',
      button: 'Recuperar navegación', buttonIcon: 'lock',
    });
  }

  /** Acciones de los botones de la capa de estado (llegan por IPC desde overlay.html). */
  overlayAction(id) {
    switch (id) {
      case 'retry':
        if (this.rendererGone) this.openPanel({ intent: 'recover' });
        else this.manualRetry();
        break;
      case 'check': // situación B: solo comprueba la conexión; nunca recarga la página que ya funciona
        this.onConnectivity(conn.state());
        if (conn.state() === conn.State.NO_NETWORK) this.sendOverlayToast('Sigue sin conexión. La página no se recargó.');
        break;
      default: break;
    }
  }

  sendOverlayToast(text) {
    if (this.overlayReady) this.overlayWc.send('overlay:state', { ...this.ov, toast: text });
  }

  // ---------------------------------------------------------------- teclas

  /** Teclas físicas configurables: ajustes (pide PIN) y salida (abre el inicio del panel, sin PIN). */
  onKey(event, input, isPage = false) {
    const isKey = (accel) => matchAccelerator(accel, input);
    const settings = this.config.get('settingsKey');
    const exit = this.config.get('exitKey');
    if (!isKey(settings) && !isKey(exit)) {
      // En el turnero se bloquean los atajos del navegador (zoom, recargar, atrás, imprimir…).
      if (isPage && isBlockedShortcut(input, exit)) event.preventDefault();
      return;
    }
    event.preventDefault();
    if (input.type !== 'keyDown' || input.isAutoRepeat) return;
    if (isKey(settings)) this.openPanel({ pin: true });
    else this.openPanel({});
  }

  // ---------------------------------------------------------------- panel de administración

  /**
   * Abre el panel encima del turnero (que sigue cargado). pin:true = empieza por el PIN (tecla de ajustes);
   * intent:'recover' = pide el PIN y recupera la navegación; sin nada = inicio con herramientas bloqueadas
   * (tecla de salida: cada herramienta pide el PIN, como en Android).
   */
  openPanel({ pin = false, intent = 'home' } = {}) {
    if (this.panelWc) { this.panelWc.focus(); return; }
    if (!this.win || this.win.isDestroyed()) return;
    const qa = this.config.get('qaMode');
    this.panelState = { unlocked: qa, intent, saved: false, startAtPin: !qa && (pin || intent === 'recover'), report: null };
    // El panel es una vista dentro de la misma ventana (no una ventana aparte): queda encima de la página y de la capa de estado.
    const view = new WebContentsView({ webPreferences: secureWebPreferences(this.preload('panel.js')) });
    view.setBackgroundColor('#0B1020');
    this.panel = view;
    this.win.contentView.addChildView(view);
    this.fit();
    const wc = view.webContents;
    wc.on('will-navigate', (e) => e.preventDefault());
    wc.setWindowOpenHandler(() => ({ action: 'deny' }));
    wc.on('context-menu', (e) => e.preventDefault());
    wc.on('did-finish-load', () => {
      if (wc.isDestroyed()) return;
      wc.setVisualZoomLevelLimits(1, 1).catch(() => {}); // sin zoom con pellizco (necesita el marco ya cargado)
      wc.focus();
    });
    wc.on('render-process-gone', () => { if (this.panel === view) this.closePanel(); });
    wc.loadFile(path.join(this.root, 'panel', 'index.html')).catch(() => {});
  }

  closePanel() {
    const view = this.panel;
    if (!view) return;
    this.panel = null; // evita que onPanelClosed corra dos veces
    try { this.win?.contentView.removeChildView(view); } catch { /* ya no es hija */ }
    if (!view.webContents.isDestroyed()) view.webContents.close();
    this.onPanelClosed();
  }

  /** Al volver al turnero: se aplica lo guardado (como RESULT_OK en Android). */
  onPanelClosed() {
    const saved = this.panelState?.saved;
    this.panel = null;
    this.panelState = null;
    this.win?.focus();
    if (this.isFull()) this.overlayWc?.focus(); else this.pageWc?.focus();
    if (!saved) return;
    this.onSettingsApplied();
  }

  onSettingsApplied() {
    if (this.setupActive && this.config.get('deviceId')) { this.finishSetup(); return; } // el ID se puso desde el panel
    if (this.rendererGone) this.recoverNavigation(); // el administrador decidió recuperar la navegación
    else if (this.pageError) this.loadTarget(); // la página no había cargado: no hay nada que interrumpir
    else if (this.config.buildTargetUrl() !== this.loadedTarget) { this.loadTarget(); this.toast('Configuración aplicada'); }
    else this.toast('Configuración aplicada');
  }
}

module.exports = { Kiosk, BrowserState, KIOSK_JS, secureWebPreferences };
