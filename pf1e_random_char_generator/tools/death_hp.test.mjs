/**
 * The Death HP Pool's maximum (`scripts/build/death-hp.js`).
 *
 *   node --test tools/death_hp.test.mjs
 *
 * WHAT THIS PINS. The tracker used to carry one formula for everybody, `2*Con + 4*HD`, which is the
 * number for a character with EVERY extender: mythic, Greater Diehard, Toughness and Improved
 * Toughness. The report was exactly that ("Death HP is assuming all possible extenders are in
 * effect"), so:
 *
 *   - THE BASE is the Constitution score and nothing else, for a character with no extender and for
 *     the template every other sheet (a blank character, a companion) clones as it is.
 *   - AN EXTENDER IS ADDED ONLY WHEN THE CHARACTER HAS IT: mythic counts Constitution a second
 *     time; Greater Diehard adds the Hit Dice, and with it the hit points of the Toughness feats.
 *   - TOUGHNESS ALONE ADDS NOTHING. Its hit points reach the pool through Greater Diehard only.
 *   - THE DESCRIPTION SAYS WHAT THE FORMULA DOES, so the two cannot drift apart again.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  DEATH_HP_BASE, deathHpExtenders, deathHpFormula, deathHpDescription,
} from '../scripts/build/death-hp.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const CON = '@abilities.con.total';
const HD = '@attributes.hd.total';

const names = (characterData) => deathHpExtenders(characterData).map((extender) => extender.name);

test('a character with no extender dies at its Constitution score', () => {
  assert.equal(DEATH_HP_BASE, CON);
  assert.equal(deathHpFormula({ feats: ['Dodge', 'Power Attack'] }), CON);
  assert.equal(deathHpFormula({}), CON);
  assert.equal(deathHpFormula(undefined), CON);
  assert.deepEqual(names({ feats: ['Dodge'] }), []);
});

test('the template every sheet clones carries the base and nothing more', () => {
  const features = JSON.parse(readFileSync(
    path.join(HERE, '..', 'templates', 'character_sheet_folder', 'house_features.json'), 'utf8'));
  const pool = features.find((feature) => /death\s*hp/i.test(feature.name));
  assert.ok(pool, 'house_features.json has a Death HP item');
  assert.equal(pool.system.uses.maxFormula.trim(), CON);
  assert.equal(pool.system.description.value, deathHpDescription({}));
});

test('mythic counts the Constitution score a second time', () => {
  const mythic = { mythic: { tier: 3, path: 'champion' } };
  assert.equal(deathHpFormula(mythic), `${CON} + ${CON}`);
  assert.deepEqual(names(mythic), ['Mythic (Hard to Kill)']);
  // A payload with a mythic block but no tier is not a mythic character.
  assert.equal(deathHpFormula({ mythic: { tier: 0 } }), CON);
  assert.equal(deathHpFormula({ mythic: null }), CON);
});

test('Greater Diehard adds the Hit Dice', () => {
  const character = { feats: ['Endurance', 'Diehard', 'Greater Diehard'] };
  assert.equal(deathHpFormula(character), `${CON} + ${HD}`);
  assert.deepEqual(names(character), ['Greater Diehard']);
});

test('Diehard alone is not Greater Diehard', () => {
  assert.equal(deathHpFormula({ feats: ['Diehard', 'Deathless Initiate'] }), CON);
});

test('Toughness reaches the pool only through Greater Diehard', () => {
  assert.equal(deathHpFormula({ feats: ['Toughness'] }), CON);
  assert.equal(deathHpFormula({ feats: ['Toughness', 'Greater Diehard'] }),
    `${CON} + ${HD} + max(3, ${HD})`);
  assert.deepEqual(names({ feats: ['Toughness', 'Greater Diehard'] }),
    ['Greater Diehard', 'Toughness']);
});

test('mythic Toughness gives twice the hit points, and Improved Toughness one more per Hit Die', () => {
  assert.equal(deathHpFormula({ feats: ['Greater Diehard', 'Toughness', 'Toughness (Mythic)'] }),
    `${CON} + ${HD} + 2 * max(3, ${HD})`);
  assert.equal(deathHpFormula({ feats: ['Greater Diehard', 'Toughness', 'Improved Toughness'] }),
    `${CON} + ${HD} + max(3, ${HD}) + ${HD}`);
});

test('a feat is found in whichever list the backend filed it under, however it is spelled', () => {
  for (const key of ['feats', 'class_feats', 'story_feats', 'flaw_feats', 'flavor_feats',
    'teamwork_feats', 'bloodline_feats', 'trainer_feats']) {
    assert.equal(deathHpFormula({ [key]: ['greater diehard'] }), `${CON} + ${HD}`, key);
  }
  // Older backends send a list as a JSON string.
  assert.equal(deathHpFormula({ feats: JSON.stringify(['Greater Diehard']) }), `${CON} + ${HD}`);
  // A specialised or tagged spelling is still the feat.
  assert.equal(deathHpFormula({ feats: ['Greater Diehard (Bonus)'] }), `${CON} + ${HD}`);
});

test('every extender at once adds up, in a fixed order', () => {
  const everything = {
    mythic: { tier: 5 },
    feats: ['Greater Diehard', 'Toughness', 'Improved Toughness'],
  };
  // Con twice, then Greater Diehard's Hit Dice, Toughness's hit points, Improved Toughness's.
  assert.equal(deathHpFormula(everything), `${CON} + ${CON} + ${HD} + max(3, ${HD}) + ${HD}`);
});

test('the description lists the base and each extender, and marks the ones applied', () => {
  const plain = deathHpDescription({});
  assert.match(plain, /Constitution score/);
  assert.match(plain, /Mythic/);
  assert.match(plain, /Greater Diehard/);
  assert.doesNotMatch(plain, /\(applied\)/);

  const mythic = deathHpDescription({ mythic: { tier: 2 }, feats: ['Greater Diehard'] });
  assert.equal((mythic.match(/\(applied\)/g) || []).length, 2);
  // The old text claimed a different total from the formula beside it.
  assert.doesNotMatch(mythic, /3\*HD|Character level/i);
});
