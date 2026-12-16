'use strict';
/*
 * Preload de la página del turnero: SOLO expone el puente que espera la página y el monitor de red.
 *   window.AndroidConfig.getParamsJson()  -> los parámetros que lleva la URL (igual que en Android)
 *   window.AndroidLog.report(json)        -> lo usa kiosk_monitor.js para reportar APIs con error
 * No expone ipcRenderer ni nada más. El main valida cada reporte antes de guardarlo.
 */
const { contextBridge, ipcRenderer, webFrame } = require('electron');

const paramsJson = ipcRenderer.sendSync('kiosk:params');
contextBridge.exposeInMainWorld('AndroidConfig', {
  getParamsJson: () => paramsJson,
});

contextBridge.exposeInMainWorld('AndroidLog', {
  report: (json) => {
    if (typeof json === 'string' && json.length <= 200000) ipcRenderer.send('kiosk:report', json);
  },
});

// El monitor se inyecta en el mundo principal al inicio del documento (antes que los scripts de la página).
const monitorJs = ipcRenderer.sendSync('kiosk:monitor-js');
if (typeof monitorJs === 'string' && monitorJs) webFrame.executeJavaScript(monitorJs).catch(() => {});
