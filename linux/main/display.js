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

/** Matriz de xinput que gira el toque igual que `xrandr --rotate` (sin ella, el toque cae en otro sitio). */
const TOUCH_MATRIX = {
  normal: ['1', '0', '0', '0', '1', '0', '0', '0', '1'],
  left: ['0', '-1', '1', '1', '0', '0', '0', '0', '1'],
  right: ['0', '1', '0', '-1', '0', '1', '0', '0', '1'],
  inverted: ['-1', '0', '1', '0', '-1', '1', '0', '0', '1'],
};

/** IDs de las pantallas táctiles en `xinput list` (punteros cuyo nombre dice «touch», p. ej. «Atmel maXTouch»). */
// ponytail: por nombre; un touchpad también lo diría, pero los turneros no tienen.
function parseTouchIds(text) {
  return String(text ?? '').split('\n')
    .filter((l) => /touch/i.test(l) && /slave\s+pointer/.test(l))
    .map((l) => l.match(/\bid=(\d+)/)?.[1])
    .filter(Boolean);
}

/** Gira el toque de todas las pantallas táctiles. Sin xinput o sin táctil, no hace nada. */
async function rotateTouch(rotate, exec) {
  try {
    for (const id of parseTouchIds(await exec('xinput', ['list']))) {
      await exec('xinput', ['set-prop', id, 'Coordinate Transformation Matrix', ...TOUCH_MATRIX[rotate]]).catch(() => {});
    }
  } catch { /* sin xinput */ }
}

/** Aplica la orientación. Devuelve true si se giró, false si no hacía falta o no se pudo (sin xrandr, sin X11). */
async function applyOrientation(orientation, exec = run) {
  const rotate = xrandrRotation(orientation);
  if (!rotate) return false;
  try {
    const output = parsePrimaryOutput(await exec('xrandr', ['--query']));
    if (!output) return false;
    await exec('xrandr', ['--output', output, '--rotate', rotate]);
    await rotateTouch(rotate, exec);
    return true;
  } catch {
    return false;
  }
}

module.exports = { parsePrimaryOutput, parseTouchIds, applyOrientation };
