'use strict';
/*
 * Preload del panel de administración y de la capa de estado del kiosko. Expone una API mínima:
 * invoke() solo acepta canales de la lista blanca; on() solo escucha los eventos permitidos.
 * El panel nunca recibe acceso a fs, shell ni a ipcRenderer.
 */
const { contextBridge, ipcRenderer } = require('electron');

const INVOKE = new Set([
  'panel:context', 'panel:close', 'pin:verify', 'home:get', 'security:get', 'info:get', 'updates:refresh',
  'settings:get', 'settings:preview', 'settings:save', 'settings:theme', 'keys:fromEvent',
  'maintenance:get', 'maintenance:setMode', 'maintenance:clearCache', 'maintenance:clearTemp',
  'maintenance:pruneLogs', 'maintenance:clearLogs', 'maintenance:diagnose', 'maintenance:policy',
  'errors:list', 'errors:delete', 'errors:preview', 'errors:export',
  'monitor:get', 'connectivity:check',
  'updates:get', 'updates:check', 'updates:install',
  'session:logout', 'clipboard:write', 'overlay:action', 'setup:save', 'remote:status',
]);
const ON = new Set(['overlay:state', 'updates:progress']);

contextBridge.exposeInMainWorld('kiosk', {
  invoke: (channel, arg) =>
    INVOKE.has(channel) ? ipcRenderer.invoke(channel, arg) : Promise.reject(new Error('Canal no permitido')),
  on: (channel, callback) => {
    if (!ON.has(channel) || typeof callback !== 'function') return () => {};
    const listener = (_event, data) => callback(data);
    ipcRenderer.on(channel, listener);
    return () => ipcRenderer.removeListener(channel, listener);
  },
});
