'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const d = require('../main/display');

const OUT = `Screen 0: minimum 320 x 200, current 1920 x 1080, maximum 16384 x 16384
HDMI-1 disconnected (normal left inverted right x axis y axis)
eDP-1 connected primary 1920x1080+0+0 (normal left inverted right x axis y axis) 344mm x 194mm
   1920x1080     60.00*+
DP-2 connected 1280x1024+1920+0 (normal left inverted right x axis y axis) 376mm x 301mm`;

test('xrandr: salida primaria o la primera conectada', () => {
  assert.equal(d.parsePrimaryOutput(OUT), 'eDP-1');
  assert.equal(d.parsePrimaryOutput(OUT.replace(' primary', '')), 'eDP-1');
  assert.equal(d.parsePrimaryOutput('Screen 0: x\nHDMI-1 disconnected'), null);
  assert.equal(d.parsePrimaryOutput(''), null);
  assert.equal(d.parsePrimaryOutput('a;rm connected primary'), null);
});

test('applyOrientation llama a xrandr con argumentos fijos', async () => {
  const calls = [];
  const exec = async (f, a) => { calls.push([f, ...a]); return OUT; };
  assert.equal(await d.applyOrientation('left', exec), true);
  assert.deepEqual(calls, [['xrandr', '--query'], ['xrandr', '--output', 'eDP-1', '--rotate', 'left']]);
  calls.length = 0;
  assert.equal(await d.applyOrientation('keep', exec), false);
  assert.equal(calls.length, 0);
  assert.equal(await d.applyOrientation('normal', async () => { throw new Error('sin xrandr'); }), false);
});
