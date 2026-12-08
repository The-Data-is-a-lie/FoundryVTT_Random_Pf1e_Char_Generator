/**
 * The race roster: every race the dialog offers has a race Item the sheet can attach.
 *
 *     node --test tools/race_roster.test.mjs
 *
 * `scripts/build/race.js` finds the race Item with `item.name === chosen_race`: exact, case and
 * all. A race the dialog offers under a spelling the bundle does not have reaches the sheet with
 * no race Item, and nothing says so (the backend once keyed a race "Monkey goblin" and it did
 * exactly that). The backend's half of this is `Backend/scripts/gates/validate_race_roster.py`,
 * which holds its own roster to RACE_NAMES; this is the module's half, and needs no backend.
 *
 * RACE_NAMES is read from the source text rather than imported: generator-launch.js is dialog
 * code and wants Foundry's globals at import time.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';

import { MODULE_ROOT } from './foundry-stubs.mjs';

const source = readFileSync(path.join(MODULE_ROOT, 'scripts', 'generator-launch.js'), 'utf-8');
const literal = source.match(/RACE_NAMES\s*=\s*Object\.freeze\(\[([\s\S]*?)\]\)/);
const RACE_NAMES = literal ? [...literal[1].matchAll(/'([^']*)'/g)].map((hit) => hit[1]) : [];

const bundle = JSON.parse(readFileSync(
  path.join(MODULE_ROOT, 'templates', 'character_sheet_folder', 'every_race.json'), 'utf-8'));
const raceItems = (Array.isArray(bundle) ? bundle : bundle.items).filter((item) => item.type === 'race');

test('the dialog has a race list to check', () => {
  assert.ok(RACE_NAMES.length >= 48, `read ${RACE_NAMES.length} names from RACE_NAMES`);
  assert.equal(new Set(RACE_NAMES).size, RACE_NAMES.length, 'a race is listed twice');
});

test('every race the dialog offers has exactly one race Item of that exact name', () => {
  const problems = [];
  for (const name of RACE_NAMES) {
    const exact = raceItems.filter((item) => item.name === name);
    if (exact.length === 1) continue;
    const near = raceItems.filter((item) => item.name.toLowerCase() === name.toLowerCase()).map((item) => item.name);
    problems.push(exact.length
      ? `${name}: ${exact.length} Items share the name`
      : `${name}: no Item` + (near.length ? ` (the bundle spells it ${JSON.stringify(near)})` : ''));
  }
  assert.deepEqual(problems, []);
});

test('the check can fail: a lower-cased name finds no Item', () => {
  // The fault this guards against, reproduced: the same lookup with the backend's old spelling.
  assert.equal(raceItems.filter((item) => item.name === 'Monkey goblin').length, 0);
  assert.equal(raceItems.filter((item) => item.name === 'Monkey Goblin').length, 1);
});
