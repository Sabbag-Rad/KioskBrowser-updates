'use strict';
/*
 * Prueba de humo MANUAL (no forma parte del paquete ni de `npm test`): arranca la app real contra un servidor
 * local, recorre todas las pantallas del panel en tema claro y oscuro y guarda capturas PNG.
 *   KIOSK_SHOTS=/ruta/capturas npx electron . --no-sandbox   (con este archivo como entrada: ver README de tools)
 *   electron tools/smoke.js --no-sandbox
 */
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { app, webContents, nativeTheme } = require('electron');

const SHOTS = process.env.KIOSK_SHOTS || path.join(os.tmpdir(), 'kiosk-shots');
fs.mkdirSync(SHOTS, { recursive: true });
const data = fs.mkdtempSync(path.join(os.tmpdir(), 'kiosk-smoke-'));
process.env.KIOSK_USER_DATA = data;

// Servidor local de prueba: la página pide un recurso inexistente (404) para probar el puente del monitor.
const server = http.createServer((req, res) => {
  if (req.url.split('?')[0] === '/') {
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.end('<!doctype html><title>Turnero de prueba</title><body style="font:40px sans-serif;padding:60px"><h1>Turnero de prueba</h1>' +
      '<p id="p">cargando…</p><script>fetch("/api/nope").then(function(r){document.getElementById("p").textContent="API: "+r.status;});' +
      'document.getElementById("p").textContent += " | AndroidConfig: " + (window.AndroidConfig ? window.AndroidConfig.getParamsJson() : "no");</script>');
  } else { res.statusCode = 404; res.end('no'); }
});
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const log = (...a) => console.log('[smoke]', ...a);

async function main() {
  await new Promise((r) => server.listen(8099, '127.0.0.1', r));
  fs.writeFileSync(path.join(data, 'config.json'), JSON.stringify({ targetUrl: 'http://127.0.0.1:8099/', sede: 'Sede Norte', deviceId: 'EQ-01' }));
  require('../main/main.js');
  await sleep(5000);

  const find = (pred) => webContents.getAllWebContents().find(pred);
  const page = find((w) => w.getURL().startsWith('http://127.0.0.1:8099'));
  log('página cargada:', !!page, page && page.getURL());
  if (page) log('texto página:', await page.executeJavaScript('document.body ? document.body.innerText : "sin body"').catch((e) => 'ERROR ' + e.message));
  if (page) fs.writeFileSync(path.join(SHOTS, 'turnero.png'), (await page.capturePage()).toPNG());

  // F2 -> pide PIN
  page.emit('before-input-event', { preventDefault() {} }, { type: 'keyDown', key: 'F2', isAutoRepeat: false });
  await sleep(2500);
  const panel = find((w) => w.getURL().endsWith('/panel/index.html'));
  log('panel abierto:', !!panel);
  const run = (js) => panel.executeJavaScript(js);
  const shot = async (name) => {
    await sleep(500);
    fs.writeFileSync(path.join(SHOTS, `${name}.png`), (await panel.capturePage()).toPNG());
    log('captura', name);
  };
  const click = (sel) => run(`(function(){var e=document.querySelector(${JSON.stringify(sel)});if(!e)return 'NOEL';e.click();return 'ok'})()`);
  const clickText = (txt) => run(`(function(){var b=[].slice.call(document.querySelectorAll('button')).filter(function(x){return x.textContent.trim()===${JSON.stringify(txt)}})[0];if(!b)return 'NOBTN';b.click();return 'ok'})()`);
  const back = () => run(`document.querySelector('.appbar .icon-btn') && document.querySelector('.appbar .icon-btn').click()`);
  const closeDialog = () => run("(function(){var s=document.querySelector('.scrim');if(s)s.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}));})()");

  for (const theme of ['light', 'dark']) {
    nativeTheme.themeSource = theme;
    await sleep(400);
    const t = theme;
    if (t === 'light') {
      await shot(`${t}-01-pin`);
      // PIN incorrecto y correcto
      await run(`(function(){var i=document.querySelector('.pin-display');i.value='0000';})()`);
      await clickText('Entrar'); await sleep(600); await shot(`${t}-02-pin-error`);
      await run(`document.querySelector('.pin-display').value='1234'`);
      await clickText('Entrar'); await sleep(800);
    }
    await shot(`${t}-03-home`);
    await click('[data-nav=settings]'); await sleep(900); await shot(`${t}-04-settings`);
    await back(); await sleep(300);
    await click('[data-nav=security]'); await sleep(500); await shot(`${t}-05-security`); await closeDialog();
    await click('[data-nav=maintenance]'); await sleep(1200); await shot(`${t}-06-maintenance`);
    await clickText('Ejecutar diagnóstico'); await sleep(4000); await shot(`${t}-07-maintenance-diag`);
    await back(); await sleep(300);
    await click('[data-nav=errors]'); await sleep(1000); await shot(`${t}-08-errors`);
    await clickText('Todos'); await clickText('Exportar diagnóstico'); await sleep(500); await shot(`${t}-09-export-secciones`);
    await clickText('Siguiente'); await sleep(300); await clickText('Siguiente'); await sleep(900); await shot(`${t}-10-export-resumen`);
    await clickText('Guardar'); await sleep(1200); await shot(`${t}-11-export-guardado`); await clickText('Cerrar');
    await back(); await sleep(300);
    await click('[data-nav=monitor]'); await sleep(2500); await shot(`${t}-12-monitor`);
    await back(); await sleep(300);
    await click('[data-nav=updates]'); await sleep(2500); await shot(`${t}-13-updates`);
    await back(); await sleep(300);
    await click('[data-nav=info]'); await sleep(600); await shot(`${t}-14-info`); await clickText('Instructivo de uso'); await sleep(400); await shot(`${t}-15-ayuda`); await clickText('Entendido');
    await click('[data-nav=logout]'); await sleep(500); await shot(`${t}-16-logout`); await clickText('Cancelar');
    await sleep(300);
  }
  log('errores de consola del panel:', JSON.stringify(await run('window.__errs||[]')));
  if (page) log('texto página (final):', JSON.stringify(await page.executeJavaScript('document.body.innerText')));
  if (page) log('AndroidConfig/AndroidLog en la página:', await page.executeJavaScript('typeof AndroidConfig + " " + (typeof AndroidConfig === "object" ? AndroidConfig.getParamsJson() : "") + " | " + typeof AndroidLog'));
  for (const f of fs.readdirSync(data).filter((n) => /^(config|error|log|exports)/i.test(n))) {
    if (f === 'config.json') { log('config.json modo', (fs.statSync(path.join(data, f)).mode & 0o777).toString(8)); continue; }
    if (!fs.statSync(path.join(data, f)).isFile()) continue;
    log('archivo', f, (fs.statSync(path.join(data, f)).mode & 0o777).toString(8));
    if (/error|log/i.test(f)) for (const l of fs.readFileSync(path.join(data, f), 'utf8').split('\n').filter(Boolean)) { try { const o = JSON.parse(l); log('  registro:', JSON.stringify(o).slice(0, 260)); } catch { log('  ', l.slice(0, 100)); } }
  }
  log('FIN');
  app.exit(0);
}

app.whenReady().then(() => main().catch((e) => { console.error('[smoke] FALLÓ', e); app.exit(1); }));
