'use strict';
/* Capa de estado del kiosko: cargando, error, sin conexión, recuperación y avisos. La dibuja el main. */
(function () {
  var root = document.getElementById('root');
  var toastTimer = null;

  function el(tag, cls, text) {
    var e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text != null) e.textContent = text;
    return e;
  }

  function button(label, iconName, id, primary) {
    var b = el('button', 'btn' + (primary === false ? '' : ' primary'));
    if (iconName) b.appendChild(window.icon(iconName, 'small'));
    b.appendChild(document.createTextNode(label));
    b.addEventListener('click', function () { window.kiosk.invoke('overlay:action', { id: id }); });
    return b;
  }

  // ---- configuración inicial: ID de kiosko (obligatorio) y sede, con teclado en pantalla (el equipo puede no tener teclado)
  var ID_RE = /^[A-Za-z0-9._-]{1,40}$/;

  function renderSetup() {
    if (root.getAttribute('data-mode') === 'setup') return; // no borrar lo que ya se escribió
    root.setAttribute('data-mode', 'setup');
    var box = el('div', 'ov-center setup');
    box.appendChild(el('h1', null, 'Configuración inicial'));
    box.appendChild(el('p', null, 'Escribe el ID de este kiosko. Es obligatorio y lo usa la administración para identificar el equipo.'));
    var idIn = el('input', 'setup-input');
    idIn.maxLength = 40;
    idIn.placeholder = 'ID de kiosko (obligatorio)';
    idIn.setAttribute('inputmode', 'none');
    idIn.setAttribute('autocomplete', 'off');
    var sedeIn = el('input', 'setup-input');
    sedeIn.maxLength = 80;
    sedeIn.placeholder = 'Sede (opcional)';
    sedeIn.setAttribute('inputmode', 'none');
    sedeIn.setAttribute('autocomplete', 'off');
    var msg = el('div', 'setup-msg');
    var active = idIn;
    var lower = false;
    [idIn, sedeIn].forEach(function (i) { i.addEventListener('focus', function () { active = i; }); });
    idIn.addEventListener('input', function () { idIn.value = idIn.value.replace(/[^A-Za-z0-9._-]/g, ''); });

    function press(ch) {
      if (active.value.length < active.maxLength && (active !== idIn || /^[A-Za-z0-9._-]$/.test(ch))) active.value += ch;
      msg.textContent = '';
    }
    function key(label, onPress, cls) {
      var b = el('button', 'kbd-key' + (cls ? ' ' + cls : ''), label);
      b.type = 'button';
      b.addEventListener('mousedown', function (e) { e.preventDefault(); }); // no quita el foco al campo
      b.addEventListener('click', onPress);
      return b;
    }
    var kb = el('div', 'kbd');
    var letterKeys = [];
    function row(chars) {
      var r = el('div', 'kbd-row');
      chars.split('').forEach(function (c) {
        var isLetter = /[A-Z]/.test(c);
        var k = key(c, function () { press(isLetter && lower ? c.toLowerCase() : c); });
        if (isLetter) letterKeys.push([k, c]);
        r.appendChild(k);
      });
      return r;
    }
    kb.appendChild(row('1234567890'));
    kb.appendChild(row('QWERTYUIOP'));
    kb.appendChild(row('ASDFGHJKL'));
    var r4 = row('ZXCVBNM');
    kb.appendChild(r4);
    var r5 = el('div', 'kbd-row');
    r5.appendChild(key('Aa', function () {
      lower = !lower;
      letterKeys.forEach(function (p) { p[0].textContent = lower ? p[1].toLowerCase() : p[1]; });
    }, 'wide'));
    ['-', '_', '.'].forEach(function (c) { r5.appendChild(key(c, function () { press(c); })); });
    r5.appendChild(key('Espacio', function () { if (active === sedeIn) press(' '); }, 'wide'));
    r5.appendChild(key('Borrar', function () { active.value = active.value.slice(0, -1); msg.textContent = ''; }, 'wide'));
    r5.appendChild(key('Cambiar campo', function () { (active === idIn ? sedeIn : idIn).focus(); }, 'wide'));
    kb.appendChild(r5);

    var save = el('button', 'btn primary', 'Guardar');
    save.type = 'button';
    function submit() {
      var id = idIn.value.trim();
      if (!ID_RE.test(id)) { msg.textContent = 'El ID de kiosko es obligatorio (letras, números, punto, guion o guion bajo; máx. 40)'; idIn.focus(); return; }
      save.disabled = true;
      window.kiosk.invoke('setup:save', { deviceId: id, sede: sedeIn.value.trim() }).then(function (r) {
        save.disabled = false;
        if (r && r.errors) msg.textContent = r.errors.deviceId || r.errors.sede || 'Datos no válidos';
        else if (r && r.error) msg.textContent = r.error;
      }).catch(function () { save.disabled = false; msg.textContent = 'No se pudo guardar'; });
    }
    save.addEventListener('click', submit);
    [idIn, sedeIn].forEach(function (i) { i.addEventListener('keydown', function (e) { if (e.key === 'Enter') submit(); }); });

    box.appendChild(idIn);
    box.appendChild(sedeIn);
    box.appendChild(msg);
    box.appendChild(kb);
    box.appendChild(save);
    root.appendChild(box);
    idIn.focus();
  }

  function render(s) {
    var mode = s.mode;
    document.body.className = 'overlay ' + (mode === 'prompt' ? 'prompt' : (mode === 'loading' || mode === 'error' || mode === 'recovery' || mode === 'setup' || mode === 'disabled') ? 'full' : '');
    if (mode === 'setup') { renderSetup(); return; }
    root.removeAttribute('data-mode');
    root.textContent = '';
    if (mode === 'disabled') {
      var dc = el('div', 'ov-center');
      dc.appendChild(el('h1', null, 'Fuera de servicio'));
      dc.appendChild(el('p', null, 'Este turnero está temporalmente fuera de servicio'));
      if (s.kioskId) dc.appendChild(el('div', 'ov-conn', s.kioskId));
      root.appendChild(dc);
    } else if (mode === 'loading') {
      var c = el('div', 'ov-center');
      c.appendChild(el('div', 'spinner'));
      c.appendChild(el('p', null, s.title || 'Cargando…'));
      root.appendChild(c);
    } else if (mode === 'error' || mode === 'recovery') {
      var box = el('div', 'ov-center');
      var ic = el('div', 'ov-icon');
      ic.appendChild(window.icon(s.icon || 'error'));
      box.appendChild(ic);
      box.appendChild(el('h1', null, s.title));
      box.appendChild(el('p', null, s.message));
      var btn = button(s.button, s.buttonIcon, 'retry');
      box.appendChild(btn);
      box.appendChild(el('div', 'ov-conn', s.connText || ''));
      root.appendChild(box);
      btn.focus();
    } else if (mode === 'prompt') {
      var d = el('div', 'dialog');
      var dh = el('div', 'dh');
      dh.appendChild(window.icon(s.icon || 'refresh'));
      dh.appendChild(el('h2', null, s.title));
      d.appendChild(dh);
      d.appendChild(el('div', 'msg', s.message));
      var row = el('div', 'btn-row');
      row.appendChild(button(s.secondary.label, null, s.secondary.id, false));
      var p = button(s.primary.label, null, s.primary.id, true);
      row.appendChild(p);
      d.appendChild(row);
      root.appendChild(d);
      p.focus();
    } else if (mode === 'banner') {
      var b = el('div', 'banner ' + (s.variant || 'offline'));
      b.appendChild(window.icon(s.variant === 'offline' ? 'wifi_off' : 'check', 'big'));
      var t = el('div', 'grow', s.text);
      b.appendChild(t);
      if (s.check) b.appendChild(button('Comprobar', null, 'check', false));
      root.appendChild(b);
      if (s.toast) {
        t.textContent = s.toast;
        clearTimeout(toastTimer);
        toastTimer = setTimeout(function () { t.textContent = s.text; }, 3000);
      }
    } else if (mode === 'progress') {
      var pr = el('div', 'progress');
      pr.appendChild(el('i'));
      root.appendChild(pr);
    }
  }

  window.kiosk.on('overlay:state', render);
})();
