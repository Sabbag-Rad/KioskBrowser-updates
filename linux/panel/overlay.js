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

  function render(s) {
    var mode = s.mode;
    document.body.className = 'overlay ' + (mode === 'prompt' ? 'prompt' : (mode === 'loading' || mode === 'error' || mode === 'recovery') ? 'full' : '');
    root.textContent = '';
    if (mode === 'loading') {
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
