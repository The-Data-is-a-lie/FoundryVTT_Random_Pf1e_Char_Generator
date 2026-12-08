/**
 * Professions on the sheet, and the buffs a blank character starts with.
 *
 *     node --test tools/professions.test.mjs
 *
 * Checked by BUILDING SHEETS from two payloads recorded off the backend that made the change:
 *
 *   tools/fixtures/payloads/professions.json        a harbinger 20 with six professions, the True
 *                                                   Calling one at 15 pool ranks plus 5 ordinary
 *                                                   ranks from Always Improving, and five
 *                                                   profession feats
 *   tools/fixtures/payloads/blank_professions.json  a blank fighter 10 with three empty professions
 *
 * WHAT THIS PINS (ruled 2026-11-17, from playtest notes):
 *
 *   - A profession's ranks are on the permanent Professions buff, one line each, and NOT in the
 *     Skills list. Only Always Improving's ordinary ranks are skill ranks.
 *   - That buff is on every character with professions, whether or not the custom-buff set was
 *     asked for: it is where the ranks live.
 *   - The profession feats are filed under the Professions divider, not among the general feats.
 *   - A blank character always carries the whole custom-buff set, both skill-ranks buffs, empty
 *     professions, and the example Assist Check team buff.
 *
 * The pure half (`scripts/build/professions.js`) is checked directly as well, including the shape a
 * backend from before the change sends.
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
import {
  PROFESSIONS_DIVIDER, professionEntries, professionFeats, professionSubSkillId,
} from '../scripts/build/professions.js';
import { deriveBuffTag } from '../scripts/shared/buff-tag.js';

const payloadOf = (name) =>
  JSON.parse(readFileSync(path.join(FIXTURES, 'payloads', name + '.json'), 'utf-8'));

let mainFn;
let packFixtures;

before(async () => {
  ({ main: mainFn } = await import(pathToFileURL(path.join(MODULE_ROOT, 'scripts', 'modify-abilities.js')).href));
  packFixtures = loadPackFixtures(WANTED_PACKS);
  for (const [id, stub] of loadModulePacks()) packFixtures.packs.set(id, stub);
});

async function build(payload, { customBuffs = 'n' } = {}) {
  const stubs = installFoundryStubs({
    storage: { 'deliverData.json': { modded_char_sheet: 'n' }, addCustomBuffs: customBuffs, pulledCharacterData: payload },
    activeModules: packFixtures.present,
    packs: packFixtures.packs,
  });
  let returned;
  let thrown = null;
  try {
    returned = await mainFn(deterministicDeps({ seed: 1 }));
  } catch (error) {
    thrown = error;
  } finally {
    stubs.restore();
  }
  assert.equal(thrown, null, 'main() threw: ' + thrown?.stack);
  assert.equal(returned, true, 'main() reported failure: ' + JSON.stringify(stubs.captured.error.slice(0, 4)));
  return stubs.exportTemplate();
}

const buffs = (template) => (template.items ?? []).filter((item) => item.type === 'buff');
const buffNamed = (template, name) => buffs(template).filter((item) => item.name === name);

// ---------------------------------------------------------------------------------------------
// Pure
// ---------------------------------------------------------------------------------------------

test('the payload is read into buff ranks and skill ranks, in payload order', () => {
  const entries = professionEntries(payloadOf('professions'));
  assert.equal(entries.length, 6);
  assert.deepEqual(entries[0], {
    name: 'Magma Sage', buffRanks: 15, skillRanks: 5, cap: 15, placeholder: false,
    associateSkills: ['Craft', 'Knowledge (local)', 'Sleight of Hand', 'Handle Animal'],
  });
  for (const entry of entries.slice(1)) {
    assert.equal(entry.skillRanks, 0, `${entry.name}: only the True Calling profession takes ordinary ranks`);
    assert.ok(entry.buffRanks <= 10, `${entry.name} is past the 10 cap`);
  }
  assert.equal(professionSubSkillId(0), 'pro1');
});

test('a backend from before the split sends a total, and all of it is buff ranks', () => {
  const old = { professions: ['Cooper', 'Scribe'], profession_ranks: [{ name: 'Cooper', ranks: 12, cap: 15 }, { name: 'Scribe', ranks: 4, cap: 10 }] };
  assert.deepEqual(professionEntries(old).map((e) => [e.buffRanks, e.skillRanks]), [[12, 0], [4, 0]]);
  // ...including the JSON-string form older payloads used, and names with no rank rows at all.
  assert.deepEqual(professionEntries({ professions: '["Cooper"]', profession_ranks: '[{"ranks": 3}]' })
    .map((e) => [e.name, e.buffRanks]), [['Cooper', 3]]);
  assert.deepEqual(professionEntries({ professions: ['Cooper'] }).map((e) => e.buffRanks), [0]);
  assert.deepEqual(professionEntries({}), []);
});

test('a blank sheet has placeholder professions from its slots', () => {
  const entries = professionEntries(payloadOf('blank_professions'));
  assert.deepEqual(entries.map((e) => e.name), ['Profession 1', 'Profession 2', 'Profession 3']);
  assert.ok(entries.every((e) => e.placeholder && e.buffRanks === 0 && e.skillRanks === 0));
  assert.ok(entries.every((e) => Array.isArray(e.associateSkills) && e.associateSkills.length === 0));
});

test('associate skills are read as the backend names them, and a payload without them has none', () => {
  const entries = professionEntries({
    professions: ['Cooper', 'Scribe', 'Sage'],
    profession_ranks: [
      { name: 'Cooper', ranks: 7, associate_skills: ['Appraise', ' Craft ', ''] },
      { name: 'Scribe', ranks: 4, associate_skills: '["Linguistics"]' },
      { name: 'Sage', ranks: 1 },
    ],
  });
  assert.deepEqual(entries.map((e) => e.associateSkills), [['Appraise', 'Craft'], ['Linguistics'], []]);
});

test('profession feats are listed once: here, unless an old backend already put them among the feats', () => {
  const payload = payloadOf('professions');
  const rows = professionFeats(payload);
  assert.deepEqual(rows.map((row) => row.name), payload.profession_feats);
  assert.ok(rows.every((row) => row.description), 'each carries its description');
  const old = { ...payload, feats: [...payload.feats, ...payload.profession_feats] };
  assert.deepEqual(professionFeats(old), [], 'an old backend has already drawn them as general feats');
  assert.deepEqual(professionFeats({}), []);
});

// ---------------------------------------------------------------------------------------------
// Sheets
// ---------------------------------------------------------------------------------------------

test('profession ranks are on the Professions buff and not in the Skills list', async () => {
  const payload = payloadOf('professions');
  const template = await build(payload);          // the custom-buff set NOT asked for
  const entries = professionEntries(payload);

  const [buff] = buffNamed(template, 'Professions');
  assert.ok(buff, 'the Professions buff is on the sheet without the custom-buff set');
  assert.equal(buffNamed(template, 'Professions').length, 1);
  assert.equal(buff.system.subType, 'perm');
  assert.equal(buff.system.active, true);
  assert.deepEqual(
    buff.system.changes.map((change) => [change.target, change.formula, change.type, change.operator]),
    entries.map((entry, index) => [`skill.pro.pro${index + 1}`, String(entry.buffRanks), 'untyped', 'add']));
  assert.equal(new Set(buff.system.changes.map((change) => change._id)).size, entries.length, 'change ids are distinct');
  assert.ok(buff.system.description.value.includes('Magma Sage: 15 ranks (cap 15), plus 5 ordinary skill ranks from Always Improving'));

  const subSkills = template.system.skills.pro.subSkills;
  assert.deepEqual(Object.keys(subSkills), entries.map((_, index) => `pro${index + 1}`));
  entries.forEach((entry, index) => {
    const skill = subSkills[`pro${index + 1}`];
    assert.equal(skill.name, 'Profession: ' + entry.name);
    assert.equal(skill.rank, entry.skillRanks, `${entry.name}: only ordinary ranks are skill ranks`);
    assert.equal(skill.rt, false, `${entry.name} must be rollable at 0 ranks`);
  });
  assert.equal(template.system.skills.pro.rank, 0, 'a container skill holds no ranks of its own');

  // The rest of the custom set stays opt-in. Skill Synergies is not "the rest": it is one of the
  // three profession buffs, and comes with the professions (next test).
  assert.equal(buffNamed(template, 'Charge').length, 0);
  assert.equal(buffNamed(template, 'Acrobatics Speed').length, 0);
});

test('associate skills are tabulated on their own buff: half the profession\'s ranks to each', async () => {
  const payload = payloadOf('professions');
  const entries = professionEntries(payload);
  const template = await build(payload);          // the custom-buff set NOT asked for

  const [buff] = buffNamed(template, 'Associate Skills');
  assert.ok(buff, 'the Associate Skills buff is on the sheet without the custom-buff set');
  assert.equal(buffNamed(template, 'Associate Skills').length, 1);
  assert.equal(buff.system.subType, 'perm');
  assert.equal(buff.system.active, true);
  assert.notEqual(buff._id, buffNamed(template, 'Professions')[0]._id, 'it is its own item');

  // One line per SKILL: its own pf1 id, and half the ranks of the best profession that has it --
  // ALL its ranks, the pool ranks on the Professions buff and the ordinary ranks Always Improving
  // added, which is how the backend counts a profession for every threshold. Two professions
  // sharing a skill do not add up: sharing is what Skill Synergies is for.
  const ids = { 'craft': 'crf', 'knowledge (local)': 'klo', 'sleight of hand': 'slt', 'handle animal': 'han',
    'appraise': 'apr', 'diplomacy': 'dip', 'perception': 'per', 'sense motive': 'sen', 'use magic device': 'umd',
    'bluff': 'blf', 'heal': 'hea', 'intimidate': 'int', 'linguistics': 'lin', 'survival': 'sur' };
  const best = new Map();
  let pairs = 0;
  for (const entry of entries) {
    for (const skill of entry.associateSkills) {
      const id = ids[skill.toLowerCase()];
      if (!id) continue;                           // "Profession" is not an associate skill of itself
      pairs += 1;
      best.set(id, Math.max(best.get(id) ?? 0, Math.floor((entry.buffRanks + entry.skillRanks) / 2)));
    }
  }
  const expected = [...best].map(([id, half]) => [`skill.${id}`, String(half), 'untyped', 'add']);
  assert.ok(expected.length >= 4, 'the fixture has associate skills to tabulate');
  assert.ok(pairs > expected.length, 'the fixture has two professions sharing a skill');
  assert.deepEqual(
    buff.system.changes.map((change) => [change.target, change.formula, change.type, change.operator]),
    expected);
  assert.equal(expected[0][1], '10', 'Magma Sage has 15 pool ranks and 5 ordinary ranks: half of 20');
  assert.equal(new Set(buff.system.changes.map((change) => change._id)).size, expected.length, 'change ids are distinct');
  assert.ok(!buff.system.changes.some((change) => change.target.startsWith('skill.pro')),
    'a profession is not its own associate skill');

  // The table: a row for every profession, with its ranks and what it is associated with.
  const text = buff.system.description.value;
  assert.match(text, /<table/);
  for (const entry of entries) assert.ok(text.includes(`<td>${entry.name}</td>`), `${entry.name} has no row`);
  assert.ok(text.includes('<td>Magma Sage</td><td>20</td>'), 'the table shows all the profession\'s ranks');
  assert.ok(text.includes('Knowledge (local) +10'), 'a row lists each skill with the bonus it gets');
  assert.match(text, /half/i, 'the buff says what the number is');
});

test('Skill Synergies comes with the professions, every line at zero', async () => {
  const payload = payloadOf('professions');
  const entries = professionEntries(payload);
  const template = await build(payload);

  const [buff] = buffNamed(template, 'Skill Synergies');
  assert.ok(buff, 'the Skill Synergies buff is on the sheet without the custom-buff set');
  assert.equal(buffNamed(template, 'Skill Synergies').length, 1);
  assert.equal(buff.system.subType, 'perm');
  const lines = buff.system.changes.map((change) => [change.target, change.formula, change.type]);
  assert.ok(lines.every(([, formula]) => formula === '0'), 'no synergy bonus is assumed');
  // A profession-to-profession synergy is a trait bonus to each profession ...
  assert.deepEqual(lines.slice(0, entries.length),
    entries.map((_, index) => [`skill.pro.pro${index + 1}`, '0', 'trait']));
  // ... and professions that share an associate skill add to that skill: one line per skill.
  const shared = lines.slice(entries.length);
  assert.ok(shared.length >= 4);
  assert.equal(new Set(shared.map(([target]) => target)).size, shared.length, 'a skill is listed once');
  assert.ok(shared.every(([target, , type]) => /^skill\.[a-z]{3}$/.test(target) && type === 'untyped'));
  assert.equal(new Set(buff.system.changes.map((change) => change._id)).size, lines.length, 'change ids are distinct');
  assert.match(buff.system.description.value, /synergy/i);
});

test('a character with no professions gets neither buff', async () => {
  const template = await build(payloadOf('martial').professions?.length
    ? { ...payloadOf('martial'), professions: [], profession_ranks: [] } : payloadOf('martial'));
  assert.equal(buffNamed(template, 'Associate Skills').length, 0);
  assert.equal(buffNamed(template, 'Skill Synergies').length, 0);
});

test('the profession feats sit under the Professions divider, tagged, and not among the feats', async () => {
  const payload = payloadOf('professions');
  const template = await build(payload);
  const feats = (template.items ?? []).filter((item) => item.type === 'feat');
  const divider = feats.find((item) => item.name === PROFESSIONS_DIVIDER);
  assert.ok(divider, 'the Professions divider');
  assert.equal(feats.filter((item) => item.name === PROFESSIONS_DIVIDER).length, 1);

  const tagged = payload.profession_feats.map((name, index) => `(Profession ${index + 1}) ${name}`);
  for (const name of tagged) {
    const matches = feats.filter((item) => item.name === name);
    assert.equal(matches.length, 1, `${name} appears ${matches.length} times`);
    assert.ok(matches[0].sort > divider.sort, `${name} is above the Professions divider`);
    assert.ok(matches[0].system.description.value, `${name} has no description`);
  }
  // Nothing after the divider sorts before the last profession feat except those feats themselves.
  const abilities = feats.filter((item) => item.sort > divider.sort && !tagged.includes(item.name));
  const lastFeatSort = Math.max(...feats.filter((item) => tagged.includes(item.name)).map((item) => item.sort));
  assert.ok(abilities.every((item) => item.sort > lastFeatSort), 'a profession ability is mixed in with the feats');
  // And no untagged copy anywhere: they are not general feats any more.
  for (const name of payload.profession_feats) {
    assert.equal(feats.filter((item) => item.name.endsWith(') ' + name) || item.name === name).length, 1, name);
  }
});

test('with the custom-buff set on, the Professions buff is the same one, filled', async () => {
  const template = await build(payloadOf('professions'), { customBuffs: 'y' });
  assert.equal(buffNamed(template, 'Professions').length, 1);
  assert.equal(buffNamed(template, 'Professions')[0].system.changes.length, 6);
  assert.equal(buffNamed(template, 'Charge').length, 1);
  assert.equal(buffs(template).filter((item) => /\(([A-Z]+)\)$/.test(item.name) && item.name.startsWith('Assist Check')).length, 0,
    'the example team buff is for blank sheets only');
});

test('a blank character carries the baseline buffs, empty professions and the Assist Check example', async () => {
  const payload = payloadOf('blank_professions');
  const template = await build(payload);          // dialog said No to custom buffs; blank ignores that

  for (const name of ['Professions', 'Associate Skills', 'Skill Synergies', 'Skill Ranks Based on Wisdom', 'Skill Ranks Based on Charisma',
    'Acrobatics Speed', 'Speed Bonus To Acrobatics (Land)', 'Speed AC (Lost on Charge)', 'Charge',
    'Combat Expertise', 'Fighting Defensively', 'Total Defense']) {
    assert.equal(buffNamed(template, name).length, 1, `${name} appears ${buffNamed(template, name).length} times`);
  }
  // No highest mental stat to choose by: both skill-ranks buffs are there, switched off.
  for (const name of ['Skill Ranks Based on Wisdom', 'Skill Ranks Based on Charisma']) {
    assert.equal(buffNamed(template, name)[0].system.active, false, name);
  }

  // Empty professions: three subskills at 0 and three +0 lines aimed at them.
  const [professions] = buffNamed(template, 'Professions');
  assert.deepEqual(professions.system.changes.map((change) => [change.target, change.formula]),
    [['skill.pro.pro1', '0'], ['skill.pro.pro2', '0'], ['skill.pro.pro3', '0']]);
  assert.ok(professions.system.description.value.includes('Profession 1: 0 ranks'));

  // No associate skill is chosen yet: one empty +0 line per profession, to aim at a skill, and a
  // table row for each. An empty target is the row pf1's own "add change" button makes.
  const [associate] = buffNamed(template, 'Associate Skills');
  assert.deepEqual(associate.system.changes.map((change) => [change.target, change.formula, change.type]),
    [['', '0', 'untyped'], ['', '0', 'untyped'], ['', '0', 'untyped']]);
  assert.equal(new Set(associate.system.changes.map((change) => change._id)).size, 3);
  assert.ok(associate.system.description.value.includes('<td>Profession 2</td>'));
  assert.match(associate.system.description.value, /point it at the associate skill/i);
  // And a +0 synergy line for each empty profession.
  const [synergies] = buffNamed(template, 'Skill Synergies');
  assert.deepEqual(synergies.system.changes.map((change) => [change.target, change.formula, change.type]),
    [1, 2, 3].map((n) => [`skill.pro.pro${n}`, '0', 'trait']));
  assert.ok(/not skill ranks/i.test(professions.system.description.value), 'the buff says how to use it');
  const subSkills = template.system.skills.pro.subSkills;
  assert.deepEqual(Object.values(subSkills).map((skill) => [skill.name, skill.rank, skill.rt]),
    [1, 2, 3].map((n) => [`Profession: Profession ${n}`, 0, false]));
  // An empty profession is a skill and a buff line, not a placeholder item.
  assert.equal((template.items ?? []).filter((item) => /^\(Profession \d\)$/.test(item.name)).length, 0);

  // The example team buff, in the Multi-Buff Distributor format.
  const tag = deriveBuffTag(payload.character_full_name);
  assert.equal(tag, 'BLANK');
  const [assist] = buffNamed(template, `Assist Check (${tag})`);
  assert.ok(assist, 'Assist Check (BLANK) is missing from: ' + buffs(template).map((item) => item.name).join(', '));
  assert.equal(assist.system.subType, 'temp');
  assert.equal(assist.system.active, false);
  assert.deepEqual(assist.system.changes.map((change) => [change.target, change.formula, change.type]),
    [['skills', '2', 'untyped'], ['ac', '2', 'untyped'], ['attack', '2', 'untyped']]);
  assert.ok(assist.system.description.value.startsWith('<p>onlyOthers;</p>'), 'the marker the distributor macro reads');
});

test('an ordinary character gets no team example buff and no buffs it did not ask for', async () => {
  const template = await build(payloadOf('martial'));
  assert.equal(buffs(template).filter((item) => item.name.startsWith('Assist Check')).length, 0);
  assert.equal(buffNamed(template, 'Charge').length, 0);
  assert.equal(buffNamed(template, 'Professions').length, 1, 'martial has professions, so it has their buff');
});
