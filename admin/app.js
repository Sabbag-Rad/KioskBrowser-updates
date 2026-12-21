'use strict';
// Panel de administración de turneros. Todo dato de la base se inserta con textContent (nunca innerHTML).

const { supabaseUrl, supabaseAnonKey } = window.KB_CONFIG;
const sb = window.supabase.createClient(supabaseUrl, supabaseAnonKey, {
  auth: { persistSession: true, autoRefreshToken: true },
});

const EN_LINEA_MS = 30000; // last_seen reciente = en línea
const CADUCA_MS = 120000;  // misma regla del servidor: órdenes pendientes caducan a los 2 min

const PANTALLAS = {
  turnero: 'Turnero operativo', menu: 'En el menú', cargando: 'Cargando', error: 'Error de carga',
  recuperacion: 'Recuperación', deshabilitado: 'Fuera de servicio', configuracion_inicial: 'Configuración inicial',
  desconocido: 'Pantalla desconocida',
};
const TIPOS = {
  open_menu: 'Abrir menú', back_to_kiosk: 'Volver al turnero', reload: 'Recargar', restart: 'Reiniciar app',
  enable: 'Habilitar', disable: 'Deshabilitar', error_report: 'Reporte de fallas', set_config: 'Configurar',
};
const ESTADOS = { pending: 'Enviada', delivered: 'Entregada', done: 'Hecha', failed: 'Falló', expired: 'Caducó' };
const VISTAS = ['resumen', 'turneros', 'pendientes', 'quitados', 'actividad'];
const TITULOS = { resumen: 'Resumen', turneros: 'Turneros', pendientes: 'Pendientes de aprobar', quitados: 'Quitados del panel', actividad: 'Actividad' };

const $ = (id) => document.getElementById(id);
const dispositivos = new Map(); // id -> fila de devices
let ordenes = [];               // últimas órdenes (más nuevas primero)
let reportes = [];              // metadatos de reportes (sin contenido)
let cargado = false;            // ya llegaron los datos al menos una vez
let canal = null, tReintento = null, tTick = null, tRespaldo = null;

// Filtros de la lista de turneros, persistidos entre visitas.
const FILTRO_DEF = { q: '', sede: '', estado: 'todos' };
const filtro = { ...FILTRO_DEF };
try { Object.assign(filtro, JSON.parse(localStorage.getItem('kb-filtros')) || {}); } catch { /* sin filtros guardados */ }
const guardarFiltro = () => { try { localStorage.setItem('kb-filtros', JSON.stringify(filtro)); } catch { /* almacenamiento no disponible */ } };
const filtroActivo = () => filtro.q !== '' || filtro.sede !== '' || filtro.estado !== 'todos';

// ───────────── Utilidades ─────────────
function h(tag, props = {}, ...hijos) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (k === 'class') e.className = v;
    else if (k.startsWith('on')) e.addEventListener(k.slice(2), v);
    else if (v === true) e.setAttribute(k, '');
    else if (v !== false && v != null) e.setAttribute(k, v);
  }
  for (const c of hijos.flat()) if (c != null && c !== false) e.append(c); // las cadenas son nodos de texto
  return e;
}

// Íconos SVG propios (trazos de 24x24), creados con createElementNS.
const ICONOS = {
  resumen: 'M3 3h7v7H3z|M14 3h7v7h-7z|M14 14h7v7h-7z|M3 14h7v7H3z',
  turneros: 'M2 4h20v13H2z|M8 21h8|M12 17v4',
  pendientes: 'M12 3a9 9 0 1 0 0 18a9 9 0 0 0 0-18z|M12 7v5l3 2',
  quitados: 'M3 6h18|M8 6V4h8v2|M6 6l1 14h10l1-14|M10 10v6|M14 10v6',
  actividad: 'M3 12h4l3-8 4 16 3-8h4',
  sol: 'M12 8a4 4 0 1 0 0 8 4 4 0 0 0 0-8z|M12 2v2|M12 20v2|M2 12h2|M20 12h2|M5 5l1.5 1.5|M17.5 17.5L19 19|M5 19l1.5-1.5|M17.5 6.5L19 5',
  luna: 'M21 13A9 9 0 1 1 11 3a7 7 0 0 0 10 10z',
  salir: 'M9 21H5V3h4|M16 17l5-5-5-5|M21 12H9',
  menu: 'M4 6h16|M4 12h16|M4 18h16',
  inicio: 'M3 12l9-9 9 9|M5 10v10h14V10',
  recargar: 'M21 12a9 9 0 1 1-3-6.7|M21 4v5h-5',
  reiniciar: 'M12 2v10|M6.3 6.3a8 8 0 1 0 11.4 0',
  habilitar: 'M12 3a9 9 0 1 0 0 18a9 9 0 0 0 0-18z|M8 12l3 3 5-6',
  deshabilitar: 'M12 3a9 9 0 1 0 0 18a9 9 0 0 0 0-18z|M5.6 5.6l12.8 12.8',
  reporte: 'M14 3H6v18h12V7z|M14 3v4h4|M9 13h6|M9 17h6',
  cerrar: 'M6 6l12 12|M18 6L6 18',
  atras: 'M19 12H5|M11 6l-6 6 6 6',
  ojo: 'M2 12s4-7 10-7 10 7 10 7-4 7-10 7S2 12 2 12z|M12 9a3 3 0 1 0 0 6 3 3 0 0 0 0-6z',
  ojoOff: 'M3 3l18 18|M10.6 6.1A9.7 9.7 0 0 1 12 5c6 0 10 7 10 7a17 17 0 0 1-3.2 3.9|M6.6 6.7A17 17 0 0 0 2 12s4 7 10 7a9.7 9.7 0 0 0 4-.9',
  buscar: 'M11 4a7 7 0 1 0 0 14 7 7 0 0 0 0-14z|M21 21l-4.3-4.3',
  tabla: 'M3 5h18v14H3z|M3 10h18|M9 10v9',
  check: 'M5 12l4 4 10-10',
  alerta: 'M12 3l10 18H2z|M12 10v5|M12 18v.5',
};
const NS = 'http://www.w3.org/2000/svg';
function ico(nombre) {
  const s = document.createElementNS(NS, 'svg');
  for (const [k, v] of Object.entries({ viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', 'stroke-width': '2',
    'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'aria-hidden': 'true', class: 'ico' })) s.setAttribute(k, v);
  for (const d of (ICONOS[nombre] || '').split('|')) {
    const p = document.createElementNS(NS, 'path');
    p.setAttribute('d', d);
    s.append(p);
  }
  return s;
}
function poblarIconos() { for (const e of document.querySelectorAll('[data-ico]')) if (!e.firstChild) e.append(ico(e.dataset.ico)); }

// Avisos (toasts) abajo a la derecha. tipo: info | ok | mal | aviso
function aviso(texto, tipo = 'info') {
  const cont = $('avisos');
  const t = h('div', { class: 'toast ' + tipo }, texto);
  cont.append(t);
  while (cont.children.length > 4) cont.firstChild.remove();
  setTimeout(() => t.remove(), 4500);
}

function hace(iso) {
  if (!iso) return 'nunca';
  const s = Math.max(0, Math.round((Date.now() - Date.parse(iso)) / 1000));
  if (s < 60) return `hace ${s} s`;
  if (s < 3600) return `hace ${Math.floor(s / 60)} min`;
  if (s < 86400) return `hace ${Math.floor(s / 3600)} h`;
  return `hace ${Math.floor(s / 86400)} d`;
}
const fecha = (iso) => (iso ? new Date(iso).toLocaleString('es') : '—');
const enLinea = (d) => !!d.last_seen && Date.now() - Date.parse(d.last_seen) < EN_LINEA_MS;
const recortar = (t, n) => (t && t.length > n ? t.slice(0, n) + '…' : t || '');
function duracion(s) {
  s = Number(s);
  if (!Number.isFinite(s) || s < 0) return '—';
  const d = Math.floor(s / 86400), hr = Math.floor((s % 86400) / 3600), m = Math.floor((s % 3600) / 60);
  return d ? `${d} d ${hr} h` : hr ? `${hr} h ${m} min` : `${m} min`;
}
// Tiempo relativo que tick() mantiene al día; la fecha exacta va en title.
const tiempo = (iso, clase = 'tiempo') => h('time', { class: clase, 'data-ts': iso || null, title: fecha(iso) }, hace(iso));

function confirmar(titulo, texto, okTexto = 'Confirmar') {
  $('confirmar-titulo').textContent = titulo;
  $('confirmar-texto').textContent = texto;
  $('confirmar-ok').textContent = okTexto;
  const dlg = $('dlg-confirmar');
  return new Promise((res) => {
    dlg.addEventListener('close', () => res(dlg.returnValue === 'si'), { once: true });
    dlg.returnValue = 'no';
    dlg.showModal();
  });
}

// Pide la contraseña del administrador y la verifica con Supabase. Devuelve true/false.
// La contraseña solo vive en el input y se vacía al cerrar. SIGNED_IN no dispara nada en onAuthStateChange.
async function confirmarConClave(titulo, texto, okTexto = 'Confirmar') {
  $('clave-titulo').textContent = titulo;
  $('clave-texto').textContent = texto;
  $('clave-ok').textContent = okTexto;
  const dlg = $('dlg-clave'), input = $('clave-confirmar'), err = $('clave-error'), ok = $('clave-ok');
  input.value = ''; err.hidden = true; ok.disabled = false;
  const email = (await sb.auth.getUser()).data.user?.email;
  return new Promise((res) => {
    const alEnviar = async (ev) => {
      if (ev.submitter?.value !== 'si') return; // Cancelar cierra el diálogo normalmente
      ev.preventDefault();
      if (!input.value || ok.disabled) return;
      ok.disabled = true;
      const { error } = await sb.auth.signInWithPassword({ email, password: input.value });
      ok.disabled = false;
      if (error) { err.textContent = 'Contraseña incorrecta'; err.hidden = false; input.select(); return; }
      dlg.returnValue = 'si';
      dlg.close('si');
    };
    dlg.querySelector('form').addEventListener('submit', alEnviar);
    dlg.addEventListener('close', () => {
      dlg.querySelector('form').removeEventListener('submit', alEnviar);
      input.value = '';
      res(dlg.returnValue === 'si');
    }, { once: true });
    dlg.returnValue = 'no';
    dlg.showModal();
    input.focus();
  });
}

// ───────────── Tema ─────────────
const temaActual = () => document.documentElement.dataset.tema || (matchMedia('(prefers-color-scheme: dark)').matches ? 'oscuro' : 'claro');
function pintarBotonesTema() {
  const oscuro = temaActual() === 'oscuro';
  for (const b of document.querySelectorAll('.js-tema')) {
    (b.querySelector('.js-tema-ico') || b).replaceChildren(ico(oscuro ? 'sol' : 'luna'));
    const t = b.querySelector('.js-tema-txt');
    if (t) t.textContent = oscuro ? 'Tema claro' : 'Tema oscuro';
    b.setAttribute('aria-label', oscuro ? 'Cambiar a tema claro' : 'Cambiar a tema oscuro');
  }
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', oscuro ? '#0a1224' : '#0B3D91');
}
try { const t = localStorage.getItem('kb-tema'); if (t === 'claro' || t === 'oscuro') document.documentElement.dataset.tema = t; } catch { /* sin tema guardado */ }
for (const b of document.querySelectorAll('.js-tema')) {
  b.addEventListener('click', () => {
    const nuevo = temaActual() === 'oscuro' ? 'claro' : 'oscuro';
    document.documentElement.dataset.tema = nuevo;
    try { localStorage.setItem('kb-tema', nuevo); } catch { /* almacenamiento no disponible */ }
    pintarBotonesTema();
  });
}

// ───────────── Sesión ─────────────
function vista(cual) {
  $('vista-login').hidden = cual !== 'login';
  $('vista-panel').hidden = cual !== 'panel';
}

function cargandoLogin(si) {
  const b = $('btn-entrar');
  b.disabled = si;
  b.textContent = si ? 'Entrando…' : 'Entrar';
}

async function verificarAdmin() {
  const { data, error } = await sb.rpc('is_admin');
  if (error || data !== true) {
    await sb.auth.signOut();
    vista('login');
    cargandoLogin(false);
    const e = $('login-error');
    e.textContent = 'Esta cuenta no tiene permiso';
    e.hidden = false;
    return;
  }
  const { data: s } = await sb.auth.getSession();
  $('admin-email').textContent = s.session?.user?.email || '';
  cargandoLogin(false);
  iniciarPanel();
}

$('form-login').addEventListener('submit', async (ev) => {
  ev.preventDefault();
  const e = $('login-error');
  e.hidden = true;
  cargandoLogin(true);
  // Se entra con usuario o con correo: un usuario sin «@» es la cuenta <usuario>@sabbagradiologos.com en Supabase.
  const u = $('email').value.trim().toLowerCase();
  const email = u.includes('@') ? u : `${u}@sabbagradiologos.com`;
  const { error } = await sb.auth.signInWithPassword({ email, password: $('clave').value });
  $('clave').value = '';
  if (error) { cargandoLogin(false); e.textContent = 'Usuario o contraseña incorrectos'; e.hidden = false; return; }
  await verificarAdmin();
});

$('btn-ver-clave').addEventListener('click', () => {
  const input = $('clave'), b = $('btn-ver-clave');
  const ver = input.type === 'password';
  input.type = ver ? 'text' : 'password';
  b.setAttribute('aria-pressed', String(ver));
  b.setAttribute('aria-label', ver ? 'Ocultar contraseña' : 'Mostrar contraseña');
  b.replaceChildren(ico(ver ? 'ojoOff' : 'ojo'));
});

for (const b of document.querySelectorAll('.js-salir')) {
  b.addEventListener('click', async () => {
    $('login-error').hidden = true;
    await sb.auth.signOut();
  });
}

// Sin await de supabase aquí dentro (evita bloqueos del cliente).
sb.auth.onAuthStateChange((evento) => {
  if (evento === 'SIGNED_OUT') { detenerPanel(); vista('login'); }
});

// ───────────── Datos ─────────────
async function cargarTodo() {
  const [d, o, r] = await Promise.all([
    sb.from('devices').select('*').order('kiosk_id'),
    sb.from('commands').select('id,device_id,type,status,created_at,result').order('id', { ascending: false }).limit(300),
    sb.from('reports').select('id,device_id,command_id,created_at').order('id', { ascending: false }).limit(200),
  ]);
  if (d.error || o.error || r.error) {
    estadoConexion('Error al cargar', 'mal');
    return;
  }
  dispositivos.clear();
  for (const x of d.data) dispositivos.set(x.id, x);
  ordenes = o.data;
  reportes = r.data;
  cargado = true;
  render();
}

function alCambiarDevice(p) {
  if (p.eventType === 'DELETE') dispositivos.delete(p.old.id);
  else {
    if (p.eventType === 'INSERT' && p.new.status === 'pending') aviso(`Nuevo dispositivo: ${p.new.kiosk_id}`, 'aviso');
    dispositivos.set(p.new.id, p.new);
  }
  render();
}
function alCambiarOrden(p) {
  if (p.eventType === 'DELETE') ordenes = ordenes.filter((o) => o.id !== p.old.id);
  else {
    const n = p.new;
    const fila = { id: n.id, device_id: n.device_id, type: n.type, status: n.status, created_at: n.created_at, result: n.result };
    const i = ordenes.findIndex((o) => o.id === n.id);
    if (i >= 0) ordenes[i] = fila; else ordenes = [fila, ...ordenes].slice(0, 300);
  }
  render();
}
function alCambiarReporte(p) {
  if (p.eventType === 'DELETE') reportes = reportes.filter((r) => r.id !== p.old.id);
  else if (!reportes.some((r) => r.id === p.new.id)) {
    reportes = [{ id: p.new.id, device_id: p.new.device_id, command_id: p.new.command_id, created_at: p.new.created_at }, ...reportes].slice(0, 200);
  }
  render();
}

function estadoConexion(texto, clase) {
  const c = $('estado-conexion');
  c.textContent = texto;
  c.className = 'en-vivo ' + (clase || '');
}

function suscribir() {
  clearTimeout(tReintento);
  if (canal) sb.removeChannel(canal);
  canal = sb.channel('turneros')
    .on('postgres_changes', { event: '*', schema: 'public', table: 'devices' }, alCambiarDevice)
    .on('postgres_changes', { event: '*', schema: 'public', table: 'commands' }, alCambiarOrden)
    .on('postgres_changes', { event: '*', schema: 'public', table: 'reports' }, alCambiarReporte)
    .subscribe((st) => {
      if (st === 'SUBSCRIBED') { estadoConexion('En vivo', 'ok'); cargarTodo(); }
      else if (['CHANNEL_ERROR', 'TIMED_OUT', 'CLOSED'].includes(st)) {
        estadoConexion('Reconectando…', 'mal');
        clearTimeout(tReintento);
        tReintento = setTimeout(suscribir, 5000);
      }
    });
}

const CONTENEDORES = ['resumen-cont', 'turneros-cont', 'pendientes-cont', 'quitados-cont', 'actividad-cont',
  'tp-estado', 'tp-acciones', 'tp-reportes', 'tp-historial', 'ficha-chips'];

function iniciarPanel() {
  vista('panel');
  cargado = false;
  if (!location.hash) history.replaceState(null, '', '#/resumen');
  render();
  cargarTodo();
  suscribir();
  clearInterval(tTick); clearInterval(tRespaldo);
  tTick = setInterval(render, 5000); // «en línea» depende del tiempo: re-evalúa filtros y «visto hace»
  tRespaldo = setInterval(cargarTodo, 30000); // respaldo por si se pierde algún evento
}

function detenerPanel() {
  clearInterval(tTick); clearInterval(tRespaldo); clearTimeout(tReintento);
  if (canal) { sb.removeChannel(canal); canal = null; }
  dispositivos.clear(); ordenes = []; reportes = []; cargado = false; fichaId = null;
  for (const id of CONTENEDORES) { const c = $(id); c.replaceChildren(); c._f = null; }
  $('ficha').hidden = true; $('ficha-fondo').hidden = true;
  document.body.classList.remove('ficha-abierta');
  $('admin-email').textContent = '';
}

// ───────────── Acciones ─────────────
async function enviar(d, tipo, payload) {
  const { data, error } = await sb.from('commands').insert({ device_id: d.id, type: tipo, ...(payload ? { payload } : {}) })
    .select('id,device_id,type,status,created_at,result').single();
  if (error) { aviso('No se pudo enviar la orden: ' + error.message, 'mal'); return; }
  if (!ordenes.some((o) => o.id === data.id)) ordenes = [data, ...ordenes];
  render();
  return true;
}

async function cambiarEstado(d, status) {
  const { data, error } = await sb.from('devices').update({ status }).eq('id', d.id).select().single();
  if (error) { aviso('No se pudo cambiar el estado: ' + error.message, 'mal'); return; }
  dispositivos.set(data.id, data);
  render();
}

async function eliminar(d) {
  const { error } = await sb.from('devices').delete().eq('id', d.id);
  if (error) { aviso('No se pudo eliminar: ' + error.message, 'mal'); return; }
  dispositivos.delete(d.id);
  render();
}

const nombreReporte = (d, iso) => `reporte-${d.kiosk_id}-${iso.slice(0, 19).replace(/[:T]/g, '-')}.txt`;
function descargarTexto(texto, nombre) {
  const url = URL.createObjectURL(new Blob([texto], { type: 'text/plain;charset=utf-8' }));
  const a = h('a', { href: url, download: nombre });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
async function traerReporte(rep) {
  const { data, error } = await sb.from('reports').select('content,created_at').eq('id', rep.id).single();
  if (error) { aviso('No se pudo abrir el reporte: ' + error.message, 'mal'); return null; }
  return data;
}
async function verReporte(rep, d) {
  const data = await traerReporte(rep);
  if (!data) return;
  $('reporte-titulo').textContent = `Reporte de ${d.kiosk_id} · ${fecha(data.created_at)}`;
  $('reporte-texto').textContent = data.content;
  $('dlg-reporte').dataset.nombre = nombreReporte(d, data.created_at);
  $('dlg-reporte').showModal();
}
async function copiarTexto(texto) {
  try { await navigator.clipboard.writeText(texto); aviso('Reporte copiado', 'ok'); }
  catch { aviso('No se pudo copiar; selecciona el texto a mano', 'mal'); }
}

$('reporte-cerrar').addEventListener('click', () => $('dlg-reporte').close());
$('reporte-copiar').addEventListener('click', () => copiarTexto($('reporte-texto').textContent));
$('reporte-descargar').addEventListener('click', () => descargarTexto($('reporte-texto').textContent, $('dlg-reporte').dataset.nombre || 'reporte.txt'));

// ───────────── Configurar (orden set_config) ─────────────
const CFG_TEXTOS = ['targetUrl', 'sede', 'deviceId', 'customParams', 'settingsKey', 'exitKey'];
const CFG_OPCIONES = {
  zoom: [100, 110, 125, 150, 175, 200].map((z) => [z, `${z} %`]),
  orientation: [['keep', 'Mantener la del sistema (no girar)'], ['normal', 'Sin girar (posición original de la pantalla)'],
    ['left', 'Girada 90° a la izquierda'], ['right', 'Girada 90° a la derecha'], ['inverted', 'Girada 180° (invertida)']],
  theme: [['system', 'Sistema'], ['light', 'Claro'], ['dark', 'Oscuro']],
};
for (const [k, ops] of Object.entries(CFG_OPCIONES)) $('cfg-' + k).append(...ops.map(([v, t]) => h('option', { value: String(v) }, t)));
let cfgSucio = false; // el admin editó el formulario: no se repuebla solo
let cfgFirma = null;  // config con la que se pobló por última vez

const cfgDisponible = (d) => d.platform === 'ubuntu' && Object.keys(d.config || {}).length > 0;

function poblarConfig(d) {
  const c = d.config || {};
  cfgFirma = JSON.stringify(d.config || {});
  cfgSucio = false;
  for (const k of CFG_TEXTOS) $('cfg-' + k).value = c[k] ?? '';
  for (const k of Object.keys(CFG_OPCIONES)) $('cfg-' + k).value = String(c[k] ?? '');
  $('cfg-showProgress').checked = c.showProgress === true;
  $('cfg-qaMode').checked = c.qaMode === true;
  $('cfg-pin').value = ''; $('cfg-pinConfirm').value = '';
  $('cfg-pin-ayuda').textContent = c.pinIsDefault ? 'Hoy usa el PIN por defecto: cámbialo. Vacío = no cambiar.' : 'Vacío = conservar el actual.';
  $('cfg-error').hidden = true;
}

function estadoConfig(d) {
  const ok = cfgDisponible(d);
  $('cfg-campos').disabled = !ok;
  $('cfg-ok').dataset.linea = d.id; // tick() lo deshabilita si el turnero está desconectado
  const n = $('cfg-no-disp');
  n.hidden = ok;
  n.textContent = d.platform !== 'ubuntu'
    ? 'La configuración remota solo está disponible en turneros Ubuntu (no en Android).'
    : 'Este turnero todavía no informa su configuración. Requiere KioskBrowser 1.0.5 o posterior.';
  if (ok && !cfgSucio && cfgFirma !== JSON.stringify(d.config || {})) poblarConfig(d);
}

$('form-config').addEventListener('input', () => { cfgSucio = true; });
$('cfg-reset').addEventListener('click', () => { const d = dispositivos.get(fichaId); if (d) poblarConfig(d); });
$('form-config').addEventListener('submit', async (ev) => {
  ev.preventDefault();
  const form = $('form-config'), err = $('cfg-error'), d = dispositivos.get(fichaId);
  if (!d) return;
  const c = d.config || {};
  const falla = (t) => { err.textContent = t; err.hidden = false; };
  if (!form.checkValidity()) { form.reportValidity(); return; }
  const pin = $('cfg-pin').value.trim();
  if (pin !== $('cfg-pinConfirm').value.trim()) return falla('Los dos PIN no coinciden');
  if ($('cfg-settingsKey').value.trim() === $('cfg-exitKey').value.trim()) return falla('Las teclas de salir y de ajustes deben ser distintas');
  // Solo viajan los campos que cambian respecto a lo que informa el turnero.
  const payload = {};
  for (const k of CFG_TEXTOS) { const v = $('cfg-' + k).value.trim(); if (v !== String(c[k] ?? '').trim()) payload[k] = v; }
  const zoom = Number($('cfg-zoom').value);
  if (zoom !== Number(c.zoom)) payload.zoom = zoom;
  for (const k of ['orientation', 'theme']) if ($('cfg-' + k).value !== c[k]) payload[k] = $('cfg-' + k).value;
  for (const k of ['showProgress', 'qaMode']) if ($('cfg-' + k).checked !== (c[k] === true)) payload[k] = $('cfg-' + k).checked;
  if (pin) payload.pin = pin;
  if (!Object.keys(payload).length) return falla('No hay cambios');
  err.hidden = true;
  if ((pin || 'qaMode' in payload) && !(await confirmarConClave('Confirmar cambios', 'Cambiar el PIN o el modo mantenimiento requiere tu contraseña de administrador.', 'Aplicar'))) return;
  $('cfg-pin').value = ''; $('cfg-pinConfirm').value = '';
  if (await enviar(dispositivos.get(d.id) ?? d, 'set_config', payload)) {
    cfgSucio = false; cfgFirma = null; // al llegar la config nueva se repuebla sola
    aviso('Configuración enviada' + ('orientation' in payload ? '. La app se reiniciará para girar la pantalla' : ''), 'ok');
  }
});

// ───────────── Modelo ─────────────
const ultimaOrden = (id) => ordenes.find((o) => o.device_id === id);
const reportesDe = (id) => reportes.filter((r) => r.device_id === id);
const ordenesDe = (id) => ordenes.filter((o) => o.device_id === id);
const fichaHref = (d) => '#/turneros/' + encodeURIComponent(d.kiosk_id);

function estadoEfectivo(o) {
  return o.status === 'pending' && Date.now() - Date.parse(o.created_at) > CADUCA_MS ? 'expired' : o.status;
}
const claseOrden = (st) => (st === 'done' ? 'ok' : st === 'failed' || st === 'expired' ? 'mal' : 'aviso');
const chipOrden = (st) => h('span', { class: 'chip ' + claseOrden(st) }, ESTADOS[st] || st);

const PANTALLAS_PROBLEMA = ['error', 'recuperacion', 'configuracion_inicial', 'desconocido'];
const ESTADOS_FILTRO = [
  { id: 'todos', texto: 'Todos', f: () => true },
  { id: 'en_linea', texto: 'En línea', f: (d) => enLinea(d) },
  { id: 'desconectados', texto: 'Desconectados', f: (d) => !enLinea(d) },
  { id: 'turnero', texto: 'En el turnero', f: (d) => enLinea(d) && d.screen === 'turnero' },
  { id: 'menu', texto: 'En el menú', f: (d) => enLinea(d) && d.screen === 'menu' },
  { id: 'problemas', texto: 'Con problemas', f: (d) => enLinea(d) && PANTALLAS_PROBLEMA.includes(d.screen) },
  { id: 'deshabilitados', texto: 'Deshabilitados', f: (d) => !d.enabled },
];
const estF = (id) => ESTADOS_FILTRO.find((e) => e.id === id).f;
const sedeVale = (d) => (filtro.sede === '' ? true : filtro.sede === '__sin__' ? !d.sede : d.sede === filtro.sede);
const busquedaVale = (d) => {
  const q = filtro.q.trim().toLowerCase();
  return !q || [d.kiosk_id, d.sede, d.info?.ip_local].some((v) => v && String(v).toLowerCase().includes(q));
};

// ───────────── Navegación (hash) ─────────────
function ruta() {
  const p = location.hash.replace(/^#\/?/, '').split('/');
  const vista = VISTAS.includes(p[0]) ? p[0] : 'resumen';
  let id = null;
  if (vista === 'turneros' && p[1]) { try { id = decodeURIComponent(p.slice(1).join('/')); } catch { id = null; } }
  return { vista, id };
}
function navegar(hash) {
  if (location.hash === hash) render(); else location.hash = hash;
}
function irAFiltro(parcial) {
  Object.assign(filtro, FILTRO_DEF, parcial);
  guardarFiltro();
  navegar('#/turneros');
}
window.addEventListener('hashchange', render);

// ───────────── Piezas de presentación ─────────────
// Reconstruye el contenedor solo si cambió la firma (así no se pierde el foco con cada latido).
function pintar(cont, firma, fn) {
  if (cont._f === firma) return;
  cont._f = firma;
  cont.replaceChildren(...[].concat(fn()).filter(Boolean));
}
const esqueleto = (n = 3) => Array.from({ length: n }, () => h('div', { class: 'skeleton' }));
const vacio = (icono, titulo, texto) => h('div', { class: 'vacio' }, ico(icono), h('h3', {}, titulo), h('p', {}, texto));
const chipConexion = (d) => h('span', { class: 'chip', 'data-conexion': d.id });
const puntoLinea = (d) => h('span', { class: 'punto', 'data-punto': d.id, 'aria-hidden': 'true' });

// ───────────── Vista: Resumen ─────────────
function vResumen(aprobados, pend) {
  const cont = $('resumen-cont');
  const eventos = [];
  for (const o of ordenes.slice(0, 60)) {
    const d = dispositivos.get(o.device_id);
    if (!d || d.status !== 'approved') continue;
    const st = estadoEfectivo(o);
    eventos.push({ ts: o.created_at, d, clase: claseOrden(st), txt: `${TIPOS[o.type] || o.type} · ${ESTADOS[st]}`, det: st === 'failed' ? recortar(o.result, 80) : '' });
  }
  for (const d of aprobados) {
    const e = d.info?.last_error;
    if (e?.at) eventos.push({ ts: e.at, d, clase: 'mal', txt: `Error (${e.category || 'sin categoría'})`, det: recortar(e.message, 80) });
  }
  eventos.sort((a, b) => Date.parse(b.ts) - Date.parse(a.ts));
  const ult = eventos.slice(0, 10);
  const atencion = aprobados.filter((d) => !enLinea(d) || estF('problemas')(d))
    .sort((a, b) => Number(enLinea(b)) - Number(enLinea(a))).slice(0, 5); // con problemas primero
  const sedes = new Map();
  for (const d of aprobados) {
    const k = d.sede || '';
    const s = sedes.get(k) || { total: 0, on: 0 };
    s.total++; if (enLinea(d)) s.on++;
    sedes.set(k, s);
  }
  const firma = JSON.stringify([cargado, aprobados.map((d) => [d.id, d.kiosk_id, enLinea(d), d.screen, d.enabled, d.sede]), pend.length,
    ult.map((e) => [e.ts, e.d.id, e.txt, e.det]), atencion.map((d) => d.id)]);
  pintar(cont, firma, () => {
    if (!cargado) return [h('div', { class: 'rejilla-kpi' }, esqueleto(4))];
    const kpi = (clase, icono, tit, num, alClic) => h('button', { class: 'kpi ' + clase, type: 'button', onclick: alClic },
      h('span', { class: 'kpi-tit' }, ico(icono), tit), h('span', { class: 'kpi-num' }, String(num)));
    const kpis = h('div', { class: 'rejilla-kpi' },
      kpi('acento', 'turneros', 'Total aprobados', aprobados.length, () => irAFiltro({})),
      kpi('ok', 'check', 'En línea', aprobados.filter(estF('en_linea')).length, () => irAFiltro({ estado: 'en_linea' })),
      kpi('mal', 'alerta', 'Con problemas', aprobados.filter(estF('problemas')).length, () => irAFiltro({ estado: 'problemas' })),
      kpi('aviso', 'deshabilitar', 'Deshabilitados', aprobados.filter(estF('deshabilitados')).length, () => irAFiltro({ estado: 'deshabilitados' })),
      pend.length ? kpi('aviso', 'pendientes', 'Pendientes de aprobar', pend.length, () => navegar('#/pendientes')) : null);

    const panelAtencion = h('section', { class: 'panel' }, h('h2', {}, 'Necesitan atención'),
      atencion.length
        ? h('ul', { class: 'lista' }, atencion.map((d) => h('li', {}, h('a', { class: 'fila-link', href: fichaHref(d) },
          h('span', { class: 'punto ' + (enLinea(d) ? 'mal' : 'gris') }),
          h('span', { class: 'cuerpo' }, h('strong', {}, d.kiosk_id), h('small', {}, `${d.sede || 'Sin sede'} · ${enLinea(d) ? PANTALLAS[d.screen] || d.screen : 'Desconectado'}`)),
          tiempo(d.last_seen)))))
        : h('p', { class: 'todo-bien' }, ico('check'), 'Todo en orden'));

    const filasSede = [...sedes.entries()].sort((a, b) => (a[0] || '￿').localeCompare(b[0] || '￿', undefined, { numeric: true }))
      .map(([k, s]) => {
        const pct = Math.round((s.on / s.total) * 100);
        const clase = s.on === s.total ? '' : pct <= 50 ? 'mal' : 'aviso';
        const fill = h('span', { class: 'barra-fill ' + clase });
        fill.style.width = pct + '%';
        return h('li', {}, h('button', { class: 'sede-fila', type: 'button', onclick: () => irAFiltro({ sede: k || '__sin__' }) },
          h('span', { class: 'sede-nombre' }, k || 'Sin sede'),
          h('span', { class: 'barra', role: 'img', 'aria-label': `${s.on} de ${s.total} en línea` }, fill),
          h('span', { class: 'sede-num' }, `${s.on}/${s.total}`)));
      });
    const panelSedes = h('section', { class: 'panel' }, h('h2', {}, 'Por sede'),
      filasSede.length ? h('ul', { class: 'lista' }, filasSede) : h('p', { class: 'meta' }, 'Todavía no hay turneros aprobados.'));

    const panelEventos = h('section', { class: 'panel' }, h('h2', {}, 'Últimos eventos'),
      ult.length
        ? h('ul', { class: 'lista' }, ult.map((e) => h('li', {}, h('a', { class: 'fila-link', href: fichaHref(e.d) },
          h('span', { class: 'punto ' + e.clase }),
          h('span', { class: 'cuerpo' }, h('strong', {}, e.d.kiosk_id), h('small', {}, e.det ? `${e.txt} — ${e.det}` : e.txt)),
          tiempo(e.ts)))))
        : h('p', { class: 'meta' }, 'Sin eventos recientes.'));

    return [kpis, h('div', { class: 'dos-col' }, panelAtencion, panelSedes), h('div', { class: 'dos-col' }, panelEventos)];
  });
}

// ───────────── Vista: Turneros ─────────────
const COLS = [
  { k: 'estado', t: 'Estado', v: (d) => (enLinea(d) ? 1 : 0) },
  { k: 'id', t: 'ID', v: (d) => d.kiosk_id },
  { k: 'sede', t: 'Sede', v: (d) => d.sede || '' },
  { k: 'pantalla', t: 'Pantalla', v: (d) => PANTALLAS[d.screen] || d.screen },
  { k: 'version', t: 'Versión', v: (d) => d.app_version || '' },
  { k: 'ip', t: 'IP', v: (d) => d.info?.ip_local || '' },
  { k: 'visto', t: 'Visto', v: (d) => Date.parse(d.last_seen) || 0 },
  { k: 'errores', t: 'Errores 24 h', v: (d) => Number(d.info?.errors_24h) || 0 },
];
let orden = { k: 'id', dir: 1 };
let modoVista = null;
try { modoVista = localStorage.getItem('kb-vista'); } catch { /* sin preferencia guardada */ }
if (modoVista !== 'tabla' && modoVista !== 'tarjetas') modoVista = matchMedia('(max-width: 760px)').matches ? 'tarjetas' : 'tabla';
const cmp = (a, b) => (typeof a === 'number' && typeof b === 'number' ? a - b : String(a).localeCompare(String(b), undefined, { numeric: true }));

// Los botones de estado se crean una vez; render solo actualiza texto y aria-pressed (no pierden el foco).
const botonesEstado = new Map();
for (const e of ESTADOS_FILTRO) {
  const b = h('button', {
    type: 'button', class: 'chip filtro-btn',
    onclick: () => { filtro.estado = e.id; guardarFiltro(); render(); },
  });
  botonesEstado.set(e.id, b);
  $('filtro-estado').append(b);
}
for (const [id, modo] of [['btn-vista-tabla', 'tabla'], ['btn-vista-tarjetas', 'tarjetas']]) {
  $(id).addEventListener('click', () => {
    modoVista = modo;
    try { localStorage.setItem('kb-vista', modo); } catch { /* almacenamiento no disponible */ }
    render();
  });
}

let firmaSedes = null;
function actualizarSedes(aprobados) {
  const cuenta = new Map();
  let sinSede = 0;
  for (const d of aprobados) { if (d.sede) cuenta.set(d.sede, (cuenta.get(d.sede) || 0) + 1); else sinSede++; }
  const sedes = [...cuenta.keys()].sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
  const firma = JSON.stringify([aprobados.length, sinSede, sedes.map((s) => [s, cuenta.get(s)])]);
  const sel = $('filtro-sede');
  if (firma !== firmaSedes) {
    firmaSedes = firma;
    sel.replaceChildren(
      h('option', { value: '' }, `Todas las sedes (${aprobados.length})`),
      ...sedes.map((s) => h('option', { value: s }, `${s} (${cuenta.get(s)})`)),
      sinSede ? h('option', { value: '__sin__' }, `Sin sede (${sinSede})`) : null,
    );
  }
  // Si la sede elegida ya no existe se descarta, pero no antes de que carguen los datos.
  const existe = filtro.sede === '' || (filtro.sede === '__sin__' ? sinSede > 0 : cuenta.has(filtro.sede));
  if (aprobados.length && !existe) { filtro.sede = ''; guardarFiltro(); }
  sel.value = filtro.sede;
}

function tablaTurneros(lista) {
  const ths = COLS.map((c) => h('th', { scope: 'col', 'aria-sort': orden.k === c.k ? (orden.dir > 0 ? 'ascending' : 'descending') : 'none' },
    h('button', {
      class: 'th-btn', type: 'button',
      onclick: () => { orden = { k: c.k, dir: orden.k === c.k ? -orden.dir : 1 }; render(); },
    }, c.t, orden.k === c.k ? (orden.dir > 0 ? '▲' : '▼') : '')));
  const filas = lista.map((d) => {
    const e = Number(d.info?.errors_24h) || 0;
    return h('tr', { onclick: (ev) => { if (!ev.target.closest('a')) navegar(fichaHref(d)); } },
      h('td', {}, h('span', { class: 'chip' , 'data-conexion': d.id }), ' ', puntoLinea(d)),
      h('td', { class: 'col-id' }, h('a', { href: fichaHref(d) }, d.kiosk_id)),
      h('td', {}, d.sede || 'Sin sede'),
      h('td', {}, PANTALLAS[d.screen] || d.screen),
      h('td', {}, d.app_version ? `v${d.app_version}` : '—'),
      h('td', {}, d.info?.ip_local || '—'),
      h('td', {}, h('span', { 'data-visto': d.id })),
      h('td', { class: 'col-num' + (e ? ' num-mal' : '') }, String(e)));
  });
  return h('div', { class: 'tabla-caja' }, h('table', {}, h('thead', {}, h('tr', {}, ths)), h('tbody', {}, filas)));
}

function tarjetasTurneros(lista) {
  return h('div', { class: 'rejilla' }, lista.map((d) => {
    const e = Number(d.info?.errors_24h) || 0;
    return h('a', { class: 'tt', href: fichaHref(d) },
      h('div', { class: 'cab' }, puntoLinea(d), h('span', { class: 'id' }, d.kiosk_id), chipConexion(d)),
      h('div', { class: 'meta' }, d.sede || 'Sin sede'),
      h('div', { class: 'chips' }, h('span', { class: 'chip' }, PANTALLAS[d.screen] || d.screen),
        d.enabled ? null : h('span', { class: 'chip aviso' }, 'Deshabilitado')),
      h('div', { class: 'meta' }, [d.app_version && `v${d.app_version}`, d.info?.ip_local].filter(Boolean).join(' · ') || '—'),
      h('div', { class: 'meta' }, 'Visto ', h('span', { 'data-visto': d.id }), e ? ` · ${e} errores en 24 h` : ''));
  }));
}

function vTurneros(aprobados) {
  actualizarSedes(aprobados);
  const base = aprobados.filter((d) => busquedaVale(d) && sedeVale(d));
  if (!botonesEstado.has(filtro.estado)) filtro.estado = 'todos';
  for (const e of ESTADOS_FILTRO) {
    const b = botonesEstado.get(e.id);
    const txt = `${e.texto} (${base.filter(e.f).length})`;
    if (b.textContent !== txt) b.textContent = txt;
    b.setAttribute('aria-pressed', String(e.id === filtro.estado));
  }
  const col = COLS.find((c) => c.k === orden.k);
  const lista = base.filter(estF(filtro.estado)).sort((a, b) => orden.dir * cmp(col.v(a), col.v(b)) || a.kiosk_id.localeCompare(b.kiosk_id));
  $('limpiar-filtros').hidden = !filtroActivo();
  $('turneros-cuenta').textContent = filtroActivo() && aprobados.length > lista.length ? `${lista.length} de ${aprobados.length}` : `${lista.length} turneros`;
  $('btn-vista-tabla').setAttribute('aria-pressed', String(modoVista === 'tabla'));
  $('btn-vista-tarjetas').setAttribute('aria-pressed', String(modoVista === 'tarjetas'));

  const firma = JSON.stringify([cargado, modoVista, orden, filtroActivo(), aprobados.length,
    lista.map((d) => [d.id, d.kiosk_id, enLinea(d), d.screen, d.enabled, d.sede, d.app_version, d.info?.ip_local, d.info?.errors_24h])]);
  pintar($('turneros-cont'), firma, () => {
    if (!cargado) return esqueleto(5);
    if (!lista.length) {
      return vacio('turneros', filtroActivo() && aprobados.length ? 'Sin coincidencias' : 'Todavía no hay turneros',
        filtroActivo() && aprobados.length ? 'No hay turneros que coincidan con los filtros.' : 'Cuando apruebes un dispositivo nuevo aparecerá aquí.');
    }
    return modoVista === 'tabla' ? tablaTurneros(lista) : tarjetasTurneros(lista);
  });
}

$('buscar').addEventListener('input', (e) => {
  filtro.q = e.target.value; guardarFiltro();
  if (ruta().vista !== 'turneros') location.hash = '#/turneros'; else render();
});
$('filtro-sede').addEventListener('change', (e) => { filtro.sede = e.target.value; guardarFiltro(); render(); });
$('limpiar-filtros').addEventListener('click', () => { Object.assign(filtro, FILTRO_DEF); guardarFiltro(); render(); });

// ───────────── Vistas: Pendientes y Quitados ─────────────
function vPendientes(pend) {
  const firma = JSON.stringify([cargado, pend.map((d) => [d.id, d.kiosk_id, d.sede, d.platform, d.app_version, d.created_at])]);
  pintar($('pendientes-cont'), firma, () => {
    if (!cargado) return esqueleto(2);
    if (!pend.length) return vacio('check', 'No hay dispositivos por aprobar', 'Cuando un turnero nuevo se conecte, aparecerá aquí para que lo apruebes.');
    return h('div', { class: 'rejilla' }, pend.map((d) => h('article', { class: 'disp pend' },
      h('div', { class: 'cab' }, h('span', { class: 'id' }, d.kiosk_id), h('span', { class: 'chip aviso' }, 'Pendiente')),
      h('p', { class: 'meta' }, d.sede || 'Sin sede'),
      h('p', { class: 'meta' }, [d.platform, d.app_version && `v${d.app_version}`].filter(Boolean).join(' · ')),
      h('p', { class: 'meta' }, `Primera conexión: ${fecha(d.created_at)}`),
      h('p', { class: 'meta' }, 'Última conexión: ', h('span', { 'data-visto': d.id })),
      h('div', { class: 'botones' },
        h('button', { class: 'btn primario grande', type: 'button', onclick: () => cambiarEstado(dispositivos.get(d.id), 'approved') }, ico('check'), 'Aprobar'),
        h('button', { class: 'btn peligro grande', type: 'button', onclick: async () => {
          if (await confirmar('Rechazar dispositivo', `¿Rechazar a ${d.kiosk_id}? No recibirá órdenes.`, 'Rechazar')) cambiarEstado(dispositivos.get(d.id), 'revoked');
        } }, 'Rechazar')))));
  });
}

function vQuitados(revo) {
  const firma = JSON.stringify([cargado, revo.map((d) => [d.id, d.kiosk_id, d.sede, d.platform])]);
  pintar($('quitados-cont'), firma, () => {
    if (!cargado) return esqueleto(2);
    if (!revo.length) return vacio('quitados', 'No hay turneros quitados', 'Los turneros que quites del panel o rechaces aparecerán aquí.');
    return h('div', { class: 'rejilla' }, revo.map((d) => h('article', { class: 'disp' },
      h('div', { class: 'cab' }, h('span', { class: 'id' }, d.kiosk_id), h('span', { class: 'chip mal' }, 'Quitado')),
      h('p', { class: 'meta' }, [d.sede || 'Sin sede', d.platform].join(' · ')),
      h('div', { class: 'botones' },
        h('button', { class: 'btn', type: 'button', onclick: async () => {
          if (await confirmarConClave('Volver a agregar', `¿Volver a agregar ${d.kiosk_id} al panel?`, 'Volver a agregar')) cambiarEstado(dispositivos.get(d.id), 'approved');
        } }, 'Volver a agregar'),
        h('button', { class: 'btn peligro', type: 'button', onclick: async () => {
          if (await confirmarConClave('Eliminar dispositivo', `¿Eliminar ${d.kiosk_id} para siempre? Se libera el ID de kiosko y se borran sus órdenes y reportes.`, 'Eliminar')) eliminar(d);
        } }, 'Eliminar')))));
  });
}

// ───────────── Vista: Actividad ─────────────
$('act-tipo').append(...Object.entries(TIPOS).map(([v, t]) => h('option', { value: v }, t)));
$('act-dev').addEventListener('change', render);
$('act-tipo').addEventListener('change', render);
let firmaActDev = null;

function vActividad(todos) {
  const conOrdenes = todos.filter((d) => ordenes.some((o) => o.device_id === d.id));
  const fd = JSON.stringify(conOrdenes.map((d) => [d.id, d.kiosk_id]));
  const selD = $('act-dev');
  if (fd !== firmaActDev) {
    firmaActDev = fd;
    const previo = selD.value;
    selD.replaceChildren(h('option', { value: '' }, 'Todos los turneros'), ...conOrdenes.map((d) => h('option', { value: d.id }, d.kiosk_id)));
    selD.value = previo;
  }
  const fDev = selD.value, fTipo = $('act-tipo').value;
  const lista = ordenes.filter((o) => (!fDev || o.device_id === fDev) && (!fTipo || o.type === fTipo));
  const firma = JSON.stringify([cargado, fDev, fTipo, lista.map((o) => [o.id, estadoEfectivo(o), o.result]), conOrdenes.length]);
  pintar($('actividad-cont'), firma, () => {
    if (!cargado) return esqueleto(5);
    if (!lista.length) return vacio('actividad', 'Sin actividad', 'No hay órdenes que coincidan con los filtros.');
    return h('ol', { class: 'linea' }, lista.map((o) => {
      const d = dispositivos.get(o.device_id);
      const st = estadoEfectivo(o);
      return h('li', { class: claseOrden(st) },
        h('div', { class: 'l-cab' },
          d && d.status === 'approved' ? h('a', { href: fichaHref(d) }, d.kiosk_id) : h('strong', {}, d ? d.kiosk_id : '(eliminado)'),
          h('span', {}, TIPOS[o.type] || o.type), chipOrden(st), tiempo(o.created_at)),
        o.result ? h('div', { class: 'res' }, recortar(o.result, 200)) : null);
    }));
  });
}

// ───────────── Ficha del turnero ─────────────
let fichaId = null, fichaTab = 'estado';

function seleccionarTab(t, foco) {
  fichaTab = t;
  for (const b of document.querySelectorAll('#ficha-tabs .tab')) {
    const sel = b.dataset.tab === t;
    b.setAttribute('aria-selected', String(sel));
    b.tabIndex = sel ? 0 : -1;
    $('tp-' + b.dataset.tab).hidden = !sel;
    if (sel && foco) b.focus();
  }
  if (t === 'config') { const d = dispositivos.get(fichaId); if (d) estadoConfig(d); }
}
$('ficha-tabs').addEventListener('click', (e) => { const b = e.target.closest('.tab'); if (b) seleccionarTab(b.dataset.tab, false); });
$('ficha-tabs').addEventListener('keydown', (e) => {
  const tabs = [...document.querySelectorAll('#ficha-tabs .tab')];
  const i = tabs.findIndex((b) => b.dataset.tab === fichaTab);
  const nuevo = e.key === 'ArrowRight' ? i + 1 : e.key === 'ArrowLeft' ? i - 1 : e.key === 'Home' ? 0 : e.key === 'End' ? tabs.length - 1 : null;
  if (nuevo == null) return;
  e.preventDefault();
  seleccionarTab(tabs[(nuevo + tabs.length) % tabs.length].dataset.tab, true);
});

const cerrarFicha = () => navegar('#/turneros');
$('ficha-cerrar').addEventListener('click', cerrarFicha);
$('ficha-fondo').addEventListener('click', cerrarFicha);
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && !$('ficha').hidden && !document.querySelector('dialog[open]')) cerrarFicha();
});

const dato = (titulo, valor, clase = '') => h('div', { class: 'dato ' + clase }, h('small', {}, titulo), h('strong', {}, valor));

function panelEstado(d) {
  const i = d.info || {};
  const le = i.last_error;
  const extra = [['Modelo', i.model], ['Sistema operativo', i.os], ['Versión informada', i.version], ['Navegador', i.browserState]]
    .filter(([, v]) => v).map(([t, v]) => dato(t, String(v)));
  return [h('div', { class: 'datos' },
    dato('Pantalla', PANTALLAS[d.screen] || d.screen),
    dato('Conexión', i.connectivity ? String(i.connectivity) : '—'),
    dato('Host de la URL', i.url_host || '—'),
    dato('IP local', i.ip_local || '—'),
    dato('Encendido hace', i.uptime_s != null ? duracion(i.uptime_s) : '—'),
    dato('Errores en 24 h', String(Number(i.errors_24h) || 0), Number(i.errors_24h) ? 'mal' : ''),
    h('div', { class: 'dato' }, h('small', {}, 'Visto'), h('strong', {}, h('span', { 'data-visto': d.id }))),
    ...extra,
    le ? dato('Último error', `${le.category ? `(${le.category}) ` : ''}${recortar(le.message, 300)}${le.at ? ` · ${fecha(le.at)}` : ''}`, 'mal ancho') : null)];
}

function panelAcciones(d) {
  const accion = (icono, texto, desc, tipo, { conf, peligro, requiereLinea = true } = {}) => h('button', {
    class: 'accion' + (peligro ? ' peligro' : ''), type: 'button', 'data-linea': requiereLinea ? d.id : null,
    onclick: async (ev) => {
      const boton = ev.currentTarget; // tras un await, currentTarget vale null
      if (conf && !(await confirmar(conf[0], conf[1], texto))) return;
      boton.disabled = true;
      await enviar(dispositivos.get(d.id) ?? d, tipo);
      tick();
    },
  }, ico(icono), h('span', { class: 'accion-txt' }, h('strong', {}, texto), h('small', {}, desc)));

  const o = ultimaOrden(d.id);
  let ultima = null;
  if (o) {
    const st = estadoEfectivo(o);
    if (Date.now() - Date.parse(o.created_at) < 600000 || st === 'delivered') {
      const rep = o.type === 'error_report' && st === 'done' ? reportes.find((r) => r.command_id === o.id) : null;
      ultima = h('div', { class: 'ultima-orden', 'aria-live': 'polite' }, h('strong', {}, `Última orden: ${TIPOS[o.type] || o.type}`), chipOrden(st),
        o.result && (st === 'failed' || st === 'done') ? h('span', { class: 'meta' }, recortar(o.result, 120)) : null,
        tiempo(o.created_at),
        rep ? h('button', { class: 'btn', type: 'button', onclick: () => verReporte(rep, dispositivos.get(d.id) ?? d) }, 'Ver reporte') : null);
    }
  }
  return [ultima,
    h('div', { class: 'acciones-rejilla' },
      accion('menu', 'Abrir menú', 'Muestra el menú de ajustes (como F2).', 'open_menu'),
      accion('inicio', 'Volver al turnero', 'Cierra el menú y vuelve a la página.', 'back_to_kiosk'),
      accion('recargar', 'Recargar', 'Vuelve a cargar la página del turnero.', 'reload'),
      accion('reiniciar', 'Reiniciar app', 'Cierra y abre la aplicación.', 'restart',
        { peligro: true, conf: ['Reiniciar app', `¿Reiniciar la aplicación de ${d.kiosk_id}? El turnero quedará fuera unos segundos.`] }),
      d.enabled
        ? accion('deshabilitar', 'Deshabilitar', 'Muestra «Fuera de servicio» a los pacientes.', 'disable',
          { peligro: true, requiereLinea: false, conf: ['Deshabilitar turnero', `¿Deshabilitar ${d.kiosk_id}? Mostrará «Fuera de servicio» a los pacientes.`] })
        : accion('habilitar', 'Habilitar', 'Vuelve a mostrar el turnero.', 'enable',
          { requiereLinea: false, conf: ['Habilitar turnero', `¿Habilitar ${d.kiosk_id}?`] }),
      accion('reporte', 'Pedir reporte de fallas', 'Genera un reporte con el registro reciente.', 'error_report')),
    h('section', { class: 'zona-peligro' }, h('h3', {}, 'Zona de peligro'),
      h('p', {}, 'Quitar el turnero del panel: dejará de recibir órdenes y pasará a «Quitados». Lo puedes volver a agregar cuando quieras.'),
      h('button', { class: 'btn peligro', type: 'button', onclick: async () => {
        if (await confirmarConClave('Quitar del panel', `¿Quitar ${d.kiosk_id} del panel? Dejará de recibir órdenes y pasará a "Quitados". Lo puedes volver a agregar cuando quieras.`, 'Quitar')) {
          cambiarEstado(dispositivos.get(d.id), 'revoked');
        }
      } }, 'Quitar del panel'))];
}

function panelReportes(d) {
  const reps = reportesDe(d.id);
  if (!reps.length) return [vacio('reporte', 'Sin reportes', 'Pide un reporte de fallas desde la pestaña Acciones.')];
  const dev = () => dispositivos.get(d.id) ?? d;
  return [h('ul', { class: 'lista' }, reps.map((r) => h('li', { class: 'item' },
    h('div', { class: 'l-cab' }, h('strong', {}, fecha(r.created_at)), tiempo(r.created_at)),
    h('div', { class: 'botones-fila' },
      h('button', { class: 'btn', type: 'button', onclick: () => verReporte(r, dev()) }, 'Ver'),
      h('button', { class: 'btn', type: 'button', onclick: async () => { const x = await traerReporte(r); if (x) copiarTexto(x.content); } }, 'Copiar'),
      h('button', { class: 'btn', type: 'button', onclick: async () => { const x = await traerReporte(r); if (x) descargarTexto(x.content, nombreReporte(dev(), x.created_at)); } }, 'Descargar')))))];
}

function panelHistorial(d) {
  const lista = ordenesDe(d.id);
  if (!lista.length) return [vacio('actividad', 'Sin órdenes', 'Todavía no se ha enviado ninguna orden a este turnero.')];
  return [h('ul', { class: 'lista' }, lista.map((o) => {
    const st = estadoEfectivo(o);
    return h('li', { class: 'item' },
      h('div', { class: 'l-cab' }, h('strong', {}, TIPOS[o.type] || o.type), chipOrden(st), tiempo(o.created_at)),
      o.result ? h('div', { class: 'res' }, recortar(o.result, 200)) : null);
  }))];
}

function vFicha(r, aprobados) {
  const d = r.id ? aprobados.find((x) => x.kiosk_id === r.id) : null;
  if (r.id && cargado && !d) { history.replaceState(null, '', '#/turneros'); return false; } // ya no existe o no está aprobado
  const abierta = !!d;
  $('ficha').hidden = !abierta; $('ficha-fondo').hidden = !abierta;
  document.body.classList.toggle('ficha-abierta', abierta);
  if (!abierta) { fichaId = null; return true; }
  if (fichaId !== d.id) {
    fichaId = d.id; cfgSucio = false; cfgFirma = null;
    for (const c of ['tp-estado', 'tp-acciones', 'tp-reportes', 'tp-historial', 'ficha-chips']) $(c)._f = null;
    seleccionarTab('estado', false);
    $('ficha').scrollTop = 0; $('tp-estado').parentElement.scrollTop = 0;
    $('ficha-cerrar').focus();
  }
  $('ficha-id').textContent = d.kiosk_id;
  $('ficha-sub').textContent = [d.sede || 'Sin sede', d.platform, d.app_version && `v${d.app_version}`].filter(Boolean).join(' · ');
  pintar($('ficha-chips'), JSON.stringify([d.id, d.enabled]), () => [chipConexion(d),
    h('span', { class: 'chip ' + (d.enabled ? 'ok' : 'aviso') }, d.enabled ? 'Habilitado' : 'Deshabilitado')]);
  const lin = enLinea(d);
  pintar($('tp-estado'), JSON.stringify([d.screen, d.info, lin, d.platform]), () => panelEstado(d));
  const o = ultimaOrden(d.id);
  pintar($('tp-acciones'), JSON.stringify([d.id, d.enabled, lin, o && [o.id, estadoEfectivo(o), o.result], reportesDe(d.id).map((x) => x.id)]), () => panelAcciones(d));
  pintar($('tp-reportes'), JSON.stringify(reportesDe(d.id).map((x) => x.id)), () => panelReportes(d));
  pintar($('tp-historial'), JSON.stringify(ordenesDe(d.id).map((x) => [x.id, estadoEfectivo(x), x.result])), () => panelHistorial(d));
  estadoConfig(d);
  return true;
}

// ───────────── Renderizado ─────────────
function render() {
  if ($('vista-panel').hidden) return;
  const r = ruta();
  const todos = [...dispositivos.values()].sort((a, b) => a.kiosk_id.localeCompare(b.kiosk_id));
  const aprobados = todos.filter((d) => d.status === 'approved');
  const pend = todos.filter((d) => d.status === 'pending');
  const revo = todos.filter((d) => d.status === 'revoked');

  if (!vFicha(r, aprobados)) return render(); // la ficha pedida no existe: se volvió a #/turneros

  for (const v of VISTAS) $('v-' + v).hidden = v !== r.vista;
  for (const a of document.querySelectorAll('[data-nav]')) {
    if (a.dataset.nav === r.vista) a.setAttribute('aria-current', 'page'); else a.removeAttribute('aria-current');
  }
  $('titulo-vista').textContent = TITULOS[r.vista];
  for (const [id, n] of [['cnt-pendientes', pend.length], ['cnt-quitados', revo.length]]) { $(id).hidden = !n; $(id).textContent = n; }
  document.title = (pend.length ? `(${pend.length}) ` : '') + 'Panel de turneros';
  if ($('buscar').value !== filtro.q) $('buscar').value = filtro.q;

  if (r.vista === 'resumen') vResumen(aprobados, pend);
  else if (r.vista === 'turneros') vTurneros(aprobados);
  else if (r.vista === 'pendientes') vPendientes(pend);
  else if (r.vista === 'quitados') vQuitados(revo);
  else vActividad(todos);

  tick();
}

// Recalcula En línea / «visto hace» sin reconstruir nada.
function tick() {
  for (const el of document.querySelectorAll('[data-punto]')) {
    const d = dispositivos.get(el.dataset.punto);
    if (d) el.classList.toggle('en-linea', enLinea(d));
  }
  for (const el of document.querySelectorAll('[data-conexion]')) {
    const d = dispositivos.get(el.dataset.conexion);
    if (!d) continue;
    const on = enLinea(d);
    el.textContent = on ? 'En línea' : 'Desconectado';
    el.className = 'chip ' + (on ? 'ok' : 'gris');
  }
  for (const el of document.querySelectorAll('[data-visto]')) {
    const d = dispositivos.get(el.dataset.visto);
    if (d) el.textContent = hace(d.last_seen);
  }
  for (const el of document.querySelectorAll('[data-ts]')) el.textContent = hace(el.dataset.ts);
  for (const b of document.querySelectorAll('[data-linea]')) {
    const d = dispositivos.get(b.dataset.linea);
    b.disabled = !d || !enLinea(d);
  }
}

// ───────────── Arranque ─────────────
poblarIconos();
$('btn-ver-clave').replaceChildren(ico('ojo'));
pintarBotonesTema();
matchMedia('(prefers-color-scheme: dark)').addEventListener('change', pintarBotonesTema);
if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});

(async () => {
  const { data } = await sb.auth.getSession();
  if (data.session) await verificarAdmin(); else vista('login');
})();
