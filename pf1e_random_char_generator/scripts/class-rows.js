/**
 * The Character Generator dialog's class rows: up to four classes, each with an optional level.
 *
 * They replace two older fields. One class dropdown could name a single class, and a Multiclass
 * Yes/No could only ask the backend to roll two to four partners at random -- so "fighter 5 /
 * wizard 3" could not be asked for at all without first finding the build-concept editor. The rows
 * say it directly, and a row left on Random still rolls.
 *
 * WHAT THE ROWS BECOME. The backend takes a class two ways, and which one a set of rows needs is
 * decided here (`planClassRows`), not at the call site:
 *
 *   - ONE row with no level is the classic positional `class` input. That path is the only one the
 *     dialog's BAB and caster-level filters apply to, so a single "Random" row keeps them.
 *   - Anything else -- a level, or a second row -- is the named `selection.classes` list, which the
 *     backend honours exactly (`selection.py`). A Random row inside that list needs a backend that
 *     advertises `random_class_rows`; `planClassRows` reports that so the caller can check first.
 *
 * Every plan also carries a `fallback`: the nearest thing the classic inputs can express, for a
 * backend that cannot take the list. A request must never be the reason nothing generates.
 *
 * Pure: strings and plain objects in and out, no Foundry, no DOM beyond `querySelectorAll` on the
 * root it is handed. `tools/class_rows.test.mjs` drives all of it under bare node.
 */
import { CLASS_GROUPS, classSlug } from './shared/class-roster.js';

/** How many classes one character is built from; the backend's own cap (`MAX_PINNED_CLASSES`). */
export const MAX_CLASS_ROWS = 4;
/** The first row's default, and the value every "surprise me" row carries. */
export const RANDOM_CLASS = 'random';

const text = (value) => (value === null || value === undefined ? '' : String(value).trim());
const escapeHtml = (value) => text(value)
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
  .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
const option = (value, label, selected) =>
  `<option value="${escapeHtml(value)}"${selected ? ' selected' : ''}>${escapeHtml(label)}</option>`;

/** Comparison key: "Rogue (Unchained)", "rogue-(unchained)" and "rogue (unchained)" are one class. */
const key = (name) => text(name).toLowerCase().replace(/[\s_-]+/g, ' ');

/** True for a row that names no class: plain Random, or a "random-<family>" entry. */
export function isRandomClass(name) {
  const value = key(name);
  return value === '' || value === RANDOM_CLASS || value.startsWith(`${RANDOM_CLASS} `);
}

/** Every value the dropdown offers, as `{ comparison key: dropdown value }`. */
function knownValues() {
  const known = new Map([[RANDOM_CLASS, RANDOM_CLASS]]);
  for (const { token, classes } of CLASS_GROUPS) {
    known.set(key(`${RANDOM_CLASS}-${token}`), `${RANDOM_CLASS}-${token}`);
    for (const name of classes) known.set(key(name), classSlug(name));
  }
  return known;
}

const asLevel = (value) => {
  const level = Number.parseInt(value, 10);
  return Number.isInteger(level) && level >= 1 ? level : null;
};

/**
 * Tidy whatever was stored or read from a form into the rows the dialog shows: at most
 * `MAX_CLASS_ROWS`, always at least one, a named class listed once, and names spelled as the
 * dropdown spells them. A name the roster does not know is kept as typed -- a build concept may
 * pin a class the dropdown does not list, and dropping it silently is exactly the bug these rows
 * exist to end.
 */
export function normalizeClassRows(raw) {
  const known = knownValues();
  const rows = [];
  for (const entry of Array.isArray(raw) ? raw : []) {
    const rawName = text(entry && typeof entry === 'object' ? entry.name : entry);
    if (!rawName) continue;
    const name = known.get(key(rawName)) ?? rawName;
    if (!isRandomClass(name) && rows.some((row) => key(row.name) === key(name))) continue;
    const level = asLevel(entry && typeof entry === 'object' ? entry.level : null);
    rows.push(level === null ? { name } : { name, level });
    if (rows.length >= MAX_CLASS_ROWS) break;
  }
  return rows.length ? rows : [{ name: RANDOM_CLASS }];
}

/**
 * The rows a saved request from before class rows amounts to: its one class, plus a Random
 * partner when it had Multiclass on (the old roll was two to four; two is its commonest answer).
 */
export function rowsFromLegacyRequest(saved) {
  const rows = [{ name: text(saved?.class) || RANDOM_CLASS }];
  if (text(saved?.multiclass).toLowerCase().startsWith('y')) rows.push({ name: RANDOM_CLASS });
  return normalizeClassRows(rows);
}

function classSelect(index, chosen) {
  const known = knownValues();
  const value = chosen ? chosen.name : (index === 0 ? RANDOM_CLASS : '');
  const groups = CLASS_GROUPS.map(({ token, label, classes }) =>
    `<optgroup label="${escapeHtml(label)} (${classes.length})">`
      + option(`${RANDOM_CLASS}-${token}`, `Random ${label}`, value === `${RANDOM_CLASS}-${token}`)
      + classes.map((name) => option(classSlug(name), name, value === classSlug(name))).join('')
    + '</optgroup>').join('');
  // A class the roster does not list (a concept can pin one): shown as itself so it is not lost.
  const stray = value && ![...known.values()].includes(value) ? option(value, value, true) : '';
  const lead = index === 0 ? '' : option('', '— none —', !value);
  return `<select data-rcg="class-row" data-index="${index}">${lead}`
    + option(RANDOM_CLASS, 'Random (any class)', value === RANDOM_CLASS) + stray + groups + '</select>';
}

/**
 * The rows as form HTML.
 *
 * @param {Array<{name: string, level?: number}>} rows  What `normalizeClassRows` returned.
 * @param {object} [opts]
 * @param {number} [opts.maxLevel]  The highest level a class can be given.
 */
export function classRowsHtml(rows, { maxLevel = 40 } = {}) {
  const tidy = normalizeClassRows(rows);
  const body = Array.from({ length: MAX_CLASS_ROWS }, (_, index) => {
    const chosen = tidy[index] ?? null;
    return `<div class="rcg-class-row">
      <label>${index === 0 ? 'Class' : `Class ${index + 1}`}</label>
      ${classSelect(index, chosen)}
      <input type="number" data-rcg="class-row-level" data-index="${index}" min="1" max="${maxLevel}"
             placeholder="level (roll)" value="${chosen?.level ?? ''}">
    </div>`;
  }).join('');
  return `<div class="rcg-class-rows">
    <style>
      .rcg-class-row { display: grid; grid-template-columns: 70px 1fr 90px; gap: 6px; align-items: center; margin-bottom: 4px; }
      .rcg-class-rows .notes { font-size: 0.85em; opacity: 0.8; margin: 2px 0 6px; }
    </style>
    ${body}
    <p class="notes">Up to ${MAX_CLASS_ROWS} classes. Leave a level empty to roll it from the level range below. BAB and caster level only narrow a single Random class.</p>
  </div>`;
}

/** Read the rows back out of the form, tidied the same way they were written. */
export function readClassRowsForm(root) {
  const all = (name) => [...root.querySelectorAll(`[data-rcg="${name}"]`)];
  const levels = new Map(all('class-row-level').map((node) => [node.dataset.index, node.value]));
  const rows = all('class-row')
    .sort((a, b) => Number(a.dataset.index) - Number(b.dataset.index))
    .map((node) => ({ name: text(node.value), level: levels.get(node.dataset.index) }));
  return normalizeClassRows(rows);
}

/**
 * How a set of rows travels to the backend.
 *
 * @returns {{
 *   classes: Array<{name: string, level?: number}>|null,
 *   classic: {class: string, multiclass: string},
 *   fallback: {class: string, multiclass: string},
 *   randomRows: boolean,
 * }}
 *   `classes` is the `selection.classes` list, or null when the classic inputs say it all.
 *   `classic` is what the positional `class` / `multiclass` inputs carry ALONGSIDE that list (or
 *   instead of it, when `classes` is null). `fallback` is what they carry when the backend cannot
 *   take the list. `randomRows` says the list holds a Random row.
 */
export function planClassRows(rows) {
  const tidy = normalizeClassRows(rows);
  const first = tidy[0];
  if (tidy.length === 1 && first.level === undefined) {
    const classic = { class: first.name, multiclass: 'n' };
    return { classes: null, classic, fallback: classic, randomRows: false };
  }
  return {
    classes: tidy.map((row) => (row.level === undefined ? { name: row.name } : { name: row.name, level: row.level })),
    // With the list sent, the positional class is left to it and Multiclass stays off: one pinned
    // class with Multiclass on would roll partners beside it.
    classic: { class: RANDOM_CLASS, multiclass: 'n' },
    fallback: { class: first.name, multiclass: tidy.length > 1 ? 'y' : 'n' },
    randomRows: tidy.some((row) => isRandomClass(row.name)),
  };
}
