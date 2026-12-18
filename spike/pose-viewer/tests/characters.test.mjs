import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cycleCharacter, resolveCharacter, characterUrl } from '../characters.js';

const list = [
  { id: 'dream-journey', name: 'Dream Journey', renderer: 'mmd', model: 'a.pmx' },
  { id: 'dream-journey-casual', name: 'Dream Journey (casual)', renderer: 'mmd', model: 'b.pmx' },
  { id: 'emu', name: 'Emu', renderer: 'live2d', model: 'emu/model3.json' },
];

test('cycles forward and backward with wrap-around', () => {
  assert.equal(cycleCharacter(list, 'dream-journey', 1).id, 'dream-journey-casual');
  assert.equal(cycleCharacter(list, 'emu', 1).id, 'dream-journey');
  assert.equal(cycleCharacter(list, 'dream-journey', -1).id, 'emu');
});

test('unknown current id cycles from the first character', () => {
  assert.equal(cycleCharacter(list, 'nope', 1).id, 'dream-journey-casual');
});

test('resolve prefers the URL, then the saved choice, then the first entry', () => {
  assert.equal(resolveCharacter(list, 'emu', 'dream-journey-casual').id, 'emu');
  assert.equal(resolveCharacter(list, null, 'dream-journey-casual').id, 'dream-journey-casual');
  assert.equal(resolveCharacter(list, 'gone', 'also-gone').id, 'dream-journey');
});

test('url points each renderer at its own page', () => {
  assert.equal(characterUrl(list[1]), './?overlay=1&character=dream-journey-casual');
  assert.equal(characterUrl(list[2]), './live2d.html?overlay=1&character=emu');
});
