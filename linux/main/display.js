'use strict';
/* Orientación de la pantalla con xrandr (execFile con argumentos fijos, nunca shell). */
const { execFile } = require('node:child_process');
const { xrandrRotation } = require('./config');

/** Nombre de la salida primaria (o la primera conectada) en la salida de `xrandr --query`. */
function parsePrimaryOutput(text) {
  const lines = String(text ?? '').split('\n');
  const primary = lines.find((l) => /^\S+ connected primary\b/.test(l));
  const first = lines.find((l) => /^\S+ connected\b/.test(l));
  const name = (primary ?? first)?.split(' ')[0];
  return name && /^[A-Za-z0-9._-]{1,40}$/.test(name) ? name : null;
}

const run = (file, args) =>
  new Promise((resolve, reject) => {
    execFile(file, args, { timeout: 8000 }, (err, stdout) => (err ? reject(err) : resolve(stdout)));
  });

/** Aplica la orientación. Devuelve true si se giró, false si no hacía falta o no se pudo (sin xrandr, sin X11). */
async function applyOrientation(orientation, exec = run) {
  const rotate = xrandrRotation(orientation);
  if (!rotate) return false;
  try {
    const output = parsePrimaryOutput(await exec('xrandr', ['--query']));
    if (!output) return false;
    await exec('xrandr', ['--output', output, '--rotate', rotate]);
    return true;
  } catch {
    return false;
  }
}

module.exports = { parsePrimaryOutput, applyOrientation };
