/**
 * The Trainers block stays under its own heading, however many trainers there are.
 *
 *     node --test tools/trainer_rows.test.mjs
 *
 * Trainer rows are laid out in a fixed sort range that ends where the Professions heading begins.
 * They used to step through it ten at a time, which fits 29 rows. A high-level or mythic character
 * has more -- the backend allows `1 + level // 3 + mythic rank` trainers plus the Path of War and
 * Spheres mentors -- and from the 30th row on the feats sorted BELOW the Professions heading, so a
 * sheet showed "(Trainer 12)", "(Trainer 13)" and "(Trainer 14)" as if they were professions.
 *
 * Checked by building a sheet, because the sort numbers are only a means: what matters is which
 * heading a row ends up under.
 */
import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

import {
  MODULE_ROOT, FIXTURES, installFoundryStubs, loadPackFixtures, loadModulePacks, deterministicDeps,
} from './foundry-stubs.mjs';
import { WANTED_PACKS } from './fixture-roster.mjs';

const payloadOf = (name) =>
  JSON.parse(readFileSync(path.join(FIXTURES, 'payloads', name + '.json'), 'utf-8'));

let mainFn;
let packFixtures;

before(async () => {
  ({ main: mainFn } = await import(pathToFileURL(path.join(MODULE_ROOT, 'scripts', 'modify-abilities.js')).href));
  packFixtures = loadPackFixtures(WANTED_PACKS);
  for (const [id, stub] of loadModulePacks()) packFixtures.packs.set(id, stub);
});

async function build(payload) {
  const stubs = installFoundryStubs({
    storage: { 'deliverData.json': { modded_char_sheet: 'n' }, addCustomBuffs: 'n', pulledCharacterData: payload },
    activeModules: packFixtures.present,
    packs: packFixtures.packs,
  });
  try {
    const returned = await mainFn(deterministicDeps({ seed: 1 }));
    return { returned, template: stubs.exportTemplate() };
  } finally {
    stubs.restore();
  }
}

/**
 * The mentor fixture with its trainer block stretched to `rows` feats over `trainers` trainers.
 * The feat names are the fixture's own, repeated: the stage draws a row per name and does not
 * de-duplicate, so this is the cheapest honest way to get a long block.
 */
function withTrainerRows(rows, trainers) {
  const payload = payloadOf('mentor');
  const names = payload.trainer_feats;
  assert.ok(names.length > 0 && (payload.profession_ability_items ?? []).length > 0,
    'the mentor fixture must carry both trainer feats and profession abilities for this to mean anything');
  payload.trainer_feats = Array.from({ length: rows }, (_unused, i) => names[i % names.length]);
  payload.trainer_feat_labels = Array.from({ length: rows },
    (_unused, i) => `(Trainer ${1 + Math.floor((i * trainers) / rows)})`);
  return payload;
}

/** Feat-section items in sheet order, as { name, sort }. */
function featRows(template) {
  return (template.items ?? [])
    .filter((item) => item.system?.subType === 'feat')
    .map((item) => ({ name: String(item.name), sort: item.sort }))
    .sort((a, b) => a.sort - b.sort);
}

for (const [rows, trainers] of [[14, 5], [29, 11], [30, 12], [40, 14], [120, 17]]) {
  test(`${rows} trainer rows over ${trainers} trainers all sit between the Trainers and Professions headings`, async () => {
    const result = await build(withTrainerRows(rows, trainers));
    assert.equal(result.returned, true);
    const feats = featRows(result.template);
    const trainersHeading = feats.find((row) => /_ Trainers _/.test(row.name));
    const professionsHeading = feats.find((row) => /_ Professions _/.test(row.name));
    assert.ok(trainersHeading && professionsHeading, 'both headings are on the sheet');

    const trainerRows = feats.filter((row) => /^\(Trainer \d+\)/.test(row.name));
    assert.equal(trainerRows.length, rows, 'every trainer feat is a row');
    assert.ok(trainerRows.some((row) => row.name.startsWith(`(Trainer ${trainers})`)), 'the last trainer is present');
    const strays = trainerRows.filter((row) => !(row.sort > trainersHeading.sort && row.sort < professionsHeading.sort));
    assert.deepEqual(strays.map((row) => `${row.name.slice(0, 40)} @${row.sort}`), [],
      `trainer rows outside ${trainersHeading.sort}..${professionsHeading.sort}`);
    assert.equal(new Set(trainerRows.map((row) => row.sort)).size, rows, 'no two trainer rows share a sort');
  });
}

test('the trainer sort step keeps every block size inside the range, and small blocks as they were', async () => {
  const { TRAINER_ROWS, trainerSortStep } = await import('../scripts/build/feats.js');
  for (let rows = 1; rows <= 290; rows += 1) {
    const step = trainerSortStep(rows);
    assert.ok(Number.isInteger(step) && step >= 1, `a whole step of at least 1 for ${rows} rows`);
    const last = TRAINER_ROWS.first + (rows - 1) * step;
    assert.ok(last < TRAINER_ROWS.end, `${rows} rows end at ${last}, before ${TRAINER_ROWS.end}`);
    // Up to 29 rows the old fixed step already fitted, and those sheets must not move.
    if (rows <= 29) assert.equal(step, 10, `${rows} rows keep the original step`);
  }
});
