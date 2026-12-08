/**
 * Build concepts (`scripts/selection-concepts.js`): selection mode's Foundry side.
 *
 *   node --test tools/selection_concepts.test.mjs
 *
 * WHAT THIS PINS. The backend decides what a pin means; the module's job is to carry the player's
 * concept there intact, per player, and never to break a generation over it. So:
 *
 *   - SHAPE: whatever a form or a stored flag holds is reduced to exactly the request the backend
 *     documents, and to `null` -- no key at all -- when nothing is pinned.
 *   - STORAGE: concepts are per User, a removed pin does not survive a re-save (Foundry merges
 *     object flags), and deleting the active concept clears the active choice.
 *   - THE REQUEST: `selection` is added only when the backend has answered /selection_options.
 *     This is the one that matters in production: a backend from before selection mode fails the
 *     whole request on the unknown key, so "unsupported" must leave the request untouched.
 *   - THE FORM: what the editor renders is what it reads back.
 *
 * WHAT IT DOES NOT PIN. The dialogs themselves are Foundry `Dialog` + real DOM, and there is no DOM
 * in node (this repo carries no dev dependencies on purpose). The form is tested through the same
 * two pure functions the dialog calls -- HTML out, selection in -- against a minimal fake root.
 */
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';

import {
  MODULE_ID, CONCEPTS_FLAG, ACTIVE_FLAG, SELECTION_KEYS,
  cleanSelection, conceptPinsClasses, conceptSummary,
  readConcepts, saveConcept, deleteConcept, readActiveConceptName, setActiveConcept, activeConcept,
  selectionOptionsUrl, fetchSelectionOptions, clearSelectionOptionsCache, applySelectionToRequest,
  unmetPins, unmetPinsHtml, conceptDropdownOptions, conceptFormHtml, readConceptForm,
  featChipHtml, wireConceptForm, buildHintText,
} from '../scripts/selection-concepts.js';

/** The plan's own example request (backend docs: selection.py). */
const SAMPLE = {
  classes: [{ name: 'warder', level: 8 }, { name: 'wizard', level: 3 }],
  stat_priority: ['str', 'con', 'int', 'dex', 'wis', 'cha'],
  schools: { specialty: 'evocation', preferred: ['abjuration'], opposition: ['necromancy', 'enchantment'] },
  spheres: ['Destruction', 'Shield'],
  path_of_war: { disciplines: ['Primal Fury'], paths: 1 },
  feats: ['Power Attack', 'Cleave'],
  build: 'Bruiser',
  class_options: ['Draconic'],
  domains: ['Fire', 'Sun'],
};

/** What GET /selection_options answers, cut down to a few rows of each list. */
const OPTIONS = {
  keys: SELECTION_KEYS,
  features: ['random_class_rows', 'field_report', 'profession_buff_ranks', 'domain_pins', 'bloodline_options'],
  domains: {
    cleric: ['Fire', 'Glory', 'Good', 'Healing', 'Sun', 'Trickery'],
    druid: ['Air', 'Fire', 'Plant'],
    by_deity: { Sarenrae: ['Fire', 'Glory', 'Good', 'Healing', 'Sun'], Calistria: ['Chaos', 'Trickery'] },
  },
  bloodlines: { sorcerer: ['Aberrant', 'Draconic', 'Fey'], bloodrager: ['Abyssal', 'Draconic'] },
  limits: { max_classes: 4, max_caster_classes: 3, max_level: 40 },
  classes: [
    { name: 'fighter', label: 'Fighter', group: 'base', group_label: 'Paizo base classes', bab: 'H', casting: 'none' },
    { name: 'wizard', label: 'Wizard', group: 'base', group_label: 'Paizo base classes', bab: 'L', casting: 'high' },
    { name: 'warder', label: 'Warder', group: 'pow', group_label: 'Path of War', bab: 'H', casting: 'none' },
  ],
  abilities: ['str', 'dex', 'con', 'int', 'wis', 'cha'],
  schools: {
    specialty: { elemental_schools: ['fire'], elemental_subschools: ['ice'], schools: ['evocation', 'universalist'], subschools: ['admixture'] },
    spell_schools: ['abjuration', 'enchantment', 'evocation', 'necromancy'],
  },
  spheres: { power: ['Destruction', 'Life'], might: ['Guardian', 'Shield'] },
  disciplines: ['Broken Blade', 'Primal Fury'],
  feats: [
    { name: 'Cleave', type: 'Combat', homebrew: false },
    { name: 'Power Attack', type: 'Combat', homebrew: false },
    { name: "Titan's Grip", type: 'Combat', homebrew: true },
    { name: 'Toughness', type: 'General', homebrew: false },
  ],
  builds: [
    { name: 'Bruiser', family: 'Bruiser', definition: 'Two-handed weapon and raw damage.', classes: ['fighter', 'barbarian (unchained)'] },
    { name: 'AC Tank', family: 'Tank', definition: 'Shield and heavy armor.', classes: ['warder'] },
    { name: 'HP Tank', family: 'Tank', definition: 'A wall of hit points.', classes: [] },
  ],
};

/** A User document, as far as flags go -- including Foundry's MERGE on setFlag of an object. */
function fakeUser() {
  const flags = {};
  const merge = (into, from) => {
    for (const [k, v] of Object.entries(from)) {
      if (v && typeof v === 'object' && !Array.isArray(v) && into[k] && typeof into[k] === 'object' && !Array.isArray(into[k])) {
        merge(into[k], v);
      } else {
        into[k] = structuredClone(v);
      }
    }
  };
  return {
    flags,
    getFlag: (scope, key) => flags[scope]?.[key],
    async setFlag(scope, key, value) {
      flags[scope] ??= {};
      if (value && typeof value === 'object' && !Array.isArray(value)
          && flags[scope][key] && typeof flags[scope][key] === 'object') {
        merge(flags[scope][key], value);
      } else {
        flags[scope][key] = structuredClone(value);
      }
    },
    async unsetFlag(scope, key) { delete flags[scope]?.[key]; },
  };
}

const okFetch = (calls) => async (url) => {
  calls.push(url);
  return { ok: true, json: async () => OPTIONS };
};

beforeEach(() => clearSelectionOptionsCache());

// ---------------------------------------------------------------------------------------------

test('a full concept passes through cleanSelection unchanged', () => {
  assert.deepEqual(cleanSelection(SAMPLE), SAMPLE);
  assert.deepEqual(Object.keys(cleanSelection(SAMPLE)), SELECTION_KEYS);
});

test('nothing pinned is null, not an empty object', () => {
  for (const empty of [null, undefined, '', [], {}, 'fighter',
    { classes: [], stat_priority: [], schools: {}, spheres: [], path_of_war: {} },
    { classes: [{ name: '' }], schools: { specialty: '  ', preferred: [''] }, path_of_war: { paths: '' } }]) {
    assert.equal(cleanSelection(empty), null, JSON.stringify(empty));
  }
});

test('cleanSelection keeps only what is pinned', () => {
  assert.deepEqual(
    cleanSelection({ classes: ['fighter', { name: 'wizard', level: '3' }, { name: 'rogue', level: '' }, 'fighter'] }),
    { classes: [{ name: 'fighter' }, { name: 'wizard', level: 3 }, { name: 'rogue' }] });
  assert.deepEqual(cleanSelection({ classes: [{ name: 'fighter', level: 0 }] }), { classes: [{ name: 'fighter' }] });
  assert.deepEqual(cleanSelection({ stat_priority: ['STR', 'str', ' Con '] }), { stat_priority: ['str', 'con'] });
  assert.deepEqual(cleanSelection({ schools: { opposition: ['necromancy', 'necromancy'] } }),
    { schools: { opposition: ['necromancy'] } });
  // A path count of 0 is a pin ("no martial paths"); a blank one is not.
  assert.deepEqual(cleanSelection({ path_of_war: { paths: '0' } }), { path_of_war: { paths: 0 } });
  assert.equal(cleanSelection({ path_of_war: { paths: '' } }), null);
});

test('conceptPinsClasses and conceptSummary describe the concept', () => {
  assert.equal(conceptPinsClasses(SAMPLE), true);
  assert.equal(conceptPinsClasses({ spheres: ['Shield'] }), false);
  assert.equal(conceptPinsClasses(null), false);
  const summary = conceptSummary(SAMPLE);
  for (const fragment of ['warder 8 / wizard 3', 'str > con', 'evocation', 'no necromancy, enchantment',
    'Destruction, Shield', 'Primal Fury', '1 path', 'feats: Power Attack, Cleave', 'build: Bruiser']) {
    assert.ok(summary.includes(fragment), `${fragment} missing from: ${summary}`);
  }
  assert.equal(conceptSummary({}), 'nothing pinned');
  assert.ok(conceptSummary({ feats: ['A', 'B', 'C', 'D', 'E', 'F'] }).endsWith('feats: A, B, C, D +2 more'));
});

test('pinned feats keep their order and lose case-insensitive repeats', () => {
  assert.deepEqual(cleanSelection({ feats: ['Toughness', ' Cleave ', 'toughness', '', 'Dodge'] }),
    { feats: ['Toughness', 'Cleave', 'Dodge'] });
  assert.equal(cleanSelection({ feats: [] }), null);
  assert.deepEqual(cleanSelection({ feats: 'Toughness' }), { feats: ['Toughness'] });
});

// ---------------------------------------------------------------------------------------------

test('concepts are saved per user and read back clean', async () => {
  const alice = fakeUser();
  const bob = fakeUser();
  await saveConcept(alice, 'Shield warder', SAMPLE);
  await saveConcept(bob, 'Blaster', { classes: ['wizard'], schools: { specialty: 'evocation' } });
  assert.deepEqual(Object.keys(readConcepts(alice)), ['Shield warder']);
  assert.deepEqual(Object.keys(readConcepts(bob)), ['Blaster']);
  assert.deepEqual(readConcepts(alice)['Shield warder'], SAMPLE);
  assert.deepEqual(alice.flags[MODULE_ID][CONCEPTS_FLAG]['Shield warder'], SAMPLE);
});

test('re-saving a concept drops a pin that was removed (setFlag merges)', async () => {
  const user = fakeUser();
  await saveConcept(user, 'A', SAMPLE);
  await saveConcept(user, 'A', { classes: ['fighter'] });
  assert.deepEqual(readConcepts(user).A, { classes: [{ name: 'fighter' }] });
});

test('a concept needs a name and at least one pin', async () => {
  const user = fakeUser();
  await assert.rejects(saveConcept(user, '  ', SAMPLE), /needs a name/);
  await assert.rejects(saveConcept(user, 'Empty', {}), /at least one pin/);
  assert.deepEqual(readConcepts(user), {});
});

test('a name with a dot is one concept, not a nested path', async () => {
  const user = fakeUser();
  await saveConcept(user, 'v2.1 tank', { classes: ['fighter'] });
  assert.deepEqual(Object.keys(readConcepts(user)), ['v2.1 tank']);
});

test('the active concept follows the user and dies with its concept', async () => {
  const user = fakeUser();
  assert.equal(activeConcept(user), null);
  await saveConcept(user, 'A', SAMPLE);
  await setActiveConcept(user, 'A');
  assert.equal(user.flags[MODULE_ID][ACTIVE_FLAG], 'A');
  assert.deepEqual(activeConcept(user), { name: 'A', selection: SAMPLE });
  await setActiveConcept(user, 'Ghost');           // names a concept that does not exist
  assert.equal(readActiveConceptName(user), '');
  await setActiveConcept(user, 'A');
  assert.equal(await deleteConcept(user, 'A'), true);
  assert.equal(readActiveConceptName(user), '');
  assert.equal(activeConcept(user), null);
  assert.equal(await deleteConcept(user, 'A'), false);
});

test('a user with no flags at all reads as no concepts', () => {
  assert.deepEqual(readConcepts(null), {});
  assert.deepEqual(readConcepts({ getFlag() { throw new Error('scope not registered'); } }), {});
  assert.equal(readActiveConceptName(undefined), '');
});

// ---------------------------------------------------------------------------------------------

test('the options endpoint sits beside the generation endpoint', () => {
  assert.equal(selectionOptionsUrl('https://example.onrender.com/update_character_data'),
    'https://example.onrender.com/selection_options');
  assert.equal(selectionOptionsUrl('http://127.0.0.1:5001/update_character_data'),
    'http://127.0.0.1:5001/selection_options');
  assert.equal(selectionOptionsUrl('not a url'), null);
});

test('a good options answer is cached; a failure is asked again', async () => {
  const calls = [];
  let up = false;
  const flaky = async (url) => {
    calls.push(url);
    if (!up) return { ok: false, status: 404, json: async () => ({}) };
    return { ok: true, json: async () => OPTIONS };
  };
  const url = 'http://127.0.0.1:5001/update_character_data';
  assert.equal(await fetchSelectionOptions(url, flaky), null);
  up = true;
  assert.deepEqual(await fetchSelectionOptions(url, flaky), OPTIONS);
  assert.deepEqual(await fetchSelectionOptions(url, flaky), OPTIONS);
  assert.equal(calls.length, 2, 'the failure must be retried, the success must be cached');
  // A network error and a body that is not the options are both "unsupported", never a throw.
  assert.equal(await fetchSelectionOptions('http://other/update_character_data',
    async () => { throw new Error('offline'); }), null);
  assert.equal(await fetchSelectionOptions('http://third/update_character_data',
    async () => ({ ok: true, json: async () => ({ error: 'nope' }) })), null);
});

test('the active concept is added to the request when the backend knows the key', async () => {
  const user = fakeUser();
  await saveConcept(user, 'A', SAMPLE);
  await setActiveConcept(user, 'A');
  const request = { input: 'Y', class: 'random' };
  const calls = [];
  const result = await applySelectionToRequest(request, {
    user, deliverUrl: 'http://127.0.0.1:5001/update_character_data', fetchImpl: okFetch(calls) });
  assert.equal(result.status, 'sent');
  assert.equal(result.name, 'A');
  assert.deepEqual(request.selection, SAMPLE);
  assert.deepEqual(calls, ['http://127.0.0.1:5001/selection_options']);
});

test('an older backend leaves the request untouched', async () => {
  const user = fakeUser();
  await saveConcept(user, 'A', SAMPLE);
  await setActiveConcept(user, 'A');
  const request = { input: 'Y', class: 'random' };
  const result = await applySelectionToRequest(request, {
    user, deliverUrl: 'https://old.example/update_character_data',
    fetchImpl: async () => ({ ok: false, status: 404, json: async () => ({}) }) });
  assert.deepEqual(result, { status: 'unsupported', name: 'A' });
  assert.equal('selection' in request, false, 'an unknown key fails the whole request on an old backend');
});

test('no active concept means no key and no network call', async () => {
  const request = { input: 'Y' };
  const calls = [];
  const result = await applySelectionToRequest(request, {
    user: fakeUser(), deliverUrl: 'http://127.0.0.1:5001/update_character_data', fetchImpl: okFetch(calls) });
  assert.deepEqual(result, { status: 'none' });
  assert.deepEqual(request, { input: 'Y' });
  assert.equal(calls.length, 0);
});

// ---------------------------------------------------------------------------------------------

test('the unmet-pin report is tidied and escaped', () => {
  assert.deepEqual(unmetPins({}), []);
  assert.deepEqual(unmetPins({ selection_report: 'nope' }), []);
  const rows = unmetPins({ selection_report: [
    { pin: 'classes[0]: wizzard', reason: 'no class by that name' }, null, { reason: 'orphan' },
    { pin: 'spheres: <b>x</b>', reason: '' }] });
  assert.deepEqual(rows, [
    { pin: 'classes[0]: wizzard', reason: 'no class by that name' },
    { pin: 'spheres: <b>x</b>', reason: '' }]);
  const html = unmetPinsHtml('My "tank"', rows);
  assert.ok(html.includes('2 pins'));
  assert.ok(html.includes('My &quot;tank&quot;'));
  assert.ok(html.includes('&lt;b&gt;x&lt;/b&gt;') && !html.includes('<b>x</b>'));
  assert.equal(unmetPinsHtml('A', []), '');
});

test('the dropdown lists concepts by name with the active one selected', () => {
  const html = conceptDropdownOptions({ Zed: SAMPLE, Alpha: SAMPLE }, 'Zed');
  assert.ok(html.indexOf('Alpha') < html.indexOf('Zed'), 'sorted by name');
  assert.match(html, /<option value="Zed" selected>Zed<\/option>/);
  assert.match(html, /<option value="">None \(fully random\)<\/option>/);
  assert.match(conceptDropdownOptions({}, ''), /<option value="" selected>/);
});

// ---------------------------------------------------------------------------------------------
// The form: render it, parse the HTML back into fake nodes, read it.

/** The smallest "DOM" readConceptForm needs: nodes found by their data-rcg key. */
function fakeRoot(html) {
  const nodes = [];
  const attr = (tag, name) => (new RegExp(`${name}="([^"]*)"`).exec(tag)?.[1]);
  const decode = (s) => (s ?? '').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>').replace(/&amp;/g, '&');
  for (const m of html.matchAll(/<input\b[^>]*data-rcg="[^"]+"[^>]*>/g)) {
    nodes.push({ key: attr(m[0], 'data-rcg'), dataset: { index: attr(m[0], 'data-index') },
      value: decode(attr(m[0], 'value')), checked: /\bchecked\b/.test(m[0]) });
  }
  for (const m of html.matchAll(/<select\b([^>]*data-rcg="[^"]+"[^>]*)>([\s\S]*?)<\/select>/g)) {
    const options = [...m[2].matchAll(/<option value="([^"]*)"( selected)?>/g)]
      .map((o) => ({ value: decode(o[1]), selected: !!o[2] }));
    const multiple = /\bmultiple\b/.test(m[1]);
    nodes.push({ key: attr(m[1], 'data-rcg'), dataset: { index: attr(m[1], 'data-index') }, options,
      value: multiple ? undefined : (options.find((o) => o.selected)?.value ?? options[0]?.value ?? '') });
  }
  return { querySelectorAll: (selector) => nodes.filter((n) => selector === `[data-rcg="${n.key}"]`) };
}

test('the form reads back exactly the concept it rendered', () => {
  const html = conceptFormHtml(OPTIONS, 'Shield warder', SAMPLE);
  // Checkbox lists read back in the order they are DRAWN (the backend's, alphabetical), not the
  // order they were stored in. Nothing else in the concept moves.
  const expected = structuredClone(SAMPLE);
  expected.schools.opposition = ['enchantment', 'necromancy'];
  assert.deepEqual(readConceptForm(fakeRoot(html)), { name: 'Shield warder', selection: expected });
});

test('a blank form is a nameless concept with nothing pinned', () => {
  const html = conceptFormHtml(OPTIONS, '', null);
  assert.deepEqual(readConceptForm(fakeRoot(html)), { name: '', selection: null });
});

test('the form offers every option the backend sent, and no others', () => {
  const html = conceptFormHtml(OPTIONS, '', null);
  for (const row of OPTIONS.classes) assert.ok(html.includes(`value="${row.name}"`), row.name);
  for (const names of Object.values(OPTIONS.schools.specialty)) {
    for (const name of names) assert.ok(html.includes(`value="${name}"`), name);
  }
  for (const name of [...OPTIONS.spheres.power, ...OPTIONS.spheres.might, ...OPTIONS.disciplines]) {
    assert.ok(html.includes(`value="${name}"`), name);
  }
  assert.equal((html.match(/data-rcg="class"/g) ?? []).length, OPTIONS.limits.max_classes);
  assert.equal((html.match(/data-rcg="stat"/g) ?? []).length, OPTIONS.abilities.length);
  assert.ok(!html.includes('value="barbarian"'), 'a class the backend did not send must not appear');
});

test('a build is one name, and blank is no build', () => {
  assert.deepEqual(cleanSelection({ build: ' AC Tank ' }), { build: 'AC Tank' });
  assert.equal(cleanSelection({ build: '' }), null);
  assert.equal(cleanSelection({ build: ['AC Tank'] }), null, 'a list is not a build');
});

test('the build section offers the backend builds by family and explains the chosen one', () => {
  const html = conceptFormHtml(OPTIONS, 'B', { build: 'AC Tank' });
  for (const row of OPTIONS.builds) assert.ok(html.includes(`<option value="${row.name}"`), row.name);
  assert.ok(html.includes('<optgroup label="Tank">') && html.includes('<optgroup label="Bruiser">'));
  assert.deepEqual(readConceptForm(fakeRoot(html)).selection, { build: 'AC Tank' });
  assert.ok(html.includes('Shield and heavy armor. Fits best: Warder.'));

  assert.equal(buildHintText(OPTIONS, 'Bruiser'), 'Two-handed weapon and raw damage. Fits best: Fighter, Barbarian (Unchained).');
  assert.equal(buildHintText(OPTIONS, 'HP Tank'), 'A wall of hit points.', 'no class hint when the backend names none');
  assert.equal(buildHintText(OPTIONS, ''), '');
  assert.equal(buildHintText(OPTIONS, 'Nope'), '');
});

test('a build the backend no longer offers, or a backend without builds, keeps the stored build', () => {
  const gone = conceptFormHtml(OPTIONS, 'B', { build: 'Retired Build' });
  assert.deepEqual(readConceptForm(fakeRoot(gone)).selection, { build: 'Retired Build' });
  const { builds: _dropped, ...older } = OPTIONS;
  const html = conceptFormHtml(older, 'B', { build: 'Bruiser' });
  assert.ok(!html.includes('<legend>Build</legend>'));
  assert.deepEqual(readConceptForm(fakeRoot(html)).selection, { build: 'Bruiser' });
});

test('changing the build rewrites its hint', () => {
  const listeners = {};
  const build = { value: 'AC Tank', addEventListener: (type, fn) => { listeners[type] = fn; } };
  const hint = { textContent: '' };
  const root = {
    querySelector: (selector) => ({ '[data-rcg="build"]': build, '[data-rcg="build-hint"]': hint })[selector] ?? null,
  };
  assert.equal(wireConceptForm(root, OPTIONS), false, 'no feat picker here, but the build is still wired');
  listeners.change();
  assert.equal(hint.textContent, 'Shield and heavy armor. Fits best: Warder.');
  build.value = '';
  listeners.change();
  assert.equal(hint.textContent, '');
});

test('the feats section lists what is pinned and offers what the backend sent', () => {
  const html = conceptFormHtml(OPTIONS, 'F', { feats: ['power attack', "Titan's Grip", 'Gone Feat'] });
  // Stored spellings are redrawn in the backend's casing; a feat it no longer offers is kept.
  assert.deepEqual(readConceptForm(fakeRoot(html)).selection, { feats: ['Power Attack', "Titan's Grip", 'Gone Feat'] });
  for (const row of OPTIONS.feats) assert.ok(html.includes(`<option value="${row.name.replace("'", '&#39;')}">`), row.name);
  assert.ok(html.includes('Combat (homebrew)'), 'a homebrew feat is labelled as one');
  assert.equal(featChipHtml('<b>').includes('<b>'), false, 'a feat name is escaped');
});

test('a backend without feats gets no feats section, and stored feats survive a save', () => {
  const { feats: _dropped, ...older } = OPTIONS;
  const html = conceptFormHtml(older, 'F', { classes: [{ name: 'fighter' }], feats: ['Cleave'] });
  assert.ok(!html.includes('data-rcg="feat-entry"'));
  assert.deepEqual(readConceptForm(fakeRoot(html)).selection, { classes: [{ name: 'fighter' }], feats: ['Cleave'] });
});

/** Just enough DOM for wireConceptForm: an entry box, an Add button and a chip holder. */
function fakeFeatPicker() {
  const listeners = {};
  const on = (name) => (type, fn) => { listeners[`${name}:${type}`] = fn; };
  const chips = [];
  const entry = { value: '', addEventListener: on('entry') };
  const holder = {
    addEventListener: on('holder'),
    insertAdjacentHTML: (_where, html) => chips.push(/data-rcg="feat" value="([^"]*)"/.exec(html)[1]),
    querySelectorAll: () => chips.map((value) => ({ value })),
  };
  const button = { addEventListener: on('button') };
  const root = {
    querySelector: (selector) => ({
      '[data-rcg="feat-entry"]': entry, '[data-rcg="feat-chips"]': holder, '[data-rcg="feat-add"]': button,
    })[selector] ?? null,
  };
  return { root, entry, chips, listeners };
}

test('the feat picker adds a known feat once, in the backend spelling, and refuses an unknown one', () => {
  const { root, entry, chips, listeners } = fakeFeatPicker();
  const warnings = [];
  assert.equal(wireConceptForm(root, OPTIONS, (m) => warnings.push(m)), true);

  entry.value = 'power attack';
  listeners['button:click']();
  assert.deepEqual(chips, ['Power Attack']);
  assert.equal(entry.value, '', 'the box clears after an add');

  entry.value = 'POWER ATTACK';
  listeners['button:click']();
  assert.deepEqual(chips, ['Power Attack'], 'a feat is pinned once');

  entry.value = 'Not A Feat';
  listeners['button:click']();
  assert.deepEqual(chips, ['Power Attack']);
  assert.equal(warnings.length, 1);
  assert.equal(entry.value, 'Not A Feat', 'a refused name stays in the box to be corrected');

  // Enter adds, and must not reach the Dialog (whose default button would save and close).
  let prevented = 0; let stopped = 0;
  entry.value = 'Cleave';
  listeners['entry:keydown']({ key: 'Enter', preventDefault: () => { prevented += 1; }, stopPropagation: () => { stopped += 1; } });
  assert.deepEqual(chips, ['Power Attack', 'Cleave']);
  assert.deepEqual([prevented, stopped], [1, 1]);
  listeners['entry:keydown']({ key: 'a', preventDefault: () => { prevented += 1; }, stopPropagation: () => { stopped += 1; } });
  assert.deepEqual([prevented, stopped], [1, 1], 'other keys are left alone');
});

test('a form with no feat picker is left unwired', () => {
  assert.equal(wireConceptForm({ querySelector: () => null }, OPTIONS), false);
});

test('a partial concept round-trips without inventing pins', () => {
  const partial = { classes: [{ name: 'fighter' }], spheres: ['Shield'], path_of_war: { paths: 0 } };
  const html = conceptFormHtml(OPTIONS, 'P', partial);
  assert.deepEqual(readConceptForm(fakeRoot(html)), { name: 'P', selection: partial });
});

// ---------------------------------------------------------------------------------------------
// Domains and bloodlines (the playtest's "focus stuff")

test('domains and class options are lists of names, once each whatever the capitals', () => {
  assert.deepEqual(cleanSelection({ domains: [' Fire ', 'fire', 'Sun', ''] }), { domains: ['Fire', 'Sun'] });
  assert.deepEqual(cleanSelection({ class_options: ['Draconic', 'DRACONIC', 'Delayed Bomb'] }),
    { class_options: ['Draconic', 'Delayed Bomb'] });
  assert.equal(cleanSelection({ domains: [], class_options: [''] }), null);
  assert.match(conceptSummary(SAMPLE), /domains: Fire, Sun/);
  assert.match(conceptSummary(SAMPLE), /class options: Draconic/);
});

test('the domains section offers two picks from every domain the backend lists', () => {
  const html = conceptFormHtml(OPTIONS, 'D', { domains: ['Sun'] });
  assert.match(html, /<legend>Domains<\/legend>/);
  assert.equal((html.match(/<select data-rcg="domain"/g) ?? []).length, 2);
  for (const name of ['Air', 'Fire', 'Glory', 'Good', 'Healing', 'Plant', 'Sun', 'Trickery']) {
    assert.ok(html.includes(`<option value="${name}"`), name);
  }
  assert.match(html, /deity/i, 'the section says a domain must be one the deity grants');
  assert.deepEqual(readConceptForm(fakeRoot(html)), { name: 'D', selection: { domains: ['Sun'] } });
  // A stored domain the backend no longer lists stays selectable, so a save does not drop it.
  const stale = conceptFormHtml(OPTIONS, 'D', { domains: ['Sun', 'Moonlight'] });
  assert.deepEqual(readConceptForm(fakeRoot(stale)).selection, { domains: ['Sun', 'Moonlight'] });
});

test('the bloodline section offers each class its own list and pins through class_options', () => {
  const html = conceptFormHtml(OPTIONS, 'B', { class_options: ['Fey'] });
  assert.match(html, /<legend>Bloodline<\/legend>/);
  assert.equal((html.match(/<select data-rcg="class-option"/g) ?? []).length, 2, 'one per bloodline class');
  for (const name of ['Aberrant', 'Draconic', 'Fey', 'Abyssal']) assert.ok(html.includes(`<option value="${name}"`), name);
  assert.deepEqual(readConceptForm(fakeRoot(html)), { name: 'B', selection: { class_options: ['Fey'] } });
  // A bloodline both classes list is one pin, shown under both.
  const shared = conceptFormHtml(OPTIONS, 'B', { class_options: ['Draconic'] });
  assert.equal((shared.match(/<option value="Draconic" selected>/g) ?? []).length, 2);
  assert.deepEqual(readConceptForm(fakeRoot(shared)).selection, { class_options: ['Draconic'] });
  // A class option that is not a bloodline (pinned by hand or by a later editor) survives a save.
  const other = conceptFormHtml(OPTIONS, 'B', { class_options: ['Delayed Bomb', 'Fey'] });
  assert.deepEqual(readConceptForm(fakeRoot(other)).selection, { class_options: ['Delayed Bomb', 'Fey'] });
});

test('a backend without domains or bloodlines gets neither section, and stored picks survive a save', () => {
  const { domains, bloodlines, ...older } = OPTIONS;
  const html = conceptFormHtml(older, 'Old', { domains: ['Fire'], class_options: ['Fey'] });
  assert.ok(!/<legend>Domains<\/legend>/.test(html) && !/<legend>Bloodline<\/legend>/.test(html));
  assert.deepEqual(readConceptForm(fakeRoot(html)).selection, { domains: ['Fire'], class_options: ['Fey'] });
});

test('a pin the backend has no key for is not sent, and the caller is told which', async () => {
  const user = fakeUser();
  await saveConcept(user, 'A', SAMPLE);
  await setActiveConcept(user, 'A');
  const olderKeys = SELECTION_KEYS.filter((key) => key !== 'domains' && key !== 'class_options');
  const fetchOlder = async () => ({ ok: true, json: async () => ({ ...OPTIONS, keys: olderKeys }) });
  const request = { input: 'Y', class: 'random' };
  const result = await applySelectionToRequest(request, {
    user, deliverUrl: 'http://127.0.0.1:5001/update_character_data', fetchImpl: fetchOlder });
  assert.equal(result.status, 'sent');
  assert.deepEqual(result.dropped, ['class_options', 'domains']);
  assert.equal('domains' in request.selection, false);
  assert.equal('class_options' in request.selection, false);
  assert.deepEqual(request.selection.spheres, SAMPLE.spheres, 'everything else is still sent');

  // Nothing left to send is "unsupported", not an empty selection.
  clearSelectionOptionsCache();
  await saveConcept(user, 'B', { domains: ['Fire'] });
  await setActiveConcept(user, 'B');
  const bare = { input: 'Y' };
  const refused = await applySelectionToRequest(bare, {
    user, deliverUrl: 'http://127.0.0.1:5001/update_character_data', fetchImpl: fetchOlder });
  assert.deepEqual(refused, { status: 'unsupported', name: 'B', dropped: ['domains'] });
  assert.equal('selection' in bare, false);
});
