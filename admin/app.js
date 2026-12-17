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

const $ = (id) => document.getElementById(id);
const dispositivos = new Map(); // id -> fila de devices
let ordenes = [];               // últimas órdenes (más nuevas primero)
let reportes = [];              // metadatos de reportes (sin contenido)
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

function aviso(texto) {
  const a = $('aviso');
  a.textContent = texto;
  a.hidden = false;
  clearTimeout(aviso.t);
  aviso.t = setTimeout(() => { a.hidden = true; }, 4000);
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

// ───────────── Sesión ─────────────
function vista(cual) {
  $('vista-login').hidden = cual !== 'login';
  $('vista-panel').hidden = cual !== 'panel';
}

async function verificarAdmin() {
  const { data, error } = await sb.rpc('is_admin');
  if (error || data !== true) {
    await sb.auth.signOut();
    vista('login');
    const e = $('login-error');
    e.textContent = 'Esta cuenta no tiene permiso';
    e.hidden = false;
    return;
  }
  iniciarPanel();
}

$('form-login').addEventListener('submit', async (ev) => {
  ev.preventDefault();
  const e = $('login-error');
  e.hidden = true;
  const { error } = await sb.auth.signInWithPassword({ email: $('email').value.trim(), password: $('clave').value });
  $('clave').value = '';
  if (error) { e.textContent = 'Correo o contraseña incorrectos'; e.hidden = false; return; }
  await verificarAdmin();
});

$('btn-salir').addEventListener('click', async () => {
  $('login-error').hidden = true;
  await sb.auth.signOut();
});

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
  render();
}

function alCambiarDevice(p) {
  if (p.eventType === 'DELETE') dispositivos.delete(p.old.id);
  else {
    if (p.eventType === 'INSERT' && p.new.status === 'pending') aviso(`Nuevo dispositivo: ${p.new.kiosk_id}`);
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
  c.className = 'chip ' + (clase || '');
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

function iniciarPanel() {
  vista('panel');
  cargarTodo();
  suscribir();
  clearInterval(tTick); clearInterval(tRespaldo);
  tTick = setInterval(render, 5000); // «en línea» depende del tiempo: re-evalúa filtros (render llama a tick)
  tRespaldo = setInterval(cargarTodo, 30000); // respaldo por si se pierde algún evento
}

function detenerPanel() {
  clearInterval(tTick); clearInterval(tRespaldo); clearTimeout(tReintento);
  if (canal) { sb.removeChannel(canal); canal = null; }
  dispositivos.clear(); ordenes = []; reportes = [];
  for (const id of ['lista-pendientes', 'lista-aprobados', 'lista-revocados']) $(id).replaceChildren();
}

// ───────────── Acciones ─────────────
async function enviar(d, tipo, payload) {
  const { data, error } = await sb.from('commands').insert({ device_id: d.id, type: tipo, ...(payload ? { payload } : {}) })
    .select('id,device_id,type,status,created_at,result').single();
  if (error) { aviso('No se pudo enviar la orden: ' + error.message); return; }
  if (!ordenes.some((o) => o.id === data.id)) ordenes = [data, ...ordenes];
  render();
  return true;
}

async function cambiarEstado(d, status) {
  const { data, error } = await sb.from('devices').update({ status }).eq('id', d.id).select().single();
  if (error) { aviso('No se pudo cambiar el estado: ' + error.message); return; }
  dispositivos.set(data.id, data);
  render();
}

async function eliminar(d) {
  const { error } = await sb.from('devices').delete().eq('id', d.id);
  if (error) { aviso('No se pudo eliminar: ' + error.message); return; }
  dispositivos.delete(d.id);
  render();
}

async function verReporte(rep, d) {
  const { data, error } = await sb.from('reports').select('content,created_at').eq('id', rep.id).single();
  if (error) { aviso('No se pudo abrir el reporte: ' + error.message); return; }
  $('reporte-titulo').textContent = `Reporte de ${d.kiosk_id} · ${fecha(data.created_at)}`;
  $('reporte-texto').textContent = data.content;
  $('dlg-reporte').dataset.nombre = `reporte-${d.kiosk_id}-${data.created_at.slice(0, 19).replace(/[:T]/g, '-')}.txt`;
  $('dlg-reporte').showModal();
}

$('reporte-cerrar').addEventListener('click', () => $('dlg-reporte').close());
$('reporte-copiar').addEventListener('click', async () => {
  try { await navigator.clipboard.writeText($('reporte-texto').textContent); aviso('Reporte copiado'); }
  catch { aviso('No se pudo copiar; selecciona el texto a mano'); }
});
$('reporte-descargar').addEventListener('click', () => {
  const url = URL.createObjectURL(new Blob([$('reporte-texto').textContent], { type: 'text/plain;charset=utf-8' }));
  const a = h('a', { href: url, download: $('dlg-reporte').dataset.nombre || 'reporte.txt' });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
});

// ───────────── Configurar (orden set_config) ─────────────
const CFG_TEXTOS = ['targetUrl', 'sede', 'deviceId', 'customParams', 'settingsKey', 'exitKey'];
const CFG_OPCIONES = {
  zoom: [100, 110, 125, 150, 175, 200].map((z) => [z, `${z} %`]),
  orientation: [['keep', 'Mantener la del sistema (no girar)'], ['normal', 'Sin girar (posición original de la pantalla)'],
    ['left', 'Girada 90° a la izquierda'], ['right', 'Girada 90° a la derecha'], ['inverted', 'Girada 180° (invertida)']],
  theme: [['system', 'Sistema'], ['light', 'Claro'], ['dark', 'Oscuro']],
};
for (const [k, ops] of Object.entries(CFG_OPCIONES)) $('cfg-' + k).append(...ops.map(([v, t]) => h('option', { value: String(v) }, t)));
let cfgDev = null;

function abrirConfig(d) {
  cfgDev = d;
  const c = d.config || {};
  $('config-titulo').textContent = `Configurar ${d.kiosk_id}`;
  for (const k of CFG_TEXTOS) $('cfg-' + k).value = c[k] ?? '';
  for (const k of Object.keys(CFG_OPCIONES)) $('cfg-' + k).value = String(c[k] ?? '');
  $('cfg-showProgress').checked = c.showProgress === true;
  $('cfg-qaMode').checked = c.qaMode === true;
  $('cfg-pin').value = ''; $('cfg-pinConfirm').value = '';
  $('cfg-pin-ayuda').textContent = c.pinIsDefault ? 'Hoy usa el PIN por defecto: cámbialo. Vacío = no cambiar.' : 'Vacío = conservar el actual.';
  $('cfg-error').hidden = true;
  $('dlg-config').showModal();
}

$('form-config').addEventListener('submit', async (ev) => {
  if (ev.submitter?.value !== 'si') { $('cfg-pin').value = ''; $('cfg-pinConfirm').value = ''; return; } // Cancelar
  ev.preventDefault();
  const dlg = $('dlg-config'), err = $('cfg-error'), d = cfgDev, c = d.config || {};
  const falla = (t) => { err.textContent = t; err.hidden = false; };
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
  dlg.close();
  $('cfg-pin').value = ''; $('cfg-pinConfirm').value = '';
  if (await enviar(dispositivos.get(d.id) ?? d, 'set_config', payload)) {
    aviso('Configuración enviada' + ('orientation' in payload ? '. La app se reiniciará para girar la pantalla' : ''));
  }
});

// ───────────── Tarjetas ─────────────
const ultimaOrden = (id) => ordenes.find((o) => o.device_id === id);
const reportesDe = (id) => reportes.filter((r) => r.device_id === id);

function estadoEfectivo(o) {
  return o.status === 'pending' && Date.now() - Date.parse(o.created_at) > CADUCA_MS ? 'expired' : o.status;
}

function tarjetaAprobado(d, el) {
  const info = d.info || {};
  const botonOrden = (texto, tipo, { conf, peligro, requiereLinea = true } = {}) => h('button', {
    class: 'btn' + (peligro ? ' peligro' : ''), type: 'button', 'data-linea': requiereLinea ? '1' : null,
    onclick: async (ev) => {
      const dev = el._dev;
      const boton = ev.currentTarget; // tras un await, currentTarget vale null
      if (conf && !(await confirmar(conf[0], conf[1], texto))) return;
      boton.disabled = true;
      await enviar(dev, tipo);
      tick();
    },
  }, texto);

  const cab = h('div', { class: 'cab' },
    h('span', { class: 'punto', 'data-rol': 'punto' }),
    h('span', { class: 'id' }, d.kiosk_id),
    h('span', { class: 'chip', 'data-rol': 'conexion' }));

  const estados = h('div', { class: 'estados' },
    h('span', { class: 'chip ' + (d.enabled ? 'ok' : 'mal') }, d.enabled ? 'Habilitado' : 'Deshabilitado'),
    h('span', { class: 'chip' }, PANTALLAS[d.screen] || d.screen));

  const partes = [d.platform, d.app_version && `v${d.app_version}`, info.ip_local].filter(Boolean).join(' · ');
  const err = info.last_error
    ? h('p', { class: 'err' }, `Último error (${info.last_error.category || 'sin categoría'}): ${recortar(info.last_error.message, 160)}`,
      info.last_error.at ? ` · ${fecha(info.last_error.at)}` : '')
    : null;

  const o = ultimaOrden(d.id);
  let orden = null;
  if (o) {
    const st = estadoEfectivo(o);
    const reciente = Date.now() - Date.parse(o.created_at) < 600000;
    if (reciente || st === 'delivered') {
      const rep = o.type === 'error_report' && st === 'done' ? reportes.find((r) => r.command_id === o.id) : null;
      orden = h('p', { class: 'orden', 'aria-live': 'polite' },
        `${TIPOS[o.type]}: `,
        h('span', { class: 'chip ' + (st === 'done' ? 'ok' : st === 'failed' || st === 'expired' ? 'mal' : '') }, ESTADOS[st]),
        o.result && (st === 'failed' || st === 'done') ? h('span', { class: 'meta' }, recortar(o.result, 120)) : null,
        rep ? h('button', { class: 'btn', type: 'button', onclick: () => verReporte(rep, el._dev) }, 'Ver reporte') : null);
    }
  }

  const botones = h('div', { class: 'botones' },
    botonOrden('Abrir menú', 'open_menu'),
    botonOrden('Volver al turnero', 'back_to_kiosk'),
    botonOrden('Recargar', 'reload'),
    botonOrden('Reiniciar app', 'restart', { peligro: true, conf: ['Reiniciar app', `¿Reiniciar la aplicación de ${d.kiosk_id}? El turnero quedará fuera unos segundos.`] }),
    d.enabled
      ? botonOrden('Deshabilitar', 'disable', { peligro: true, requiereLinea: false, conf: ['Deshabilitar turnero', `¿Deshabilitar ${d.kiosk_id}? Mostrará «Fuera de servicio» a los pacientes.`] })
      : botonOrden('Habilitar', 'enable', { requiereLinea: false, conf: ['Habilitar turnero', `¿Habilitar ${d.kiosk_id}?`] }),
    botonOrden('Reporte de fallas', 'error_report'),
    d.platform === 'ubuntu' ? h('button', {
      class: 'btn', type: 'button', 'data-linea': Object.keys(d.config || {}).length ? '1' : null,
      disabled: !Object.keys(d.config || {}).length,
      title: Object.keys(d.config || {}).length ? null : 'Requiere KioskBrowser 1.0.5 o posterior',
      onclick: () => abrirConfig(el._dev),
    }, 'Configurar') : null,
    h('button', { class: 'btn peligro', type: 'button', onclick: async () => {
      if (await confirmarConClave('Quitar del panel', `¿Quitar ${d.kiosk_id} del panel? Dejará de recibir órdenes y pasará a "Quitados". Lo puedes volver a agregar cuando quieras.`, 'Quitar')) {
        cambiarEstado(dispositivos.get(d.id), 'revoked');
      }
    } }, 'Quitar del panel'));

  const reps = reportesDe(d.id).slice(0, 5);
  const listaRep = reps.length
    ? h('details', {}, h('summary', {}, `Reportes (${reportesDe(d.id).length})`),
      h('ul', { class: 'lista-reportes' }, reps.map((r) => h('li', {},
        h('span', {}, fecha(r.created_at)),
        h('button', { class: 'btn', type: 'button', onclick: () => verReporte(r, el._dev) }, 'Ver')))))
    : null;

  return [cab, h('p', { class: 'meta' }, d.sede || 'Sin sede'), estados,
    h('p', { class: 'meta' }, partes, ' · visto ', h('span', { 'data-rol': 'visto' })),
    err, info.errors_24h ? h('p', { class: 'meta' }, `Errores en 24 h: ${info.errors_24h}`) : null,
    orden, botones, listaRep];
}

function tarjetaPendiente(d) {
  return [
    h('div', { class: 'cab' }, h('span', { class: 'id' }, d.kiosk_id), h('span', { class: 'chip aviso' }, 'Pendiente')),
    h('p', { class: 'meta' }, d.sede || 'Sin sede'),
    h('p', { class: 'meta' }, [d.platform, d.app_version && `v${d.app_version}`].filter(Boolean).join(' · ')),
    h('p', { class: 'meta' }, `Primera conexión: ${fecha(d.created_at)}`),
    h('p', { class: 'meta' }, 'Última conexión: ', h('span', { 'data-rol': 'visto' })),
    h('div', { class: 'botones' },
      h('button', { class: 'btn primario', type: 'button', onclick: () => cambiarEstado(dispositivos.get(d.id), 'approved') }, 'Aprobar'),
      h('button', { class: 'btn peligro', type: 'button', onclick: async () => {
        if (await confirmar('Rechazar dispositivo', `¿Rechazar a ${d.kiosk_id}? No recibirá órdenes.`, 'Rechazar')) cambiarEstado(dispositivos.get(d.id), 'revoked');
      } }, 'Rechazar')),
  ];
}

function tarjetaRevocado(d) {
  return [
    h('div', { class: 'cab' }, h('span', { class: 'id' }, d.kiosk_id), h('span', { class: 'chip mal' }, 'Quitado')),
    h('p', { class: 'meta' }, [d.sede || 'Sin sede', d.platform].join(' · ')),
    h('div', { class: 'botones' },
      h('button', { class: 'btn', type: 'button', onclick: async () => {
        if (await confirmarConClave('Volver a agregar', `¿Volver a agregar ${d.kiosk_id} al panel?`, 'Volver a agregar')) cambiarEstado(dispositivos.get(d.id), 'approved');
      } }, 'Volver a agregar'),
      h('button', { class: 'btn peligro', type: 'button', onclick: async () => {
        if (await confirmarConClave('Eliminar dispositivo', `¿Eliminar ${d.kiosk_id} para siempre? Se libera el ID de kiosko y se borran sus órdenes y reportes.`, 'Eliminar')) eliminar(d);
      } }, 'Eliminar')),
  ];
}

// ───────────── Renderizado ─────────────
// Reconstruye solo las tarjetas cuya firma cambió (así no se pierde el foco con cada latido).
function sincronizar(cont, items, contenido, firma) {
  const previos = new Map([...cont.children].map((e) => [e.dataset.id, e]));
  items.forEach((d, i) => {
    let el = previos.get(d.id);
    const f = firma(d);
    if (el && el.dataset.f === f) el._dev = d;
    else {
      const nuevo = h('article', { class: 'tarjeta', 'data-id': d.id, 'data-f': f });
      nuevo._dev = d;
      nuevo.append(...contenido(d, nuevo).filter(Boolean));
      const abierto = el?.querySelector('details');
      if (abierto?.open) nuevo.querySelector('details')?.setAttribute('open', '');
      if (el) el.replaceWith(nuevo);
      el = nuevo;
    }
    previos.delete(d.id);
    if (cont.children[i] !== el) cont.insertBefore(el, cont.children[i] || null);
  });
  previos.forEach((e) => e.remove());
}

function firmaAprobado(d) {
  const i = d.info || {};
  const o = ultimaOrden(d.id);
  return JSON.stringify([d.config, d.enabled, d.screen, d.sede, d.app_version, d.platform, i.ip_local, i.last_error, i.errors_24h,
    o && [o.id, estadoEfectivo(o), o.result], reportesDe(d.id).map((r) => r.id)]);
}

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

const sedeVale = (d) => (filtro.sede === '' ? true : filtro.sede === '__sin__' ? !d.sede : d.sede === filtro.sede);
const busquedaVale = (d) => {
  const q = filtro.q.trim().toLowerCase();
  return !q || [d.kiosk_id, d.sede, d.info?.ip_local].some((v) => v && String(v).toLowerCase().includes(q));
};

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

function render() {
  const todos = [...dispositivos.values()].sort((a, b) => a.kiosk_id.localeCompare(b.kiosk_id));
  const aprobados = todos.filter((d) => d.status === 'approved');
  actualizarSedes(aprobados);

  // Controles reflejan el estado actual
  if ($('buscar').value !== filtro.q) $('buscar').value = filtro.q;
  $('limpiar-filtros').hidden = !filtroActivo();

  // Conteos por estado: sobre aprobados que pasan búsqueda + sede
  const base = aprobados.filter((d) => busquedaVale(d) && sedeVale(d));
  if (!botonesEstado.has(filtro.estado)) filtro.estado = 'todos';
  for (const e of ESTADOS_FILTRO) {
    const b = botonesEstado.get(e.id);
    const txt = `${e.texto} (${base.filter(e.f).length})`;
    if (b.textContent !== txt) b.textContent = txt;
    b.setAttribute('aria-pressed', String(e.id === filtro.estado));
  }
  const pred = ESTADOS_FILTRO.find((e) => e.id === filtro.estado).f;

  const pend = todos.filter((d) => d.status === 'pending'); // los nuevos siempre se ven
  const apro = base.filter(pred);
  const revo = todos.filter((d) => d.status === 'revoked' && busquedaVale(d) && sedeVale(d));

  $('sec-pendientes').hidden = !pend.length;
  $('n-pendientes').textContent = pend.length;
  document.title = (pend.length ? `(${pend.length}) ` : '') + 'Panel de turneros';
  sincronizar($('lista-pendientes'), pend, tarjetaPendiente, (d) => JSON.stringify([d.sede, d.platform, d.app_version]));

  const hayFiltro = filtroActivo();
  $('n-aprobados').textContent = hayFiltro && aprobados.length > apro.length ? `${apro.length} de ${aprobados.length}` : apro.length;
  $('vacio-aprobados').hidden = apro.length > 0;
  $('vacio-aprobados').textContent = hayFiltro && aprobados.length
    ? 'No hay turneros que coincidan con los filtros.' : 'Todavía no hay turneros aprobados.';
  sincronizar($('lista-aprobados'), apro, tarjetaAprobado, firmaAprobado);

  $('sec-revocados').hidden = !revo.length;
  $('n-revocados').textContent = revo.length;
  sincronizar($('lista-revocados'), revo, tarjetaRevocado, (d) => JSON.stringify([d.sede, d.platform]));

  tick();
}

// Recalcula En línea / «visto hace» sin reconstruir nada.
function tick() {
  for (const el of document.querySelectorAll('article[data-id]')) {
    const d = el._dev;
    if (!d) continue;
    const on = enLinea(d);
    el.querySelector('[data-rol="punto"]')?.classList.toggle('en-linea', on);
    const c = el.querySelector('[data-rol="conexion"]');
    if (c) { c.textContent = on ? 'En línea' : 'Desconectado'; c.className = 'chip ' + (on ? 'ok' : 'mal'); }
    const v = el.querySelector('[data-rol="visto"]');
    if (v) v.textContent = hace(d.last_seen);
    for (const b of el.querySelectorAll('button[data-linea]')) b.disabled = !on;
  }
}

$('buscar').addEventListener('input', (e) => { filtro.q = e.target.value; guardarFiltro(); render(); });
$('filtro-sede').addEventListener('change', (e) => { filtro.sede = e.target.value; guardarFiltro(); render(); });
$('limpiar-filtros').addEventListener('click', () => { Object.assign(filtro, FILTRO_DEF); guardarFiltro(); render(); });

// ───────────── Arranque ─────────────
if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});

(async () => {
  const { data } = await sb.auth.getSession();
  if (data.session) await verificarAdmin(); else vista('login');
})();
