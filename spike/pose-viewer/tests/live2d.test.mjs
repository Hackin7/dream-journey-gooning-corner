import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { expressionParameters, prepareLive2DSettings } from '../live2d-model.js';
import { characterUrl, cycleCharacter, resolveCharacter } from '../characters.js';

const root = new URL('../', import.meta.url);
const readJSON = async (url) => JSON.parse(await readFile(url, 'utf8'));
const characters = await readJSON(new URL('characters.json', root));

test('the real character list cycles through both renderers and restores Live2D choices', () => {
  assert.equal(cycleCharacter(characters, 'dream-journey-casual', 1).id, 'dream-journey-christmas');
  assert.equal(cycleCharacter(characters, 'dream-journey-christmas', 1).id, 'emu');
  assert.equal(cycleCharacter(characters, 'emu', 1).id, 'kanade');
  assert.equal(cycleCharacter(characters, 'kanade', 1).id, 'dream-journey');
  assert.equal(cycleCharacter(characters, 'dream-journey', -1).id, 'kanade');
  const saved = resolveCharacter(characters, null, 'kanade');
  assert.equal(saved.id, 'kanade');
  assert.equal(characterUrl(saved), './live2d.html?overlay=1&character=kanade');
});

for (const character of characters.filter((c) => c.renderer === 'live2d')) {
  test(`${character.name}: the configured model, standing pose and notification expressions are usable`, async () => {
    const url = new URL(character.model, root);
    const source = await readJSON(url);
    const before = JSON.stringify(source);
    const settings = prepareLive2DSettings(source, character, url.href);
    assert.equal(JSON.stringify(source), before, 'keep the downloaded settings intact');
    assert.equal(settings.url, url.href);
    assert.equal(Object.keys(settings.FileReferences.Motions).length, 1, 'avoid preloading hundreds of clips');
    const refs = settings.FileReferences;
    for (const file of [refs.Moc, refs.Physics, ...refs.Textures, refs.Motions.Idle[0].File]) {
      assert.ok((await readFile(new URL(file, url))).length > 0, file);
    }
    for (const name of ['Neutral', 'Smile', 'Flustered', 'Sad']) {
      const file = source.FileReferences.Motions[character.faces[name]][0].File;
      const motion = await readJSON(new URL(file, url));
      const parameters = expressionParameters(motion);
      assert.ok(Object.keys(parameters).length > 20);
      assert.ok(Number.isFinite(parameters.ParamEyeLOpen));
      for (const curve of motion.Curves.filter((c) => c.Target === 'Parameter')) {
        // These source clips are constant poses: [time,value,linear,time,value].
        assert.equal(curve.Segments.length, 5, `${name}/${curve.Id}`);
        assert.equal(curve.Segments[1], curve.Segments[4], `${name}/${curve.Id} is static`);
      }
    }
  });
}
