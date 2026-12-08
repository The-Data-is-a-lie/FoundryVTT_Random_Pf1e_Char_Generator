/**
 * The Death HP Pool's maximum: how far below 0 hit points a character can go before it dies.
 *
 * THE RULE (ruled with Daniel 2026-12-07, from Siegmeyer's playtest note). The pool has a BASE
 * every character gets, and EXTENDERS a character gets only if it has the thing that grants them:
 *
 *   base                     the Constitution score (plain PF1e: dead at negative Constitution)
 *   Mythic (Hard to Kill)    the Constitution score a second time ("negative Constitution x 2")
 *   Greater Diehard          the character's Hit Dice, and with it the hit points of its Toughness
 *                            feats -- Toughness alone adds nothing to this pool
 *
 * The tracker used to carry one formula for everybody, `2*Con + 4*HD`: the total for a character
 * with every extender at once, so a 1st-level commoner had a mythic hero's pool. Its description
 * claimed a third number ("level + 3*HD + 2*Con"). Both are built here now, from one list, so the
 * text beside the formula is a reading of the formula.
 *
 * The maximum is fixed when the sheet is BUILT, from the feats and the mythic tier in the payload.
 * A feat added in Foundry afterwards does not change it -- pf1 has no way for one item's formula
 * to ask whether another item is on the sheet -- which is why the description lists every extender
 * and what it adds: that is the line a player types in by hand.
 *
 * Trauma Survivor (a luck trait) also extends the pool. It stays with `addHouseFeatures`, which
 * appends its bonus to whatever this returns: the trait's number comes from the luck payload, not
 * from anything read here.
 *
 * Pure: the payload in, strings out.
 */

const CON = '@abilities.con.total';
const HD = '@attributes.hd.total';
/** Toughness's own hit points, as the feat words them: 3, or one per Hit Die past the third. */
const TOUGHNESS_HP = `max(3, ${HD})`;

/** What every character has: dead at negative Constitution score. */
export const DEATH_HP_BASE = CON;

/**
 * Every payload list a feat can arrive in. A feat's source decides which list it is filed under
 * (a class bonus feat, a story feat, a trainer's feat), never what the feat does.
 */
const FEAT_LISTS = ['feats', 'class_feats', 'story_feats', 'flaw_feats', 'flavor_feats',
  'teamwork_feats', 'bloodline_feats', 'trainer_feats'];

/** A payload field that may arrive as a JSON string (older backends) or as the value itself. */
function parsed(value) {
  if (typeof value !== 'string') return value;
  try { return JSON.parse(value); } catch (error) { return value ? [value] : []; }
}

/**
 * The character's feats as `{ name, mythic }`, the name lower-cased with any trailing
 * parenthesis taken off: "Toughness (Mythic)" is `{ name: 'toughness', mythic: true }`.
 */
function featsHeld(characterData) {
  const held = [];
  for (const key of FEAT_LISTS) {
    const list = parsed(characterData?.[key]);
    if (!Array.isArray(list)) continue;
    for (const entry of list) {
      if (typeof entry !== 'string') continue;
      const tags = [...entry.matchAll(/\(([^)]*)\)/g)].map((match) => match[1].trim().toLowerCase());
      held.push({
        name: entry.replace(/\s*\([^)]*\)/g, '').trim().toLowerCase(),
        mythic: tags.includes('mythic'),
      });
    }
  }
  return held;
}

/**
 * The extenders, in the order they are added and listed. `applies` reads the payload; `formula`
 * is the term it adds; `adds` is the same thing in words, for the description.
 */
const EXTENDERS = [
  {
    name: 'Mythic (Hard to Kill)',
    adds: 'the Constitution score a second time',
    applies: (characterData) => Number(characterData?.mythic?.tier) > 0,
    formula: () => CON,
  },
  {
    name: 'Greater Diehard',
    adds: 'total Hit Dice',
    applies: (characterData, feats) => feats.some((feat) => feat.name === 'greater diehard'),
    formula: () => HD,
  },
  {
    name: 'Toughness',
    adds: 'the feat\'s hit points (3, or one per Hit Die; twice that for Mythic Toughness)'
      + ' -- only with Greater Diehard',
    applies: (characterData, feats) => feats.some((feat) => feat.name === 'greater diehard')
      && feats.some((feat) => feat.name === 'toughness'),
    formula: (characterData, feats) =>
      (feats.some((feat) => feat.name === 'toughness' && feat.mythic)
        ? `2 * ${TOUGHNESS_HP}` : TOUGHNESS_HP),
  },
  {
    name: 'Improved Toughness',
    adds: 'one more hit point per Hit Die -- only with Greater Diehard',
    applies: (characterData, feats) => feats.some((feat) => feat.name === 'greater diehard')
      && feats.some((feat) => feat.name === 'improved toughness'),
    formula: () => HD,
  },
];

/**
 * The extenders this character has, in order.
 *
 * @returns {Array<{name: string, adds: string, formula: string}>}
 */
export function deathHpExtenders(characterData) {
  const feats = featsHeld(characterData);
  return EXTENDERS
    .filter((extender) => extender.applies(characterData, feats))
    .map((extender) => ({
      name: extender.name,
      adds: extender.adds,
      formula: extender.formula(characterData, feats),
    }));
}

/** The pool's `maxFormula`: the base, then each extender the character has. */
export function deathHpFormula(characterData) {
  return [DEATH_HP_BASE, ...deathHpExtenders(characterData).map((extender) => extender.formula)]
    .join(' + ');
}

/**
 * The tracker's description: the base and every extender there is, the ones this character has
 * marked "(applied)". A sheet with none applied -- a blank character, a companion, the template
 * file itself -- reads as the list of what can be added by hand.
 */
export function deathHpDescription(characterData) {
  const applied = new Set(deathHpExtenders(characterData).map((extender) => extender.name));
  const rows = EXTENDERS.map((extender) =>
    `<li><strong>${extender.name}</strong>${applied.has(extender.name) ? ' (applied)' : ''}: `
    + `+ ${extender.adds}</li>`);
  return '<p>How far below 0 hit points this character can go before it dies.</p>'
    + '<p><strong>Base:</strong> Constitution score.</p>'
    + '<p><strong>Extenders</strong>, added only when the character has them:</p>'
    + `<ul>${rows.join('')}</ul>`
    + '<p>The maximum is set when the sheet is built. If the character gains an extender later, '
    + 'add its line to this item\'s maximum charges formula.</p>';
}
