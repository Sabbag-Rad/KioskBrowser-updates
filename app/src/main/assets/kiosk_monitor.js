/*
 * Monitor de red de KioskBrowser. Se inyecta al inicio de cada documento.
 * Intercepta fetch y XMLHttpRequest; cuando la respuesta es >= 400 o falla la red,
 * envía método, URL, cabeceras, tamaño del payload y respuesta a AndroidLog.report().
 * El contenido del payload (datos de formularios) nunca se envía.
 * No altera las peticiones: solo observa (la respuesta se lee de un clon).
 */
(function () {
  if (window.__kioskMonitor || !window.AndroidLog) return;
  window.__kioskMonitor = true;

  var LIMIT = 8000;

  function cut(s) {
    s = s == null ? '' : String(s);
    return s.length > LIMIT ? s.slice(0, LIMIT) + '…[truncado]' : s;
  }

  function abs(u) {
    try { return new URL(u, location.href).href; } catch (e) { return String(u); }
  }

  function send(o) {
    o.page = location.href;
    try { window.AndroidLog.report(JSON.stringify(o)); } catch (e) { /* nunca romper la página */ }
  }

  function bodyText(b) {
    if (b == null) return '';
    if (typeof b === 'string') return b;
    try {
      if (typeof URLSearchParams !== 'undefined' && b instanceof URLSearchParams) return b.toString();
      if (typeof FormData !== 'undefined' && b instanceof FormData) {
        var o = {};
        b.forEach(function (v, k) { o[k] = typeof v === 'string' ? v : '[archivo]'; });
        return JSON.stringify(o);
      }
      if (typeof Blob !== 'undefined' && b instanceof Blob) return '[Blob ' + b.size + ' bytes]';
      if (b instanceof ArrayBuffer || ArrayBuffer.isView(b)) return '[binario]';
      return JSON.stringify(b);
    } catch (e) {
      return String(b);
    }
  }

  function headersObj(h) {
    var o = {};
    if (!h) return o;
    try {
      if (typeof Headers !== 'undefined' && h instanceof Headers) h.forEach(function (v, k) { o[k] = v; });
      else if (Array.isArray(h)) h.forEach(function (p) { o[p[0]] = p[1]; });
      else for (var k in h) o[k] = h[k];
    } catch (e) { /* ignorar */ }
    return o;
  }

  // ---- fetch ----
  var origFetch = window.fetch;
  if (origFetch) {
    window.fetch = function (input, init) {
      var req = (typeof Request !== 'undefined' && input instanceof Request) ? input : null;
      init = init || {};
      var info = {
        kind: 'fetch',
        method: String(init.method || (req && req.method) || 'GET').toUpperCase(),
        url: abs(req ? req.url : input),
        requestHeaders: headersObj(init.headers || (req && req.headers)),
        requestBodySize: bodyText(init.body).length
      };
      var t0 = Date.now();
      return origFetch.apply(this, arguments).then(function (res) {
        if (res.status >= 400) {
          info.status = res.status;
          info.statusText = res.statusText;
          info.ms = Date.now() - t0;
          info.responseHeaders = headersObj(res.headers);
          res.clone().text().then(
            function (txt) { info.responseBody = cut(txt); send(info); },
            function () { info.responseBody = '[no legible]'; send(info); }
          );
        }
        return res;
      }, function (err) {
        if (!(err && err.name === 'AbortError')) {
          info.status = 0;
          info.ms = Date.now() - t0;
          info.error = String(err);
          send(info);
        }
        throw err;
      });
    };
  }

  // ---- XMLHttpRequest ----
  var XP = XMLHttpRequest.prototype;
  var origOpen = XP.open, origSend = XP.send, origSet = XP.setRequestHeader;

  XP.open = function (method, url) {
    this.__kiosk = { kind: 'xhr', method: String(method).toUpperCase(), url: abs(url), requestHeaders: {} };
    return origOpen.apply(this, arguments);
  };

  XP.setRequestHeader = function (k, v) {
    if (this.__kiosk) this.__kiosk.requestHeaders[k] = v;
    return origSet.apply(this, arguments);
  };

  XP.send = function (body) {
    var x = this, info = x.__kiosk;
    if (info) {
      info.requestBodySize = bodyText(body).length;
      var t0 = Date.now(), aborted = false;
      x.addEventListener('abort', function () { aborted = true; });
      x.addEventListener('loadend', function () {
        if (aborted || (x.status > 0 && x.status < 400)) return;
        info.status = x.status;
        info.statusText = x.statusText;
        info.ms = Date.now() - t0;
        if (x.status === 0) info.error = 'sin respuesta (red, CORS o tiempo de espera)';
        var rh = {};
        (x.getAllResponseHeaders() || '').trim().split(/[\r\n]+/).forEach(function (line) {
          var i = line.indexOf(':');
          if (i > 0) rh[line.slice(0, i).trim()] = line.slice(i + 1).trim();
        });
        info.responseHeaders = rh;
        try {
          info.responseBody = (x.responseType === '' || x.responseType === 'text')
            ? cut(x.responseText)
            : (x.responseType === 'json' ? cut(JSON.stringify(x.response)) : '[' + x.responseType + ']');
        } catch (e) {
          info.responseBody = '[no legible]';
        }
        send(info);
      });
    }
    return origSend.apply(this, arguments);
  };
})();
