/**
 * The two buff blocks: inherent/level-up stat trackers, and the optional custom-buff set.
 *
 * They share a module because they are the same kind of thing — buff items cloned from a template
 * bundle and then parameterised from the payload — and neither is read back by anything later. Both
 * are leaves.
 */
import { appendJsonToTemplate } from './items.js';
import { readCustomBuffsFlag } from '../shared/storage.js';
import { deriveBuffTag } from '../shared/buff-tag.js';
import { professionEntries, professionSubSkillId } from './professions.js';
import { skillsDict } from '../shared/skills-dict.js';
import { log } from '../shared/log.js';

/**
 * One stat-tracker buff item, built from the `inherents` template and named for what it tracks.
 *
 * Called twice, for the two different sources of permanent ability-score increases: the level-up
 * bumps and the inherent bonuses. Both come from the SAME template, which is what makes the
 * re-identification below matter.
 */
function addStatBuff(ctx, templateName, stats, label) {
  // Deep copy to avoid mutation of shared state -- the loader hands every generation in the session
  // the same parsed objects.
  const data = structuredClone(ctx.templates[templateName]);

  // Turns data -> array if it isn't already
  let wrappedData = Array.isArray(data) ? data : [data];

  wrappedData = changeStatBuff(ctx, wrappedData, stats, label);
  log.debug("this is the wrapped data", wrappedData);

  appendJsonToTemplate(wrappedData, ctx.exportTemplate, label);
}

function changeStatBuff(ctx, dataArray, stats, label) {
  // loops through each stat in the relevant stat array and assigns the value to the corresponding stat in the dataArray
  for (const item of dataArray) {
    item.name = label;
    item._id = ctx.newId('statBuff', [label, item]); // Generate a unique ID for each item

    // The template's ActiveEffect carries its OWN baked-in name and origin, and re-identifying the
    // item above does not reach them. Both stat buffs come from the same template, so without this
    // the character ends up with two tracker effects both labelled "Inherent" -- and every effect's
    // origin points at an item _id that no longer exists, because the line above just replaced it.
    for (const effect of item.effects ?? []) {
      effect.name = label;
      effect.origin = `.Item.${item._id}`;
    }

    if (!item.system?.changes) continue;

    for (const change of item.system.changes) {
      const target = change.target;
      if (stats.hasOwnProperty(target)) {
        change.formula = stats[target].toString();
      }
    }
  }
  return dataArray;
}

/** Both stat trackers, in the order they have always been appended. */
export function addStatBuffs(ctx) {
  addStatBuff(ctx, 'inherents', ctx.characterData.level_up_stats, 'level_up_stats');
  addStatBuff(ctx, 'inherents', ctx.characterData.inherents, 'Inherents');
}

/** A blank character: the backend sent `slots` (build/slots.js) and nothing chosen. */
const isBlankSheet = (characterData) => Array.isArray(characterData?.slots) && characterData.slots.length > 0;

/**
 * Fill the permanent Professions buff: one bonus line per profession, aimed at that profession's
 * subskill, worth the ranks it bought from the profession pool. The description lists them, with
 * each one's cap and any ordinary ranks Always Improving added on the skill itself.
 *
 * A blank character's entries are empty placeholders: the lines are there at +0 with the subskills
 * they point at, so filling in a profession is typing a number.
 */
function fillProfessionsBuff(ctx, buff, entries) {
  buff.system.changes = entries.map((entry, index) => ({
    _id: ctx.newChangeId(['profession', index, entry.name]),
    formula: String(entry.buffRanks),
    operator: 'add',
    priority: 0,
    target: `skill.pro.${professionSubSkillId(index)}`,
    type: 'untyped',
  }));
  const lines = entries.map((entry) => {
    const cap = entry.cap ? ` (cap ${entry.cap})` : '';
    const ordinary = entry.skillRanks ? `, plus ${entry.skillRanks} ordinary skill rank${entry.skillRanks === 1 ? '' : 's'} from Always Improving` : '';
    return `<p>${entry.name}: ${entry.buffRanks} rank${entry.buffRanks === 1 ? '' : 's'}${cap}${ordinary}</p>`;
  });
  if (entries.some((entry) => entry.placeholder)) {
    lines.push('<p><em>Profession ranks are not skill ranks. Set each line above to the ranks you put in that profession: one profession can reach 15 (with True Calling), the rest 10. Rename the matching Profession skill to your profession.</em></p>');
  }
  buff.system.description = buff.system.description || {};
  buff.system.description.value = lines.join('');
}

/**
 * The three buffs a character's professions live on. They travel together: every character with
 * professions gets all three, whether or not the rest of the custom set was asked for.
 */
const PROFESSION_BUFFS = new Set(['Professions', 'Associate Skills', 'Skill Synergies']);

/**
 * The pf1 id of an associate skill as the backend names it ("Knowledge (local)" -> "klo"), or null.
 *
 * Null for a name the skill table does not have, and for Profession itself: a profession is not its
 * own associate skill (an older backend could roll it as one), and `skill.pro` is the container the
 * profession subskills hang from, not something to add half a profession to.
 */
function associateSkillId(name) {
  const key = String(name ?? '').toLowerCase().replace(/[()]/g, ' ').replace(/\s+/g, ' ').trim();
  const id = skillsDict[key];
  return id && id !== 'pro' ? id : null;
}

/**
 * A profession's ranks for everything a rank threshold or a rank count reads: the pool ranks on
 * the Professions buff PLUS the ordinary ranks Always Improving put on the skill. The backend
 * counts a profession the same way (`profession_ranks[].ranks` is that total, and is what unlocks
 * its associate skills).
 */
const professionRanks = (entry) => entry.buffRanks + entry.skillRanks;

/** What an associate skill gets from a profession: half the profession's ranks, rounded down. */
const associateBonus = (entry) => Math.floor(professionRanks(entry) / 2);

/**
 * Each associate skill once, in the order the professions first name it, with the best bonus any
 * of the character's professions gives it: `[{ id, name, bonus }]`.
 */
function associateSkillLines(entries) {
  const bySkill = new Map();
  for (const entry of entries) {
    for (const name of entry.associateSkills ?? []) {
      const id = associateSkillId(name);
      if (!id) continue;
      const known = bySkill.get(id);
      if (known) known.bonus = Math.max(known.bonus, associateBonus(entry));
      else bySkill.set(id, { id, name, bonus: associateBonus(entry) });
    }
  }
  return [...bySkill.values()];
}

/**
 * Fill the permanent Associate Skills buff: the table of which skills each profession has opened
 * up, and one bonus line per skill.
 *
 * The house rule lets a character roll an associate skill with the profession instead, or add
 * HALF the profession's ranks to the skill when the skill is the better of the two. The line is
 * that half. A skill two professions share takes the better half, not both: two professions
 * overlapping is a synergy, and Skill Synergies is where that is written down.
 *
 * A blank character has professions but no skills chosen for them, so each profession gets one
 * line at +0 with no target -- the row pf1's own "add change" button makes -- for the player to
 * aim at a skill.
 */
function fillAssociateSkillsBuff(ctx, buff, entries) {
  const skills = associateSkillLines(entries);
  const change = (key, formula, target) => ({
    _id: ctx.newChangeId(['associate', ...key]), formula: String(formula), operator: 'add', priority: 0, target, type: 'untyped',
  });
  buff.system.changes = [
    ...skills.map((skill) => change([skill.id], skill.bonus, `skill.${skill.id}`)),
    ...entries.filter((entry) => entry.placeholder).map((entry, index) => change(['blank', index, entry.name], 0, '')),
  ];

  const rows = entries.map((entry) => {
    const listed = (entry.associateSkills ?? []).filter(associateSkillId)
      .map((name) => `${name} +${associateBonus(entry)}`);
    return `<tr><td>${entry.name}</td><td>${professionRanks(entry)}</td><td>${listed.join(', ') || '&mdash;'}</td></tr>`;
  });
  const notes = ['<p><em>A profession opens up an associate skill at 1, 4, 7, 10 and 15 ranks. Roll the profession in place of the skill, or add half the profession\'s ranks (rounded down) to the skill, whichever is better; the lines on this buff are that half. A skill two professions share takes the better half, not both.</em></p>'];
  if (entries.some((entry) => entry.placeholder)) {
    notes.push('<p><em>Each line above is an empty one: point it at the associate skill you chose and set it to half that profession\'s ranks.</em></p>');
  }
  buff.system.description = buff.system.description || {};
  buff.system.description.value = entries.length
    ? `<table><thead><tr><th>Profession</th><th>Ranks</th><th>Associate skills</th></tr></thead><tbody>${rows.join('')}</tbody></table>${notes.join('')}`
    : '';
}

/**
 * Fill the permanent Skill Synergies buff with every line a synergy could land on, all at +0.
 *
 * No synergy is assumed (ruled 2026-12-07): whether two professions help each other is the table's
 * call, so the generator writes the lines and leaves the numbers. A synergy between two
 * professions is a trait bonus to each, so there is a trait line per profession; professions that
 * share an associate skill add to that skill, so there is a line per associate skill too.
 */
function fillSkillSynergiesBuff(ctx, buff, entries) {
  const line = (key, target, type) => ({
    _id: ctx.newChangeId(['synergy', ...key]), formula: '0', operator: 'add', priority: 0, target, type,
  });
  buff.system.changes = [
    ...entries.map((entry, index) => line(['profession', index, entry.name], `skill.pro.${professionSubSkillId(index)}`, 'trait')),
    ...associateSkillLines(entries).map((skill) => line(['skill', skill.id], `skill.${skill.id}`, 'untyped')),
  ];
  buff.system.description = buff.system.description || {};
  buff.system.description.value = entries.length
    ? '<p><em>No synergy bonus is assumed: every line is +0. When the GM rules that two of your professions (5 or more ranks each) work together, set both professions\' lines to the +1 or +2 trait bonus; when two professions share an associate skill, set that skill\'s line to +1.</em></p>'
    : '';
}

/** The example team buffs a blank character gets, tagged for its (placeholder) name. */
function teamExampleBuffs(ctx) {
  const tag = deriveBuffTag(ctx.characterData.character_full_name);
  const templates = Array.isArray(ctx.templates.teamBuffs) ? ctx.templates.teamBuffs : [];
  return structuredClone(templates).map((buff) => {
    buff.name = `${buff.name} (${tag})`;
    buff._id = ctx.newId('teamBuff', buff.name);
    for (const change of buff.system?.changes ?? []) change._id = ctx.newChangeId([buff.name, change.target]);
    return buff;
  });
}

/**
 * The house custom-buff set, and the profession buffs every character with professions needs.
 *
 * Three cases:
 *
 *   - THE WHOLE SET, when the player asked for it in the generator dialog (opt-in; `button.js`
 *     records the choice and this reads it back through the named storage accessor) -- and ALWAYS
 *     on a blank character, whatever the dialog says: a hand-built sheet is exactly where the
 *     baseline buffs are wanted, with both skill-ranks buffs kept (there is no highest mental stat
 *     yet to choose between them) and the example team buff added.
 *   - THE PROFESSION BUFFS ALONE (`PROFESSION_BUFFS`: Professions, Associate Skills, Skill
 *     Synergies), when the set was not asked for but the character has professions. They are not
 *     optional there: they are where the profession ranks and what follows from them live.
 *   - NOTHING, otherwise.
 *
 * Two of the golden fixtures run with the set on, so both branches stay covered.
 */
export function addCustomBuffs(ctx) {
  const blank = isBlankSheet(ctx.characterData);
  const wholeSet = blank || readCustomBuffsFlag().toLowerCase() === 'y';
  const professionList = professionEntries(ctx.characterData);
  if (!wholeSet && !professionList.length) return;

  const characterData = ctx.characterData;
  const buffs = structuredClone(ctx.templates.customBuffs);
  if (!Array.isArray(buffs)) { console.warn('custom_buffs.json missing or not an array'); return; }

  // Buffs that start active (the "X" set). Combat buffs + the acrobatics reference stay inactive.
  const ACTIVE = new Set([...PROFESSION_BUFFS, 'Acrobatics Speed']);

  // Highest mental ability decides which skill-ranks buff to keep (Int highest -> neither;
  // ties -> Int > Wis > Cha). Prefer the backend's initiation_stat export — the same FINAL-score
  // calculation (base + inherents + level-ups) that drives the pf1-pow initiating stat — and
  // fall back to comparing raw scores for an un-redeployed backend.
  let mentalBuff = null;
  const exportedMental = String(characterData.initiation_stat || '').toLowerCase();
  if (['int', 'wis', 'cha'].includes(exportedMental)) {
    if (exportedMental === 'wis') mentalBuff = 'Skill Ranks Based on Wisdom';
    else if (exportedMental === 'cha') mentalBuff = 'Skill Ranks Based on Charisma';
  } else {
    const wis = Number(characterData.wis) || 0;
    const cha = Number(characterData.cha) || 0;
    const intel = Number(characterData.int) || 0;
    if (wis >= cha && wis > intel) mentalBuff = 'Skill Ranks Based on Wisdom';
    else if (cha > wis && cha > intel) mentalBuff = 'Skill Ranks Based on Charisma';
  }

  // Flat acrobatics number for the active buff: floor(land_speed/10 - 3) * 4
  const landSpeed = Number(characterData.land_speed) || 30;
  const acroFlat = Math.floor(landSpeed / 10 - 3) * 4;

  const result = [];
  for (const buff of buffs) {
    if (!wholeSet && !PROFESSION_BUFFS.has(buff.name)) continue;
    // keep only the selected mental-ranks buff -- except on a blank sheet, which has no scores to
    // choose by and keeps both, switched off, for the player to pick.
    if (buff.name === 'Skill Ranks Based on Wisdom' || buff.name === 'Skill Ranks Based on Charisma') {
      if (!blank && buff.name !== mentalBuff) continue;
    }
    buff.system = buff.system || {};
    buff.system.active = ACTIVE.has(buff.name) || (!blank && buff.name === mentalBuff);

    if (buff.name === 'Professions') fillProfessionsBuff(ctx, buff, professionList);
    if (buff.name === 'Associate Skills') fillAssociateSkillsBuff(ctx, buff, professionList);
    if (buff.name === 'Skill Synergies') fillSkillSynergiesBuff(ctx, buff, professionList);
    if (buff.name === 'Acrobatics Speed' && Array.isArray(buff.system.changes) && buff.system.changes[0]) {
      buff.system.changes[0].formula = String(acroFlat);
    }
    result.push(buff);
  }

  if (blank) result.push(...teamExampleBuffs(ctx));

  appendJsonToTemplate(result, ctx.exportTemplate, 'CustomBuffs');
  log.debug(`Added ${result.length} custom buffs (mental=${mentalBuff}, acroFlat=${acroFlat}).`);
}
