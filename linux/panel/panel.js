'use strict';
/*
 * Panel de administración de KioskBrowser. Sin frameworks: DOM con una función h(). Toda la lógica de datos
 * vive en el proceso principal; aquí solo se dibuja y se llama a window.kiosk.invoke() (canales en lista blanca).
 */
(function () {
  var api = window.kiosk;
  var icon = window.icon;
  var app = document.getElementById('app');
  var modalRoot = document.getElementById('modal-root');
  var state = { unlocked: false, view: 'home', cleanup: null, version: '' };

  // ---------------------------------------------------------------- utilidades

  function append(e, kids) {
    kids.forEach(function (k) {
      if (Array.isArray(k)) return append(e, k);
      if (k == null || k === false) return;
      e.append(k.nodeType ? k : document.createTextNode(String(k)));
    });
  }

  function h(tag, props) {
    var e = document.createElement(tag);
    Object.keys(props || {}).forEach(function (k) {
      var v = props[k];
      if (v == null || v === false) return;
      if (k === 'class') e.className = v;
      else if (k.indexOf('on') === 0) e.addEventListener(k.slice(2), v);
      else if (k === 'text') e.textContent = v;
      else if (k === 'value' || k === 'checked' || k === 'disabled' || k === 'hidden' || k === 'type' || k === 'maxLength') e[k] = v;
      else e.setAttribute(k, v === true ? '' : v);
    });
    append(e, Array.prototype.slice.call(arguments, 2));
    return e;
  }

  function toast(text) {
    var t = document.getElementById('toast');
    t.textContent = text;
    t.classList.add('show');
    clearTimeout(toast.timer);
    toast.timer = setTimeout(function () { t.classList.remove('show'); }, 3200);
  }

  function call(channel, arg) {
    return api.invoke(channel, arg).then(function (r) {
      if (r && r.error) throw new Error(r.error);
      return r;
    }).catch(function (e) {
      toast(e.message || 'No se pudo completar la acción');
      throw e;
    });
  }

  function bytes(n) {
    if (n == null) return 'No disponible';
    if (n < 1024) return n + ' B';
    var u = ['KB', 'MB', 'GB', 'TB'];
    var v = n / 1024;
    var i = 0;
    while (v >= 1024 && i < u.length - 1) { v /= 1024; i++; }
    return v.toFixed(v >= 100 ? 0 : 1) + ' ' + u[i];
  }

  function uptime(ms) {
    var min = Math.floor(ms / 60000);
    var d = Math.floor(min / 1440);
    var hr = Math.floor((min % 1440) / 60);
    var m = min % 60;
    return d > 0 ? d + ' d ' + hr + ' h ' + m + ' min' : hr > 0 ? hr + ' h ' + m + ' min' : m + ' min';
  }

  function dt(ms) {
    return new Date(ms).toLocaleString('es', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit', second: '2-digit' });
  }

  var TONES = { OK: 'ok', WARNING: 'warn', CRITICAL: 'err', UNAVAILABLE: 'info' };

  // ---------------------------------------------------------------- componentes

  function badge(text, tone) { return h('span', { class: 'badge tone-' + (tone || 'ok') }, text); }

  function row(ic, title, value, bdg, tone) {
    return h('div', { class: 'row' },
      h('span', { class: 'ic' }, icon(ic)),
      h('div', { class: 'grow' }, h('div', { class: 'rt' }, title), h('div', { class: 'rv' }, value)),
      bdg ? badge(bdg, tone) : null);
  }

  function levelRow(ic, title, value, level) {
    return row(ic, title, value, level && level.label, level && TONES[level.name]);
  }

  function header(ic, title, desc) {
    return h('div', { class: 'header' }, h('div', { class: 'ic' }, icon(ic)), h('div', null, h('h2', null, title), desc ? h('div', { class: 'desc' }, desc) : null));
  }

  function card() { return h.apply(null, ['section', { class: 'card' }].concat(Array.prototype.slice.call(arguments))); }

  function logoSvg() {
    var ns = 'http://www.w3.org/2000/svg';
    var svg = document.createElementNS(ns, 'svg');
    svg.setAttribute('viewBox', '0 0 108 108');
    svg.setAttribute('aria-hidden', 'true');
    [['#FFFFFF', 'M30,32h48v36h-48z M34,36v28h40v-28z', 'evenodd'], ['#FFFFFF', 'M50,68h8v6h-8z M40,74h28v4h-28z'],
      ['#67E8F9', 'M47,49h14v11h-14z'], ['#67E8F9', 'M49,49v-3a5,5 0 0 1 10,0v3h-2.5v-3a2.5,2.5 0 0 0 -5,0v3z']].forEach(function (p) {
      var path = document.createElementNS(ns, 'path');
      path.setAttribute('fill', p[0]);
      path.setAttribute('d', p[1]);
      if (p[2]) path.setAttribute('fill-rule', p[2]);
      svg.appendChild(path);
    });
    return svg;
  }

  // ---------------------------------------------------------------- diálogos

  /**
   * opts: icon, title, message, body, wide, buttons:[{label, value, primary, danger, onClick(ctrl)}], cancelValue.
   * Devuelve una promesa con el valor del botón (o cancelValue con Escape).
   */
  function dialog(opts) {
    return new Promise(function (resolve) {
      var previous = document.activeElement;
      var scrim;
      function close(v) {
        scrim.remove();
        if (previous && previous.focus) previous.focus();
        resolve(v);
      }
      var buttons = opts.buttons || [{ label: 'Cerrar', value: true, primary: true }];
      var els = buttons.map(function (b) {
        var el = h('button', {
          type: 'button', class: 'btn ' + (b.primary ? 'primary' : b.danger ? 'danger' : 'text'),
          onclick: function () { if (b.onClick) b.onClick({ close: close, button: el }); else close(b.value); },
        }, b.icon ? icon(b.icon, 'small') : null, b.label);
        el.__primary = !!(b.primary || b.danger);
        return el;
      });
      var box = h('div', { class: 'dialog' + (opts.wide ? ' wide' : ''), role: 'dialog', 'aria-modal': 'true' },
        h('div', { class: 'dh' }, icon(opts.icon || 'info'), h('h2', null, opts.title)),
        opts.message ? h('div', { class: 'msg' }, opts.message) : null,
        opts.body || null,
        h('div', { class: 'btn-row' }, els));
      scrim = h('div', { class: 'scrim', onkeydown: function (e) {
        if (e.key === 'Escape') { e.stopPropagation(); close(opts.cancelValue === undefined ? false : opts.cancelValue); }
        else if (e.key === 'Enter' && e.target.tagName === 'INPUT' && e.target.type !== 'checkbox') {
          var p = els.filter(function (x) { return x.__primary; })[0];
          if (p) { e.preventDefault(); p.click(); }
        } else if (e.key === 'Tab') {
          var f = Array.prototype.slice.call(box.querySelectorAll('button:not(:disabled), input, select, textarea'));
          if (!f.length) return;
          var first = f[0];
          var last = f[f.length - 1];
          if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
          else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
        }
      } }, box);
      modalRoot.append(scrim);
      var firstInput = box.querySelector('input:not([type=checkbox]), textarea');
      var primary = els.filter(function (x) { return x.__primary; })[0] || els[0];
      (firstInput || primary).focus();
    });
  }

  function confirmDialog(o) {
    return dialog({
      icon: o.icon, title: o.title, message: o.message, cancelValue: false,
      buttons: [{ label: 'Cancelar', value: false }, { label: o.ok || 'Aceptar', value: true, primary: !o.danger, danger: !!o.danger }],
    });
  }

  /** PIN con teclado en pantalla (táctil) y teclado físico. verify(pin) -> { ok, waitMs }. */
  function askPin(o) {
    var input = h('input', { type: 'password', class: 'pin-display', autocomplete: 'off', maxLength: 64, 'aria-label': 'PIN', inputmode: 'numeric' });
    var err = h('div', { class: 'errtxt', role: 'alert' });
    var okBtn;
    var timer = null;
    function press(ch) { input.value += ch; input.focus(); }
    var keys = ['1', '2', '3', '4', '5', '6', '7', '8', '9', '⌫', '0', 'C'].map(function (k) {
      return h('button', {
        type: 'button', 'aria-label': k === '⌫' ? 'Borrar' : k === 'C' ? 'Limpiar' : k,
        onclick: function () { if (k === '⌫') input.value = input.value.slice(0, -1); else if (k === 'C') input.value = ''; else press(k); input.focus(); },
      }, k);
    });
    function countdown(ms) {
      clearInterval(timer);
      var until = Date.now() + ms;
      okBtn.disabled = true;
      timer = setInterval(function () {
        var left = Math.ceil((until - Date.now()) / 1000);
        if (left <= 0) { clearInterval(timer); okBtn.disabled = false; err.textContent = ''; return; }
        err.textContent = 'Demasiados intentos. Espera ' + left + ' s';
      }, 250);
    }
    return dialog({
      icon: 'lock', title: o.title || 'Acceso protegido', message: o.message || 'Introduce el PIN para abrir las opciones protegidas.',
      cancelValue: false,
      body: h('div', null, input, err, h('div', { class: 'keypad' }, keys)),
      buttons: [
        { label: 'Cancelar', value: false },
        {
          label: o.ok || 'Entrar', primary: true,
          onClick: function (ctrl) {
            okBtn = ctrl.button;
            var pin = input.value;
            if (!pin) return;
            okBtn.disabled = true;
            o.verify(pin).then(function (r) {
              if (r && r.ok) { clearInterval(timer); ctrl.close(true); return; }
              input.value = '';
              input.classList.remove('shake');
              void input.offsetWidth;
              input.classList.add('shake');
              if (r && r.waitMs > 0) countdown(r.waitMs);
              else { err.textContent = 'PIN incorrecto'; okBtn.disabled = false; }
              input.focus();
            }).catch(function () { okBtn.disabled = false; });
          },
        },
      ],
    });
  }

  /** Pide el PIN una vez por visita al panel (como el acceso protegido de Android). */
  function guarded(fn) {
    if (state.unlocked) return fn();
    return askPin({
      verify: function (pin) {
        return api.invoke('pin:verify', { pin: pin }).then(function (r) { if (r.ok) state.unlocked = true; return r; });
      },
    }).then(function (ok) { if (ok) return fn(); return null; });
  }

  // ---------------------------------------------------------------- estructura de pantallas

  function show(view, arg) {
    if (state.cleanup) { state.cleanup(); state.cleanup = null; }
    state.view = view;
    app.textContent = '';
    ({
      home: renderHome, settings: renderSettings, maintenance: renderMaintenance, errors: renderErrors,
      monitor: renderMonitor, updates: renderUpdates,
    })[view](arg);
  }

  function screen(title, o) {
    o = o || {};
    var bar = h('div', { class: 'appbar' },
      h('button', { class: 'icon-btn', 'aria-label': 'Volver', onclick: function () { show('home'); } }, icon('arrow_back')),
      h('div', { class: 'titles' }, h('h1', null, title), h('div', { class: 'sub', id: 'subtitle' }, o.subtitle || '')),
      o.actions || null);
    var body = h('div', { class: 'container' });
    app.append(bar, h('div', { class: 'screen' }, body));
    return body;
  }

  // ---------------------------------------------------------------- inicio

  function renderHome() {
    var body = h('div', { class: 'container' });
    app.append(h('div', { class: 'screen' }, body));
    api.invoke('home:get').then(function (d) {
      var tone = d.qaMode ? 'warn' : 'ok';
      var cards = [];
      function tool(id, ic, title, desc, onClick, extra) {
        var dotEl = extra && extra.dot ? h('i', { class: 'update-dot', id: extra.dot, hidden: !(d.update) }) : null;
        var descEl = h('div', { class: 'd', id: extra && extra.descId }, desc);
        cards.push(h('button', { class: 'tool' + (extra && extra.danger ? ' danger' : ''), 'data-nav': id, onclick: onClick },
          h('span', { class: 'ic' }, icon(ic, 'big'), dotEl),
          h('span', { class: 'grow' }, h('div', { class: 't' }, title), descEl),
          icon('chevron_right', 'chev')));
      }
      var updDesc = d.update ? 'Nueva versión ' + d.update + ' disponible'
        : d.checked ? 'Versión ' + d.installed + ' · al día' : 'Buscar e instalar nuevas versiones';
      tool('settings', 'settings', 'Configuración', 'URL, parámetros, PIN y teclas físicas', function () { guarded(function () { show('settings'); }); }, { dot: 'settingsDot' });
      tool('security', 'shield', 'Seguridad', 'Estado del bloqueo y mecanismos de protección', showSecurity);
      tool('maintenance', 'build', 'Mantenimiento', 'Modo mantenimiento, limpieza, diagnóstico y almacenamiento', function () { guarded(function () { show('maintenance'); }); });
      tool('errors', 'bug', 'Centro de errores', 'Consultar, filtrar y exportar errores registrados', function () { guarded(function () { show('errors'); }); });
      tool('monitor', 'monitor', 'Monitor del equipo', 'Memoria, CPU, almacenamiento, batería, red y navegador', function () { guarded(function () { show('monitor'); }); });
      tool('updates', 'system_update', 'Actualizaciones', updDesc, function () { guarded(function () { show('updates'); }); }, { dot: 'updateDot', descId: 'updDesc' });
      tool('info', 'info', 'Información', 'Versión, desarrollador e instructivo de uso', showInfo);
      tool('logout', 'logout', 'Cerrar sesión del kiosko', 'Termina la sesión gráfica para entrar como administrador', logout, { danger: true });

      body.append(
        h('div', { class: 'hero-head' },
          h('div', { class: 'logo' }, logoSvg()),
          h('h1', null, 'KioskBrowser'),
          h('div', { class: 'tagline' }, 'Tu navegador, tu entorno, tu control'),
          h('span', { class: 'chip tone-' + tone }, h('i', { class: 'dot' }), d.qaMode ? 'Mantenimiento activo · salida libre' : 'Kiosko listo · Sesión dedicada')),
        h('button', { class: 'hero-card', 'data-nav': 'browser', onclick: function () { api.invoke('panel:close'); } },
          h('span', { class: 'circle' }, icon('arrow_forward')),
          h('span', { class: 'grow' },
            h('div', { class: 't' }, 'Abrir navegador'),
            h('div', { class: 'd' }, 'Vuelve al turnero a pantalla completa (sigue cargado, no se recarga)'),
            h('div', { class: 'm' }, d.host + ' · Sede: ' + (d.sede || 'sin definir') + ' · ID: ' + (d.deviceId || 'sin definir'))),
          icon('chevron_right')),
        h('div', { class: 'section-label' }, 'Administración remota'),
        h('div', { class: 'remote-row m', id: 'remoteRow' }, 'Consultando…'),
        h('div', { class: 'section-label' }, 'Herramientas'),
        h('div', { class: 'grid' }, cards));
      var REMOTE = { no_configurada: 'No configurada', conectando: 'Conectando…', pendiente: 'Pendiente de aprobación', conectada: 'Conectada', revocada: 'Revocada', sin_conexion: 'Sin conexión' };
      api.invoke('remote:status').then(function (r) {
        var el = document.getElementById('remoteRow');
        if (!el || !r || r.error) return;
        el.textContent = (REMOTE[r.state] || r.state) + (r.lastError && r.state !== 'conectada' ? ' · ' + r.lastError : '');
      }).catch(function () {});
      var first = body.querySelector('.hero-card');
      if (first) first.focus();

      // Punto de actualización (engranaje y tarjeta): consulta si la última tiene más de 6 h, sin diálogos.
      api.invoke('updates:refresh').then(function (u) {
        if (state.view !== 'home') return;
        ['settingsDot', 'updateDot'].forEach(function (id) { var el = document.getElementById(id); if (el) el.hidden = !u.update; });
        var dsc = document.getElementById('updDesc');
        if (dsc) dsc.textContent = u.update ? 'Nueva versión ' + u.update + ' disponible' : u.checked ? 'Versión ' + u.installed + ' · al día' : 'Buscar e instalar nuevas versiones';
      }).catch(function () {});
    });
  }

  function statusRow(ic, title, value, bdg, tone) { return row(ic, title, value, bdg, tone); }

  function showSecurity() {
    api.invoke('security:get').then(function (s) {
      dialog({
        icon: 'shield', title: 'Seguridad', message: 'Así está protegido este equipo', wide: true,
        body: h('div', { class: 'rows' },
          statusRow('lock', 'Sesión del equipo', 'Sesión dedicada: solo se ejecuta KioskBrowser y se relanza si se cierra', 'Total', 'ok'),
          s.qaMode
            ? statusRow('logout', 'Acceso al panel', 'Modo mantenimiento: el panel no pide PIN', 'Mant.', 'warn')
            : statusRow('logout', 'Acceso al escritorio', 'No hay escritorio ni otras aplicaciones: solo el turnero', 'OK', 'ok'),
          s.pinIsDefault
            ? statusRow('shield', 'PIN de configuración', 'Usa el PIN por defecto. Cámbialo en Configuración.', 'Revisar', 'warn')
            : statusRow('shield', 'PIN de configuración', 'PIN personalizado configurado (guardado con hash y sal)', 'OK', 'ok'),
          statusRow('keyboard', 'Teclas físicas', 'Ajustes: ' + s.settingsKey + ' · Salir: ' + s.exitKey),
          s.qaMode
            ? statusRow('bug', 'Modo mantenimiento', 'Activo: no se pide el PIN', 'Mant.', 'warn')
            : statusRow('bug', 'Modo mantenimiento', 'Inactivo')),
      });
    });
  }

  function showInfo() {
    api.invoke('info:get').then(function (i) {
      dialog({
        icon: 'info', title: 'KioskBrowser', message: 'Versión ' + i.version + ' · Navegador kiosko para Ubuntu', wide: true,
        body: h('div', { class: 'rows' },
          statusRow('public', 'Qué hace', 'Muestra una sola web a pantalla completa y le envía la sede, el ID y los parámetros configurados.'),
          statusRow('tag', 'Versión', i.version),
          statusRow('settings', 'Desarrollador', 'Sabbag Radiólogos'),
          statusRow('keyboard', 'Equipo', i.device + ' · ' + i.arch),
          statusRow('info', 'Sistema', i.os + ' (kernel ' + i.kernel + ')'),
          statusRow('code', 'Motor de la página', i.engine)),
        cancelValue: 'close',
        buttons: [{ label: 'Cerrar', value: 'close' }, { label: 'Instructivo de uso', value: 'help', primary: true, icon: 'help' }],
      }).then(function (v) { if (v === 'help') showHelp(); });
    });
  }

  function showHelp() {
    api.invoke('security:get').then(function (s) {
      dialog({
        icon: 'help', title: 'Instructivo de uso', wide: true,
        message: '1. En Configuración (pide PIN) escribe la URL, la sede y el ID del equipo y pulsa Guardar.\n\n' +
          '2. El turnero se muestra a pantalla completa y se queda cargado: el panel se abre encima y, al volver, no lo recarga.\n\n' +
          'Teclado físico (USB o Bluetooth):\n• ' + s.settingsKey + ': abre el panel (pide el PIN, por defecto 1234).\n' +
          '• ' + s.exitKey + ': abre el inicio del panel; cada herramienta pide el PIN.\n\n' +
          'Modo mantenimiento (Mantenimiento → Modo mantenimiento, con PIN): el panel no pide PIN. Desactívalo antes de entregar el equipo.\n\n' +
          'Cerrar sesión del kiosko (con PIN): termina la sesión gráfica para que un administrador entre con su propio usuario desde la pantalla de inicio de sesión.',
        buttons: [{ label: 'Entendido', value: true, primary: true }],
      });
    });
  }

  function logout() {
    guarded(function () {
      return askPin({
        title: 'Cerrar sesión del kiosko', ok: 'Cerrar sesión',
        message: 'Se terminará la sesión gráfica de este usuario para que un administrador entre con su propio usuario desde la pantalla de inicio de sesión. Escribe el PIN para confirmar.',
        verify: function (pin) { return api.invoke('session:logout', { pin: pin }); },
      }).then(function (ok) { if (ok) toast('Cerrando la sesión…'); });
    });
  }

  // ---------------------------------------------------------------- configuración

  function renderSettings() {
    var body = screen('Configuración');
    api.invoke('settings:get').then(function (c) {
      var f = Object.assign({}, c);
      var saved = false;
      var capturing = null;
      var errs = {};

      function field(id, label, input, hint) {
        return h('div', { class: 'field' }, h('label', { for: id }, label), input, hint ? h('div', { class: 'hint' }, hint) : null, h('div', { class: 'error', id: 'err-' + id, hidden: true }));
      }
      function setErr(id, text) {
        var e = document.getElementById('err-' + id);
        if (!e) return;
        e.hidden = !text;
        e.textContent = text || '';
        var inp = document.getElementById(id);
        if (inp) inp.classList.toggle('invalid', !!text);
      }
      function text(id, key, o) {
        o = o || {};
        return h(o.area ? 'textarea' : 'input', {
          id: id, type: o.area ? null : (o.type || 'text'), value: f[key] || '', autocomplete: 'off', spellcheck: 'false',
          oninput: function (e) { f[key] = e.target.value; if (key !== 'pin' && key !== 'pinConfirm') preview(); setErr(id, ''); },
        });
      }
      var previewEl = h('div', { class: 'preview', id: 'url-preview' }, '…');
      var timer;
      function preview() {
        clearTimeout(timer);
        timer = setTimeout(function () {
          api.invoke('settings:preview', { targetUrl: f.targetUrl, sede: f.sede, deviceId: f.deviceId, customParams: f.customParams })
            .then(function (r) { previewEl.textContent = r.url || 'Escribe una URL válida para ver el resultado'; }).catch(function () {});
        }, 120);
      }
      f.pin = ''; f.pinConfirm = '';

      function keyBox(which, label) {
        var key = h('span', { class: 'key', id: 'key-' + which }, f[which]);
        var btn = h('button', { class: 'btn', type: 'button', onclick: function () { startCapture(which); } }, icon('keyboard', 'small'), 'Asignar');
        return h('div', { class: 'field' }, h('span', { class: 'lbl' }, label), h('div', { class: 'keybox' }, key, btn), h('div', { class: 'error', id: 'err-key-' + which, hidden: true }));
      }
      function startCapture(which) {
        stopCapture();
        capturing = which;
        var k = document.getElementById('key-' + which);
        k.textContent = 'Presiona una tecla…';
        k.classList.add('capturing');
        if (document.activeElement) document.activeElement.blur();
      }
      function stopCapture() {
        capturing = null;
        ['settingsKey', 'exitKey'].forEach(function (w) {
          var k = document.getElementById('key-' + w);
          if (k) { k.textContent = f[w]; k.classList.remove('capturing'); }
        });
      }
      function onKey(e) {
        if (!capturing) return;
        e.preventDefault();
        e.stopPropagation();
        if (e.key === 'Escape') return stopCapture();
        if (['Control', 'Shift', 'Alt', 'Meta', 'AltGraph'].indexOf(e.key) >= 0) return;
        var which = capturing;
        api.invoke('keys:fromEvent', { key: e.key, ctrlKey: e.ctrlKey, altKey: e.altKey, shiftKey: e.shiftKey, metaKey: e.metaKey }).then(function (r) {
          if (!r.accelerator) toast('Esa tecla no se puede asignar');
          else f[which] = r.accelerator;
          stopCapture();
        });
      }
      document.addEventListener('keydown', onKey, true);
      state.cleanup = function () { document.removeEventListener('keydown', onKey, true); clearTimeout(timer); };

      var themeBtns = [['system', 'Sistema'], ['light', 'Claro'], ['dark', 'Oscuro']].map(function (t) {
        return h('button', {
          type: 'button', 'aria-pressed': String(f.theme === t[0]), 'data-theme': t[0],
          onclick: function () {
            f.theme = t[0];
            themeBtns.forEach(function (b) { b.setAttribute('aria-pressed', String(b.getAttribute('data-theme') === f.theme)); });
            api.invoke('settings:theme', { theme: f.theme }); // el tema se aplica en vivo
          },
        }, t[1]);
      });
      var orient = h('select', { id: 'orientation', onchange: function (e) { f.orientation = e.target.value; } },
        [['keep', 'Mantener la del sistema (no girar)'], ['normal', 'Sin girar (posición original de la pantalla)'], ['left', 'Girada 90° a la izquierda'],
          ['right', 'Girada 90° a la derecha'], ['inverted', 'Girada 180° (invertida)']].map(function (o) {
          return h('option', { value: o[0], selected: f.orientation === o[0] }, o[1]);
        }));
      var zoomSel = h('select', { id: 'zoom', onchange: function (e) { f.zoom = e.target.value; } },
        [100, 110, 125, 150, 175, 200].map(function (z) {
          return h('option', { value: String(z), selected: Number(f.zoom) === z }, z + ' %');
        }));
      var progressBtn = h('button', {
        type: 'button', role: 'switch', 'aria-checked': String(f.showProgress), 'aria-label': 'Barra de progreso',
        onclick: function () { f.showProgress = !f.showProgress; progressBtn.setAttribute('aria-checked', String(f.showProgress)); },
      });
      var cancelBtn = h('button', { class: 'btn', type: 'button', onclick: function () { show('home'); } }, 'Cancelar');

      body.append(
        card(header('link', 'General', 'Página que abre el kiosko y datos que recibe'),
          h('div', { class: 'cols' },
            field('targetUrl', 'URL de destino', text('targetUrl', 'targetUrl'), 'Debe empezar por http:// o https://'),
            field('sede', 'Sede', text('sede', 'sede')),
            field('deviceId', 'ID de kiosko (obligatorio)', text('deviceId', 'deviceId'), 'Letras, números, punto, guion o guion bajo (máx. 40)')),
          field('customParams', 'Parámetros adicionales', text('customParams', 'customParams', { area: true }), 'clave=valor, uno por línea o separados por &'),
          h('div', { class: 'lbl' }, 'URL resultante'), previewEl),
        card(header('shield', 'Seguridad', 'PIN de acceso y teclas físicas'),
          h('div', { class: 'cols' },
            field('pin', 'PIN nuevo', text('pin', 'pin', { type: 'password' }), c.pinIsDefault ? 'Hoy usa el PIN por defecto: cámbialo. Vacío = no cambiar.' : 'Vacío = conservar el actual. Se guarda con hash y sal.'),
            field('pinConfirm', 'Repite el PIN nuevo', text('pinConfirm', 'pinConfirm', { type: 'password' }))),
          h('div', { class: 'cols' }, keyBox('settingsKey', 'Tecla para abrir el panel (pide PIN)'), keyBox('exitKey', 'Tecla de salida (inicio del panel)')),
          h('div', { class: 'error', id: 'err-keys', hidden: true })),
        card(header('palette', 'Apariencia y comportamiento', 'Tema, orientación de la pantalla e indicadores de carga'),
          h('div', { class: 'field' }, h('span', { class: 'lbl' }, 'Tema'), h('div', { class: 'seg', role: 'group', 'aria-label': 'Tema' }, themeBtns)),
          h('div', { class: 'field' }, h('label', { for: 'orientation' }, 'Orientación de la pantalla'), orient,
            h('div', { class: 'hint' }, 'Se aplica a la pantalla principal al iniciar. En el kiosko, al guardar un giro nuevo la app se reinicia sola (unos 3 s) para aplicarlo')),
          h('div', { class: 'field' }, h('label', { for: 'zoom' }, 'Zoom de la página'), zoomSel,
            h('div', { class: 'hint' }, 'Tamaño del turnero en pantalla. Se aplica al guardar')),
          h('div', { class: 'switch field' }, h('div', null, h('div', { class: 'lbl' }, 'Barra de progreso'),
            h('div', { class: 'hint' }, 'Muestra el avance al cargar páginas en el kiosko')), progressBtn)),
        h('div', { class: 'savebar' }, cancelBtn,
          h('button', { class: 'btn primary', type: 'button', onclick: function () { save(cancelBtn); } }, icon('check', 'small'), 'Guardar')));
      preview();

      function save(cancel) {
        api.invoke('settings:save', f).then(function (r) {
          ['targetUrl', 'deviceId', 'pin', 'keys'].forEach(function (k) { setErr(k, ''); });
          if (!r.ok) {
            errs = r.errors || {};
            if (errs.targetUrl) { setErr('targetUrl', errs.targetUrl); document.getElementById('targetUrl').focus(); }
            if (errs.deviceId) { setErr('deviceId', errs.deviceId); if (!errs.targetUrl) document.getElementById('deviceId').focus(); }
            if (errs.pin) { setErr('pin', errs.pin); setErr('pinConfirm', ''); }
            if (errs.keys) setErr('keys', errs.keys);
            toast(errs.general || errs.targetUrl || errs.deviceId || errs.pin || errs.keys || 'Revisa los datos');
            return;
          }
          saved = true;
          f.pin = ''; f.pinConfirm = '';
          document.getElementById('pin').value = '';
          document.getElementById('pinConfirm').value = '';
          cancel.textContent = 'Cerrar';
          toast('✓ Configuración guardada');
        });
      }
      void saved;
    });
  }

  // ---------------------------------------------------------------- mantenimiento

  function renderMaintenance() {
    var body = screen('Mantenimiento', { actions: h('button', { class: 'btn text', onclick: load }, icon('refresh', 'small'), 'Actualizar') });
    var modeCard = card();
    var storageCard = card(header('storage', 'Almacenamiento', 'Espacio usado por la app y espacio libre'), h('div', { class: 'rows', id: 'storage-rows' }));
    var diagOut = h('pre', { class: 'out', hidden: true });
    var diagBtn = h('button', { class: 'btn', type: 'button', onclick: diagnose }, icon('bug', 'small'), 'Ejecutar diagnóstico');
    var policyBox = h('div', { class: 'cols' });
    body.append(modeCard, storageCard,
      card(header('build', 'Limpieza selectiva', 'Cada acción pide confirmación'),
        h('div', { class: 'btn-row', style: null },
          h('button', { class: 'btn', onclick: clearCache }, icon('public', 'small'), 'Limpiar caché del navegador'),
          h('button', { class: 'btn', onclick: clearTemp }, icon('storage', 'small'), 'Limpiar archivos temporales'),
          h('button', { class: 'btn', onclick: pruneLogs }, icon('list', 'small'), 'Eliminar registros antiguos'),
          h('button', { class: 'btn danger', onclick: clearLogs }, icon('delete', 'small'), 'Borrar todos los registros')),
        h('p', { class: 'note' }, 'Nunca se borran automáticamente ni con estas acciones: cookies, sesiones iniciadas, localStorage, sessionStorage, datos de formularios ni la configuración del kiosko.')),
      card(header('bug', 'Diagnóstico básico', 'Configuración, red, DNS, servidor, navegador y almacenamiento'), h('div', { class: 'btn-row' }, diagBtn), diagOut),
      card(header('list', 'Conservación de registros', 'Cuántos errores se guardan y por cuánto tiempo'), policyBox,
        h('p', { class: 'note' }, 'Se aplica al iniciar la app, al superar el máximo o con «Eliminar registros antiguos». Tope fijo: 2 MB.')));

    function retention(d) { return d === 0 ? 'Sin límite de días' : d + ' días'; }

    function load() {
      api.invoke('maintenance:get').then(function (m) {
        // modo mantenimiento
        var on = m.qaMode;
        modeCard.textContent = '';
        modeCard.append(
          h('div', { class: 'header' }, h('div', { class: 'ic' }, icon('build')), h('div', { class: 'grow' }, h('h2', null, 'Modo mantenimiento'), h('div', { class: 'desc' }, 'Acceso técnico controlado')),
            h('span', { class: 'badge tone-' + (on ? 'warn' : 'ok') }, on ? 'ACTIVADO' : 'DESACTIVADO')),
          h('p', { class: 'note' }, on
            ? 'El kiosko está desprotegido para tareas técnicas: el panel no pide el PIN. Desactívalo al terminar.'
            : 'Funcionamiento normal del kiosko: sesión dedicada, salida bloqueada y PIN obligatorio para las opciones protegidas.'),
          h('div', { class: 'btn-row' }, h('button', { class: 'btn ' + (on ? '' : 'primary'), onclick: function () { toggleMode(on); } }, on ? 'Desactivar modo mantenimiento' : 'Activar modo mantenimiento')));
        modeCard.style.borderColor = on ? 'var(--warn)' : 'var(--ok)';
        var s = m.storage;
        var rows = document.getElementById('storage-rows');
        rows.textContent = '';
        rows.append(
          row('public', 'Caché del navegador', s.cache == null ? 'No disponible' : bytes(s.cache)),
          row('storage', 'Archivos temporales (exportaciones)', bytes(s.temp)),
          row('list', 'Registros de errores', s.logs.count + ' registros · ' + bytes(s.logs.bytes) + ' (máx. ' + bytes(s.logs.max) + ')'),
          row('lock', 'Datos de la página (cookies, sesión, almacenamiento local)', bytes(s.pageData), 'Se conserva', 'info'),
          row('storage', 'Almacenamiento interno', bytes(s.free) + ' libres de ' + bytes(s.total), s.low ? 'Bajo' : 'OK', s.low ? 'warn' : 'ok'));
        policyBox.textContent = '';
        policyBox.append(
          h('div', { class: 'field' }, h('label', { for: 'maxRecords' }, 'Máximo de registros'),
            h('select', { id: 'maxRecords', onchange: function (e) { savePolicy(Number(e.target.value), m.policy.retentionDays); m.policy.maxRecords = Number(e.target.value); } },
              m.options.maxRecords.map(function (n) { return h('option', { value: n, selected: n === m.policy.maxRecords }, n + ' registros'); }))),
          h('div', { class: 'field' }, h('label', { for: 'retention' }, 'Conservar registros durante'),
            h('select', { id: 'retention', onchange: function (e) { savePolicy(m.policy.maxRecords, Number(e.target.value)); m.policy.retentionDays = Number(e.target.value); } },
              m.options.retentionDays.map(function (n) { return h('option', { value: n, selected: n === m.policy.retentionDays }, retention(n)); }))));
      });
    }

    function savePolicy(max, days) {
      api.invoke('maintenance:policy', { maxRecords: max, retentionDays: days }).then(function () { toast('Política guardada'); });
    }

    function toggleMode(on) {
      if (on) {
        confirmDialog({
          icon: 'lock', title: '¿Desactivar el modo mantenimiento?', ok: 'Desactivar',
          message: 'Se restablece el kiosko: el panel vuelve a pedir el PIN y la salida queda bloqueada.',
        }).then(function (ok) {
          if (ok) api.invoke('maintenance:setMode', { on: false }).then(function () { toast('Modo mantenimiento desactivado: kiosko protegido de nuevo'); load(); });
        });
      } else {
        askPin({
          title: 'Activar modo mantenimiento', ok: 'Activar',
          message: 'Mientras esté activo: el panel no pide el PIN. Sigue activo aunque se cierre la app, hasta que lo desactives. Escribe el PIN para confirmar.',
          verify: function (pin) { return api.invoke('maintenance:setMode', { on: true, pin: pin }); },
        }).then(function (ok) { if (ok) { toast('Modo mantenimiento activado'); load(); } });
      }
    }

    function clearCache() {
      confirmDialog({
        icon: 'public', title: 'Limpiar caché del navegador', ok: 'Limpiar',
        message: 'Se eliminará: la caché HTTP (copias guardadas de imágenes, scripts y estilos). La página las volverá a descargar cuando las necesite.\n\nSe conservará: cookies, sesiones iniciadas, localStorage, sessionStorage, IndexedDB, datos de formularios y la página abierta en el kiosko.',
      }).then(function (ok) { if (ok) api.invoke('maintenance:clearCache').then(function () { toast('Caché del navegador limpiada'); setTimeout(load, 800); }); });
    }
    function clearTemp() {
      confirmDialog({
        icon: 'storage', title: 'Limpiar archivos temporales', ok: 'Limpiar',
        message: 'Se eliminará: archivos temporales de la app (por ejemplo, la última exportación del Centro de errores guardada en la carpeta de la app).\n\nSe conservará: caché del navegador, cookies, sesiones, almacenamiento de la página, registros de errores y configuración.',
      }).then(function (ok) { if (ok) api.invoke('maintenance:clearTemp').then(function (r) { toast('Temporales eliminados: ' + bytes(r.freed) + ' liberados'); load(); }); });
    }
    function pruneLogs() {
      api.invoke('maintenance:get').then(function (m) {
        confirmDialog({
          icon: 'list', title: 'Eliminar registros antiguos', ok: 'Limpiar',
          message: 'Se eliminarán los registros con más de ' + retention(m.policy.retentionDays).toLowerCase() + ' o que superen el máximo de ' + m.policy.maxRecords + ' (política de conservación actual).\n\nSe conservarán los registros más recientes dentro de la política.',
        }).then(function (ok) {
          if (ok) api.invoke('maintenance:pruneLogs').then(function (r) { toast(r.removed === 1 ? 'Se eliminó 1 registro antiguo' : 'Se eliminaron ' + r.removed + ' registros antiguos'); load(); });
        });
      });
    }
    function clearLogs() {
      confirmDialog({
        icon: 'delete', title: 'Borrar todos los registros', ok: 'Borrar', danger: true,
        message: 'Se eliminarán todos los registros del Centro de errores. No se puede deshacer.\n\nNo afecta a la página, las sesiones ni la configuración.',
      }).then(function (ok) { if (ok) api.invoke('maintenance:clearLogs').then(function () { toast('Registros eliminados'); load(); }); });
    }
    function diagnose() {
      diagBtn.disabled = true;
      diagOut.hidden = false;
      diagOut.textContent = 'Ejecutando diagnóstico…';
      api.invoke('maintenance:diagnose').then(function (lines) {
        diagOut.textContent = lines.map(function (l) { return (l.ok ? '✓ ' : '✗ ') + l.name + ': ' + l.value; }).join('\n');
      }).finally(function () { diagBtn.disabled = false; });
    }
    load();
  }

  // ---------------------------------------------------------------- centro de errores

  function renderErrors() {
    var filter = { from: '', to: '', category: '', severity: '', query: '' };
    var selected = new Set();
    var shown = [];
    var info = null;
    var filtersOpen = false;

    var body = screen('Centro de errores', {
      actions: h('div', { class: 'toolbar' },
        h('button', { class: 'btn text', onclick: startExport }, icon('share', 'small'), 'Exportar diagnóstico'),
        h('button', { class: 'btn text', onclick: deleteSelected }, icon('delete', 'small'), 'Eliminar seleccionados')),
    });
    var stats = h('div', { class: 'stats' });
    var last = h('p', { class: 'note', style: null });
    var filtersBtn = h('button', { class: 'btn', onclick: function () { filtersOpen = !filtersOpen; panelEl.hidden = !filtersOpen; } }, icon('filter', 'small'), 'Filtros');
    var selText = h('span', { class: 'rt' });
    var list = h('div', { class: 'rows' });
    var panelEl = h('section', { class: 'card', hidden: true });
    var searchTimer;

    function sel(id, label, options, key) {
      return h('div', { class: 'field' }, h('label', { for: id }, label),
        h('select', { id: id, onchange: function (e) { filter[key] = e.target.value; load(); } }, options.map(function (o) { return h('option', { value: o[0] }, o[1]); })));
    }
    function buildFilters(meta) {
      panelEl.textContent = '';
      panelEl.append(
        h('div', { class: 'cols' },
          h('div', { class: 'field' }, h('label', { for: 'f-from' }, 'Desde'), h('input', { type: 'date', id: 'f-from', value: filter.from, onchange: function (e) { filter.from = e.target.value; load(); } })),
          h('div', { class: 'field' }, h('label', { for: 'f-to' }, 'Hasta'), h('input', { type: 'date', id: 'f-to', value: filter.to, onchange: function (e) { filter.to = e.target.value; load(); } })),
          sel('f-cat', 'Categoría', [['', 'Todas']].concat(Object.keys(meta.categories).map(function (k) { return [k, meta.categories[k]]; })), 'category'),
          sel('f-sev', 'Gravedad', [['', 'Todas']].concat(Object.keys(meta.severities).map(function (k) { return [k, meta.severities[k]]; })), 'severity')),
        h('div', { class: 'field' }, h('label', { for: 'f-q' }, 'Buscar en la descripción'),
          h('input', { type: 'search', id: 'f-q', value: filter.query, autocomplete: 'off', oninput: function (e) { filter.query = e.target.value; clearTimeout(searchTimer); searchTimer = setTimeout(load, 200); } })),
        h('button', { class: 'btn text', onclick: function () { filter = { from: '', to: '', category: '', severity: '', query: '' }; buildFilters(meta); load(); } }, 'Quitar filtros'));
    }

    body.append(stats, last,
      h('div', { class: 'toolbar' }, filtersBtn, h('span', { class: 'grow' }), selText,
        h('button', { class: 'btn text', onclick: function () { shown.forEach(function (e) { selected.add(e.id); }); draw(); } }, 'Todos'),
        h('button', { class: 'btn text', onclick: function () { selected.clear(); draw(); } }, 'Ninguno')),
      panelEl, card(list));

    function sevIcon(e) { return e.severity === 'WARNING' ? 'warning' : 'error'; }

    function draw() {
      var chosen = shown.filter(function (e) { return selected.has(e.id); }).length;
      selText.textContent = chosen + ' seleccionados · ' + shown.length + ' de ' + (info ? info.total : 0) + ' registros';
      filtersBtn.textContent = '';
      filtersBtn.append(icon('filter', 'small'), info && info.active ? 'Filtros (' + info.active + ')' : 'Filtros');
      list.textContent = '';
      if (!shown.length) {
        list.append(h('div', { class: 'empty' }, icon('check'), h('div', null, info && info.total ? 'Ningún registro coincide con los filtros' : 'Sin errores registrados')));
        return;
      }
      shown.forEach(function (e) {
        var cb = h('input', { type: 'checkbox', class: 'cb', checked: selected.has(e.id), 'aria-label': 'Seleccionar', onclick: function (ev) { ev.stopPropagation(); } });
        cb.addEventListener('change', function () { if (cb.checked) selected.add(e.id); else selected.delete(e.id); draw2(); });
        var item = h('div', { class: 'err-item', tabindex: '0', onclick: function () { cb.checked = !cb.checked; cb.dispatchEvent(new Event('change')); } },
          cb,
          h('span', { class: e.severity === 'CRITICAL' ? 'tone-err' : 'tone-warn' }, icon(sevIcon(e), 'big')),
          h('div', { class: 'grow' }, h('div', { class: 'd' }, e.description),
            h('div', { class: 'm' }, dt(e.time) + ' · ' + info.categories[e.category] + ' · ' + info.severities[e.severity])),
          h('button', { class: 'btn text', onclick: function (ev) { ev.stopPropagation(); details(e); } }, 'Ver detalles'));
        item.addEventListener('keydown', function (ev) { if (ev.key === ' ') { ev.preventDefault(); item.click(); } });
        list.append(item);
      });
    }
    function draw2() { // solo el contador (no reconstruye la lista al marcar una casilla)
      var chosen = shown.filter(function (e) { return selected.has(e.id); }).length;
      selText.textContent = chosen + ' seleccionados · ' + shown.length + ' de ' + (info ? info.total : 0) + ' registros';
    }

    function details(e) {
      dialog({
        icon: sevIcon(e), title: info.severities[e.severity] + ' · ' + info.categories[e.category], wide: true,
        body: h('pre', { class: 'out' }, e.detail),
      });
    }

    function load(first) {
      api.invoke('errors:list', filter).then(function (r) {
        if (r.error) { toast(r.error); return; }
        info = r;
        shown = r.entries;
        var ids = new Set(r.entries.map(function (e) { return e.id; }));
        selected.forEach(function (id) { if (!ids.has(id)) selected.delete(id); });
        stats.textContent = '';
        [['Total', r.total, ''], ['Críticos', r.critical, r.critical ? 'tone-err' : ''], ['Advertencias', r.warning, r.warning ? 'tone-warn' : '']].forEach(function (s) {
          stats.append(h('div', { class: 'stat' }, h('div', { class: 'v ' + s[2] }, String(s[1])), h('div', { class: 'l' }, s[0])));
        });
        last.textContent = r.last ? 'Último: ' + dt(r.last.time) + ' · ' + r.last.description : 'Último: ninguno';
        if (first) buildFilters(r);
        draw();
      });
    }

    function chosenEntries() { return shown.filter(function (e) { return selected.has(e.id); }); }

    function deleteSelected() {
      var ids = chosenEntries().map(function (e) { return e.id; });
      if (!ids.length) { toast('Selecciona al menos un registro'); return; }
      confirmDialog({
        icon: 'delete', title: ids.length === 1 ? '¿Eliminar 1 registro?' : '¿Eliminar ' + ids.length + ' registros?', ok: 'Borrar', danger: true,
        message: 'Solo se eliminan los registros seleccionados. No se puede deshacer.',
      }).then(function (ok) {
        if (ok) api.invoke('errors:delete', { ids: ids }).then(function () { selected.clear(); toast('Registros eliminados'); load(); });
      });
    }

    // ---- exportar diagnóstico: secciones -> formato -> resumen -> guardar
    function startExport() {
      var chosen = chosenEntries();
      var errorsN = chosen.filter(function (e) { return e.severity !== 'WARNING'; }).length;
      var warnN = chosen.length - errorsN;
      var keys = Object.keys(info.sections);
      var checked = {};
      keys.forEach(function (k) { checked[k] = k === 'ERRORS' ? errorsN > 0 : k === 'WARNINGS' ? warnN > 0 : true; });
      var boxes = keys.map(function (k) {
        var label = info.sections[k] + (k === 'ERRORS' ? ' (' + errorsN + ')' : k === 'WARNINGS' ? ' (' + warnN + ')' : '');
        return h('label', { class: 'check' }, h('input', { type: 'checkbox', checked: checked[k], onchange: function (e) { checked[k] = e.target.checked; } }), label);
      });
      dialog({
        icon: 'share', title: 'Exportar diagnóstico: ¿qué incluir?', body: h('div', null, boxes),
        buttons: [{ label: 'Cancelar', value: false }, { label: 'Siguiente', value: true, primary: true }],
      }).then(function (ok) { if (ok) chooseFormat(chosen, keys.filter(function (k) { return checked[k]; })); });
    }

    function chooseFormat(chosen, sections) {
      var formats = [['txt', 'TXT · lectura sencilla'], ['json', 'JSON · análisis técnico'], ['zip', 'ZIP · ambos informes']];
      var value = 'txt';
      var radios = formats.map(function (f) {
        return h('label', { class: 'check' }, h('input', { type: 'radio', name: 'fmt', checked: f[0] === 'txt', onchange: function () { value = f[0]; } }), f[1]);
      });
      dialog({
        icon: 'share', title: 'Formato del informe', body: h('div', null, radios),
        buttons: [{ label: 'Cancelar', value: false }, { label: 'Siguiente', value: true, primary: true }],
      }).then(function (ok) { if (ok) preview(chosen, sections, value); });
    }

    function preview(chosen, sections, format) {
      api.invoke('errors:preview', { ids: chosen.map(function (e) { return e.id; }), sections: sections }).then(function (r) {
        if (r.error) { toast(r.error); return; }
        dialog({
          icon: 'share', title: 'Se guardará (' + format.toUpperCase() + ')', wide: true,
          message: r.summary.map(function (s) { return '• ' + s; }).join('\n') +
            '\n\nDestino: ' + (r.usb ? 'la memoria USB conectada (/media/…).' : 'la carpeta de datos de la app (no hay memoria USB montada).') +
            '\n\nNunca se incluyen: PIN, contraseñas, cookies, tokens, datos de autenticación, contenido de formularios, datos del almacenamiento de la página ni parámetros de la URL (sede, ID). Solo salen los registros que seleccionaste.',
          buttons: [{ label: 'Cancelar', value: false }, { label: 'Guardar', value: true, primary: true, icon: 'share' }],
        }).then(function (ok) {
          if (!ok) return;
          api.invoke('errors:export', { format: format }).then(function (x) {
            if (x.error) { toast(x.error); return; }
            dialog({
              icon: 'check', title: 'Diagnóstico guardado', wide: true,
              message: (x.location === 'usb' ? 'Se guardó en la memoria USB:' : 'Se guardó en la carpeta de datos de la app:'),
              body: h('pre', { class: 'out' }, x.path),
              cancelValue: false,
              buttons: [{ label: 'Cerrar', value: false }, { label: 'Copiar contenido', value: true, primary: true, icon: 'list' }],
            }).then(function (copy) {
              if (copy) api.invoke('clipboard:write').then(function (c) { toast(c.ok ? 'Contenido copiado al portapapeles' : 'No se pudo copiar'); });
            });
          }).catch(function () {});
        });
      });
    }

    load(true);
  }

  // ---------------------------------------------------------------- monitor del equipo

  function renderMonitor() {
    var sub;
    var body = screen('Monitor del equipo', { subtitle: 'Actualizando…', actions: h('button', { class: 'btn text', onclick: load }, icon('refresh', 'small'), 'Actualizar') });
    sub = document.getElementById('subtitle');
    var memBar = h('div', { class: 'bar' }, h('i'));
    var sections = {
      mem: h('div', { class: 'rows' }), cpu: h('div', { class: 'rows' }), disk: h('div', { class: 'rows' }), sys: h('div', { class: 'rows' }),
      bat: h('div', { class: 'rows' }), net: h('div', { class: 'rows' }), up: h('div', { class: 'rows' }),
    };
    var checkBtn = h('button', { class: 'btn', onclick: checkServer }, icon('refresh', 'small'), 'Comprobar servidor');
    var thresholds = h('p', { class: 'note' });
    body.append(
      card(header('memory', 'Memoria', 'RAM del equipo'), memBar, sections.mem),
      card(header('code', 'Procesador', 'Uso en este momento y carga del sistema'), sections.cpu),
      card(header('storage', 'Almacenamiento', 'Disco donde guarda sus datos la app'), sections.disk),
      card(header('info', 'Sistema y navegador', 'Equipo, Ubuntu y motor de la página'), sections.sys),
      card(header('battery', 'Batería y temperatura', 'Solo lo que el hardware informa'), sections.bat),
      card(header('wifi_off', 'Conectividad', 'Red, Internet y servidor del turnero (la comprobación del servidor es a pedido)'), sections.net, h('div', { class: 'btn-row' }, checkBtn)),
      card(header('refresh', 'Tiempo de funcionamiento', 'Desde el último encendido y desde el inicio de la app'), sections.up),
      thresholds);

    function fill(el, rows) { el.textContent = ''; el.append.apply(el, rows); }

    function render(m) {
      var s = m.device;
      var t = m.thresholds;
      var pct = s.ramTotal > 0 ? Math.floor((s.ramTotal - s.ramAvailable) * 100 / s.ramTotal) : 0;
      memBar.firstChild.style.width = pct + '%';
      memBar.firstChild.style.background = 'var(--' + (m.levels.ram.name === 'OK' ? 'ok' : m.levels.ram.name === 'WARNING' ? 'warn' : 'err') + ')';
      sub.textContent = 'Actualizado a las ' + new Date().toLocaleTimeString('es');
      fill(sections.mem, [row('memory', 'RAM total', bytes(s.ramTotal)), row('memory', 'RAM disponible', bytes(s.ramAvailable)),
        levelRow('memory', 'RAM usada (aprox.)', bytes(s.ramTotal - s.ramAvailable) + ' (' + pct + ' %)', m.levels.ram)]);
      fill(sections.cpu, [row('code', 'Uso de CPU', s.cpuPct == null ? 'No disponible' : s.cpuPct + ' %'), row('code', 'Núcleos', String(s.cpuCores)), row('code', 'Carga media (1 min)', String(s.load1))]);
      var free = s.storageTotal > 0 ? Math.floor(s.storageFree * 100 / s.storageTotal) : 0;
      fill(sections.disk, [row('storage', 'Espacio total', bytes(s.storageTotal)),
        levelRow('storage', 'Espacio libre', bytes(s.storageFree) + ' (' + free + ' %)', m.levels.storage),
        row('storage', 'Espacio usado', bytes(s.storageTotal - s.storageFree)), row('public', 'Caché de la app', s.cacheBytes == null ? 'No disponible' : bytes(s.cacheBytes))]);
      fill(sections.sys, [row('keyboard', 'Fabricante', s.manufacturer), row('keyboard', 'Modelo', s.model), row('info', 'Sistema', s.osVersion + ' · kernel ' + s.kernel + ' · ' + s.arch),
        row('tag', 'Versión de KioskBrowser', s.appVersion), row('code', 'Motor de la página', s.engine), row('public', 'Estado del navegador', m.browserState)]);
      var b = s.battery;
      fill(sections.bat, [
        levelRow('battery', 'Nivel de batería', !b ? 'No disponible (equipo sin batería)' : b.percent == null ? 'No disponible' : b.percent + ' %', m.levels.battery),
        row('battery', 'Estado de carga', b ? b.charging : 'No disponible'),
        levelRow('battery', 'Temperatura de la batería', b && b.tempC != null ? b.tempC + ' °C' : 'No disponible', m.levels.batteryTemp),
        levelRow('info', 'Temperatura del sistema', s.thermalC != null ? s.thermalC.toFixed(1) + ' °C' : 'No disponible', m.levels.cpuTemp)]);
      net(m.network);
      fill(sections.up, [row('refresh', 'Equipo encendido hace', uptime(s.deviceUptimeMs)), row('refresh', 'KioskBrowser funcionando hace', uptime(s.appUptimeMs))]);
      thresholds.textContent = 'Umbrales: RAM usada advertencia desde ' + t.ramWarning + ' %, crítico desde ' + t.ramCritical + ' %. Almacenamiento: advertencia con menos de ' +
        t.storageWarning + ' % libre, crítico con menos de ' + bytes(t.lowStorage) + '. Batería: advertencia al ' + t.batteryWarning + ' %, crítico al ' + t.batteryCritical +
        ' % (sin cargar). Temperatura del sistema: advertencia desde ' + t.tempWarning + ' °C, crítico desde ' + t.tempCritical + ' °C.';
    }

    function net(n) {
      var tone = n.state.name === 'ONLINE' ? 'ok' : n.state.name === 'NO_INTERNET' ? 'warn' : 'err';
      fill(sections.net, [
        row('wifi_off', 'Estado de red', n.state.label, n.state.name === 'ONLINE' ? 'OK' : 'Revisar', tone),
        row('public', 'Tipo de conexión', n.transport || 'Ninguna'),
        row('link', 'Interfaz', n.iface ? n.iface + (n.address ? ' · ' + n.address : '') : 'Ninguna'),
        row('system_update', 'Servidor del turnero', n.server ? n.server.label + ' (' + n.server.detail + ', ' + new Date(n.server.time).toLocaleTimeString('es') + ')' : 'No comprobado',
          n.server ? (n.server.status === 'OK' ? 'OK' : 'Revisar') : null, n.server && n.server.status === 'OK' ? 'ok' : 'warn')]);
    }

    function checkServer() {
      checkBtn.disabled = true;
      api.invoke('connectivity:check').then(net).finally(function () { checkBtn.disabled = false; });
    }
    function load() {
      sub.textContent = 'Actualizando…';
      api.invoke('monitor:get').then(render);
    }
    load();
  }

  // ---------------------------------------------------------------- actualizaciones

  function renderUpdates() {
    var body = screen('Actualizaciones');
    var rowsEl = h('div', { class: 'rows' });
    var notes = card();
    var statusEl = h('p', { class: 'rv', hidden: true, role: 'status' });
    var bar = h('div', { class: 'bar', hidden: true }, h('i'));
    var checkBtn = h('button', { class: 'btn', onclick: check }, icon('refresh', 'small'), 'Buscar actualizaciones');
    var installBtn = h('button', { class: 'btn primary', hidden: true, onclick: install }, icon('system_update', 'small'), 'Descargar e instalar');
    var busy = false;
    var poll = null;
    var startedAt = 0;
    var off = api.on('updates:progress', function (p) {
      bar.hidden = false;
      bar.classList.remove('indeterminate');
      bar.firstChild.style.width = p.pct + '%';
      bar.firstChild.style.background = 'var(--primary)';
      setStatus(p.pct >= 100 ? 'Verificando…' : 'Descargando… ' + p.pct + ' %');
    });
    state.cleanup = function () { off(); clearInterval(poll); };
    body.append(card(header('system_update', 'Estado', 'Versión instalada y última publicada'), rowsEl, bar, statusEl, h('div', { class: 'btn-row' }, checkBtn, installBtn)), notes);

    function setStatus(t) { statusEl.hidden = !t; statusEl.textContent = t || ''; }
    function fmtDate(iso) { var d = new Date(iso); return isNaN(d) ? iso : d.toLocaleString('es', { dateStyle: 'medium', timeStyle: 'short' }); }

    function render(u) {
      var latest = u.latest;
      var none = 'sin definir';
      var latestText = latest ? latest.version : u.lastError ? 'No se pudo consultar: ' + u.lastError : !u.lastCheckAt ? 'Consultando…' : 'Sin publicaciones';
      var rows = [
        row('tag', 'Versión instalada', u.installed),
        row('system_update', 'Última versión publicada', latestText, latest ? (u.newer ? 'Nueva versión' : 'Al día') : null, u.newer ? 'warn' : 'ok'),
        row('info', 'Publicada el', latest ? fmtDate(latest.publishedAt) : none),
        row('storage', 'Tamaño', latest ? bytes(latest.size) : none),
        row('refresh', 'Última comprobación', u.lastCheckAt ? new Date(u.lastCheckAt).toLocaleTimeString('es') : 'Aún no se consulta'),
      ];
      if (u.status) {
        rows.push(row('build', 'Última instalación', (u.status.result === 'ok' ? 'Correcta' : 'Falló') + ' · ' + (u.status.version || '—') + ' · ' + fmtDate(u.status.time) + (u.status.message ? ' · ' + u.status.message : ''),
          u.status.result === 'ok' ? 'OK' : 'Error', u.status.result === 'ok' ? 'ok' : 'err'));
      }
      rowsEl.textContent = '';
      rowsEl.append.apply(rowsEl, rows);
      notes.hidden = !latest;
      notes.textContent = '';
      if (latest) {
        notes.append(header('list', 'Novedades de la versión ' + latest.version, 'Lo que cambia en esta versión'),
          latest.title ? h('p', { class: 'rv' }, latest.title) : null, h('pre', { class: 'out' }, latest.notes || none));
      }
      installBtn.hidden = !u.newer || !u.supported;
      if (u.newer) installBtn.lastChild.textContent = 'Descargar e instalar v' + latest.version;
      installBtn.disabled = busy;
      checkBtn.disabled = busy;
      return u;
    }

    function refresh() { return api.invoke('updates:get').then(render); }

    function check() {
      checkBtn.disabled = true;
      setStatus('Consultando…');
      api.invoke('updates:check').then(function (u) { setStatus(''); render(u); }).finally(function () { checkBtn.disabled = busy; });
    }

    function install() {
      busy = true;
      installBtn.disabled = true;
      checkBtn.disabled = true;
      startedAt = Date.now();
      bar.hidden = false;
      bar.firstChild.style.width = '0%';
      setStatus('Descargando… 0 %');
      api.invoke('updates:install').then(function (r) {
        if (r.error) { busy = false; bar.hidden = true; setStatus('No se pudo actualizar: ' + r.error); refresh(); return; }
        setStatus('Instalando… un servicio del sistema verifica la firma e instala el paquete; la aplicación se reiniciará sola al terminar.');
        bar.hidden = false;
        bar.classList.add('indeterminate');
        poll = setInterval(function () {
          api.invoke('updates:get').then(function (u) {
            if (u.requestPending || !u.status || Date.parse(u.status.time) < startedAt - 2000) return;
            clearInterval(poll);
            busy = false;
            bar.hidden = true;
            setStatus(u.status.result === 'ok' ? 'Instalada la versión ' + u.status.version + '. La aplicación se reiniciará.' : 'No se pudo actualizar: ' + u.status.message);
            render(u);
          });
        }, 2000);
      }).catch(function () { busy = false; });
    }

    refresh().then(function (u) { if (!u.lastCheckAt || Date.now() - u.lastCheckAt > 6 * 3600 * 1000) check(); });
    // Si la consulta del inicio aún no termina, se refresca cuando llegue.
    setTimeout(refresh, 2500);
  }

  // ---------------------------------------------------------------- navegación con teclado y arranque

  document.addEventListener('keydown', function (e) {
    if (e.key === 'Escape') {
      if (modalRoot.firstChild) return; // el diálogo lo maneja
      if (state.view === 'home') api.invoke('panel:close'); else show('home');
      return;
    }
    if (['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].indexOf(e.key) < 0) return;
    var a = document.activeElement;
    if (a && /^(INPUT|TEXTAREA|SELECT)$/.test(a.tagName) && a.type !== 'checkbox' && a.type !== 'radio') return;
    var scope = modalRoot.firstChild || app;
    var items = Array.prototype.slice.call(scope.querySelectorAll('button:not(:disabled), [tabindex="0"], input[type=checkbox], input[type=radio]'))
      .filter(function (x) { return x.offsetParent !== null; });
    if (!items.length) return;
    if (!a || !scope.contains(a) || items.indexOf(a) < 0) { items[0].focus(); e.preventDefault(); return; }
    var r = a.getBoundingClientRect();
    var cx = r.left + r.width / 2;
    var cy = r.top + r.height / 2;
    var best = null;
    var bestScore = Infinity;
    items.forEach(function (it) {
      if (it === a) return;
      var q = it.getBoundingClientRect();
      var dx = q.left + q.width / 2 - cx;
      var dy = q.top + q.height / 2 - cy;
      var ok = e.key === 'ArrowDown' ? dy > 4 : e.key === 'ArrowUp' ? dy < -4 : e.key === 'ArrowRight' ? dx > 4 : dx < -4;
      if (!ok) return;
      var main = e.key === 'ArrowDown' || e.key === 'ArrowUp' ? Math.abs(dy) : Math.abs(dx);
      var cross = e.key === 'ArrowDown' || e.key === 'ArrowUp' ? Math.abs(dx) : Math.abs(dy);
      var score = main + cross * 2.5;
      if (score < bestScore) { bestScore = score; best = it; }
    });
    if (best) { best.focus(); best.scrollIntoView({ block: 'nearest' }); e.preventDefault(); }
  });

  api.invoke('panel:context').then(function (c) {
    state.unlocked = c.unlocked;
    state.version = c.version;
    show('home');
    if (c.view === 'pin') {
      var recover = c.intent === 'recover';
      askPin({
        title: recover ? 'Recuperar navegación' : 'Acceso protegido',
        message: recover ? 'Escribe el PIN para recuperar la navegación del turnero.' : 'Introduce el PIN para abrir las opciones protegidas.',
        ok: recover ? 'Recuperar' : 'Entrar',
        verify: function (pin) {
          return api.invoke('pin:verify', { pin: pin }).then(function (r) { if (r.ok) state.unlocked = true; return r; });
        },
      }).then(function (ok) { if (!ok) api.invoke('panel:close'); });
    }
  });
})();
