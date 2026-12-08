/**
 * The Character Generator dialog's class rows (`scripts/class-rows.js`), and the request they
 * become (`applySelectionToRequest` in `scripts/selection-concepts.js`).
 *
 *   node --test tools/class_rows.test.mjs
 *
 * WHAT THIS PINS. The rows replaced a single class dropdown and a Multiclass Yes/No, and the report
 * that prompted them was "why can't I select more than one class?" -- so:
 *
 *   - THE FORM: what the rows render is what they read back, up to four, a class listed once.
 *   - THE PLAN: one unlevelled row stays the classic `class` input (the only path the BAB and
 *     caster-level filters apply to); anything more becomes `selection.classes`.
 *   - THE REQUEST: the rows are the class list even when a build concept stores classes of its
 *     own, the positional `class` / `multiclass` keys keep their places, and a backend that cannot
 *     take the list gets the nearest classic request instead of a broken one.
 *
 * Pure functions against a minimal fake root, as in selection_concepts.test.mjs: there is no DOM in
 * node and this repo carries no dev dependencies.
 */
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';

import {
  MAX_CLASS_ROWS, RANDOM_CLASS, isRandomClass, normalizeClassRows, rowsFromLegacyRequest,
  classRowsHtml, readClassRowsForm, planClassRows,
} from '../scripts/class-rows.js';
import {
  MODULE_ID, applySelectionToRequest, cleanSelection, clearSelectionOptionsCache,
  saveConcept, setActiveConcept, unmetPinsHtml,
} from '../scripts/selection-concepts.js';

/** The smallest "DOM" readClassRowsForm needs: selects and inputs found by their data-rcg key. */
function fakeRoot(html, choose = {}) {
  const nodes = [];
  const attr = (tag, name) => (new RegExp(`${name}="([^"]*)"`).exec(tag)?.[1]);
  for (const m of html.matchAll(/<input\b[^>]*data-rcg="[^"]+"[^>]*>/g)) {
    const key = attr(m[0], 'data-rcg');
    const index = attr(m[0], 'data-index');
    nodes.push({ key, dataset: { index }, value: choose[`${key}:${index}`] ?? attr(m[0], 'value') ?? '' });
  }
  for (const m of html.matchAll(/<select\b([^>]*data-rcg="[^"]+"[^>]*)>([\s\S]*?)<\/select>/g)) {
    const key = attr(m[1], 'data-rcg');
    const index = attr(m[1], 'data-index');
    const selected = /<option value="([^"]*)" selected>/.exec(m[2])?.[1] ?? '';
    nodes.push({ key, dataset: { index }, value: choose[`${key}:${index}`] ?? selected });
  }
  return { querySelectorAll: (selector) => nodes.filter((n) => selector === `[data-rcg="${n.key}"]`) };
}

function fakeUser() {
  const flags = {};
  return {
    flags,
    getFlag: (scope, key) => flags[scope]?.[key],
    async setFlag(scope, key, value) { (flags[scope] ??= {})[key] = structuredClone(value); },
    async unsetFlag(scope, key) { delete flags[scope]?.[key]; },
  };
}

const URL = 'http://127.0.0.1:5001/update_character_data';
const backend = (options) => async () => ({ ok: true, json: async () => options });
// `keys` is the backend's own list of the selection keys it reads; a key it does not list is not
// sent (applySelectionToRequest), so these name what a real backend of each age does.
const NEW_BACKEND = { keys: ['classes', 'feats'], features: ['random_class_rows'], classes: [] };
const OLD_SELECTION_BACKEND = { keys: ['classes', 'feats'], classes: [] }; // selection mode, no random rows
const noBackend = async () => ({ ok: false, status: 404, json: async () => ({}) });

/** A saved request with its keys in the backend's positional order. */
const savedRequest = () => ({ input: 'Y', region: 'Random', race: 'human', class: 'old', bab: 'random',
  caster_level: 'random', multiclass: 'old', alignment: 'random' });

beforeEach(() => clearSelectionOptionsCache());

// ---------------------------------------------------------------------------------------------
// Rows
// ---------------------------------------------------------------------------------------------

test('a row that names no class is Random, whatever family it rolls from', () => {
  for (const name of ['', 'random', 'Random', 'random-pow', 'random psionic']) assert.ok(isRandomClass(name), name);
  for (const name of ['fighter', 'rogue-(unchained)', 'randomizer']) assert.ok(!isRandomClass(name), name);
});

test('rows are tidied: at least one, at most four, a named class once, names as the dropdown spells them', () => {
  assert.deepEqual(normalizeClassRows(undefined), [{ name: RANDOM_CLASS }]);
  assert.deepEqual(normalizeClassRows([]), [{ name: RANDOM_CLASS }]);
  assert.deepEqual(
    normalizeClassRows([{ name: 'Fighter', level: '5' }, 'fighter', { name: 'rogue (unchained)', level: 0 }, '', 'random', 'random']),
    [{ name: 'fighter', level: 5 }, { name: 'rogue-(unchained)' }, { name: 'random' }, { name: 'random' }]);
  assert.equal(normalizeClassRows(['wizard', 'cleric', 'druid', 'bard', 'monk']).length, MAX_CLASS_ROWS);
  // A class the roster does not list is kept, not dropped: a concept may pin one.
  assert.deepEqual(normalizeClassRows([{ name: 'stalker', level: 3 }]), [{ name: 'stalker', level: 3 }]);
});

test('a request saved before class rows reads as its class, plus a Random partner for Multiclass', () => {
  assert.deepEqual(rowsFromLegacyRequest({ class: 'wizard', multiclass: 'n' }), [{ name: 'wizard' }]);
  assert.deepEqual(rowsFromLegacyRequest({ class: 'random-pow', multiclass: 'y' }), [{ name: 'random-pow' }, { name: 'random' }]);
  assert.deepEqual(rowsFromLegacyRequest({}), [{ name: 'random' }]);
});

test('the form renders four rows and reads back what it shows', () => {
  const rows = [{ name: 'fighter', level: 5 }, { name: 'random-pow' }, { name: 'stalker', level: 2 }];
  const html = classRowsHtml(rows);
  assert.equal((html.match(/data-rcg="class-row"/g) ?? []).length, MAX_CLASS_ROWS);
  assert.match(html, /<option value="stalker" selected>stalker<\/option>/, 'an unlisted class is shown as itself');
  assert.deepEqual(readClassRowsForm(fakeRoot(html)), rows);
  // An untouched form is one Random row.
  assert.deepEqual(readClassRowsForm(fakeRoot(classRowsHtml([]))), [{ name: 'random' }]);
  // Picking in the form: a second class and a level on the first.
  const edited = fakeRoot(classRowsHtml([]), { 'class-row:0': 'wizard', 'class-row-level:0': '7', 'class-row:1': 'random' });
  assert.deepEqual(readClassRowsForm(edited), [{ name: 'wizard', level: 7 }, { name: 'random' }]);
});

// ---------------------------------------------------------------------------------------------
// The plan
// ---------------------------------------------------------------------------------------------

test('one unlevelled row is the classic class input and sends no list', () => {
  for (const name of ['random', 'random-occult', 'wizard']) {
    const plan = planClassRows([{ name }]);
    assert.equal(plan.classes, null);
    assert.deepEqual(plan.classic, { class: name, multiclass: 'n' });
    assert.deepEqual(plan.fallback, plan.classic);
  }
});

test('a level, or a second row, is the selection list', () => {
  const levelled = planClassRows([{ name: 'wizard', level: 6 }]);
  assert.deepEqual(levelled.classes, [{ name: 'wizard', level: 6 }]);
  assert.deepEqual(levelled.classic, { class: 'random', multiclass: 'n' });
  assert.deepEqual(levelled.fallback, { class: 'wizard', multiclass: 'n' });
  assert.equal(levelled.randomRows, false);

  const mixed = planClassRows([{ name: 'fighter', level: 5 }, { name: 'random' }]);
  assert.deepEqual(mixed.classes, [{ name: 'fighter', level: 5 }, { name: 'random' }]);
  assert.deepEqual(mixed.fallback, { class: 'fighter', multiclass: 'y' });
  assert.equal(mixed.randomRows, true);
});

// ---------------------------------------------------------------------------------------------
// The request
// ---------------------------------------------------------------------------------------------

test('a single Random row with no concept sends nothing named and asks no backend', async () => {
  const request = savedRequest();
  let asked = 0;
  const result = await applySelectionToRequest(request, {
    user: fakeUser(), deliverUrl: URL, classRows: [{ name: 'random-pow' }],
    fetchImpl: async () => { asked += 1; return { ok: true, json: async () => NEW_BACKEND }; } });
  assert.deepEqual(result, { status: 'none' });
  assert.equal('selection' in request, false);
  assert.equal(request.class, 'random-pow');
  assert.equal(request.multiclass, 'n');
  assert.equal(asked, 0);
});

test('several rows are sent as the class list, and the positional keys keep their places', async () => {
  const request = savedRequest();
  const order = Object.keys(request);
  const rows = [{ name: 'fighter', level: 5 }, { name: 'wizard', level: 3 }, { name: 'random' }];
  const result = await applySelectionToRequest(request, {
    user: fakeUser(), deliverUrl: URL, classRows: rows, fetchImpl: backend(NEW_BACKEND) });
  assert.equal(result.status, 'sent');
  assert.equal(result.name, '', 'no concept was involved');
  assert.deepEqual(request.selection, { classes: rows });
  assert.equal(request.class, 'random');
  assert.equal(request.multiclass, 'n');
  assert.deepEqual(Object.keys(request), [...order, 'selection'], 'the backend reads the first keys by position');
});

test('the rows replace the classes a concept stores, and its other pins still travel', async () => {
  const user = fakeUser();
  await saveConcept(user, 'Evoker', { classes: [{ name: 'wizard', level: 8 }], feats: ['Toughness'] });
  await setActiveConcept(user, 'Evoker');
  const request = savedRequest();
  const result = await applySelectionToRequest(request, {
    user, deliverUrl: URL, fetchImpl: backend(NEW_BACKEND),
    classRows: [{ name: 'sorcerer', level: 8 }, { name: 'fighter', level: 2 }] });
  assert.equal(result.status, 'sent');
  assert.equal(result.name, 'Evoker');
  assert.deepEqual(request.selection, {
    classes: [{ name: 'sorcerer', level: 8 }, { name: 'fighter', level: 2 }], feats: ['Toughness'] });
  // Back to one plain row: the concept's own classes are NOT resurrected.
  const again = savedRequest();
  await applySelectionToRequest(again, {
    user, deliverUrl: URL, fetchImpl: backend(NEW_BACKEND), classRows: [{ name: 'bard' }] });
  assert.deepEqual(again.selection, { feats: ['Toughness'] });
  assert.equal(again.class, 'bard');
});

test('a backend with no selection mode gets the nearest classic request, never the list', async () => {
  const request = savedRequest();
  const result = await applySelectionToRequest(request, {
    user: fakeUser(), deliverUrl: 'https://old.example/update_character_data', fetchImpl: noBackend,
    classRows: [{ name: 'fighter', level: 5 }, { name: 'wizard' }] });
  assert.deepEqual(result, { status: 'unsupported', name: '', classRows: true });
  assert.equal('selection' in request, false, 'an unknown key fails the whole request on an old backend');
  assert.equal(request.class, 'fighter');
  assert.equal(request.multiclass, 'y');
});

test('a Random row is only sent to a backend that says it can roll one', async () => {
  const rows = [{ name: 'fighter', level: 5 }, { name: 'random' }];
  const old = savedRequest();
  const refused = await applySelectionToRequest(old, {
    user: fakeUser(), deliverUrl: 'http://mid.example/update_character_data',
    fetchImpl: backend(OLD_SELECTION_BACKEND), classRows: rows });
  assert.equal(refused.status, 'unsupported');
  assert.equal('selection' in old, false);
  assert.equal(old.multiclass, 'y');
  // ...while named rows alone are fine on that same backend.
  const named = savedRequest();
  const sent = await applySelectionToRequest(named, {
    user: fakeUser(), deliverUrl: 'http://mid.example/update_character_data',
    fetchImpl: backend(OLD_SELECTION_BACKEND), classRows: [{ name: 'fighter', level: 5 }, { name: 'wizard' }] });
  assert.equal(sent.status, 'sent');
});

test('two Random rows survive cleaning; a named class twice does not', () => {
  assert.deepEqual(cleanSelection({ classes: ['fighter', 'random', 'random', 'fighter'] }),
    { classes: [{ name: 'fighter' }, { name: 'random' }, { name: 'random' }] });
});

test('a pick the backend could not match is reported without a concept', () => {
  const html = unmetPinsHtml('', [{ pin: 'deity: Nobody', reason: 'no deity by that name; one was rolled for the alignment' }]);
  assert.ok(html.includes('one pick'), html);
  assert.ok(!html.includes('build concept'), html);
  assert.ok(html.includes('deity: Nobody'));
  assert.ok(MODULE_ID);
});
