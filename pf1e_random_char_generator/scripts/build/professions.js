/**
 * Professions, read once: what the payload says about a character's vocations, in the one shape
 * the three stages that draw them need.
 *
 * WHERE A PROFESSION'S RANKS LIVE (ruled 2026-11-17). A profession's ranks come from the house
 * profession pool, not from the skill-point budget, so they are NOT skill ranks and must not sit in
 * the Skills list where they read as bought. They ride the permanent `Professions` buff instead:
 * one bonus line per profession, aimed at that profession's own subskill (build/buffs.js). The
 * subskill keeps only the ORDINARY ranks the Always Improving feat lets a character add to its one
 * True Calling profession (build/skills.js), and is marked usable untrained so a profession with
 * no ordinary ranks can still be rolled.
 *
 * Three readers, one list, so the subskill a buff line targets is always the subskill that exists:
 *
 *   build/skills.js   one `Profession: <name>` subskill per entry  (`professionSubSkillId`)
 *   build/buffs.js    one bonus line per entry on the Professions buff
 *   build/feats.js    the profession FEATS, filed under the Professions divider (`professionFeats`)
 *
 * Pure: the payload in, plain objects out.
 */

/** The Feats-tab divider professions sit under. One spelling, because two would draw two. */
export const PROFESSIONS_DIVIDER = '__________________________ Professions _____________________';
export const PROFESSIONS_DIVIDER_SORT = 3900;
/** The slot section a blank character's empty professions arrive in (`utils/class_func/blank.py`). */
export const PROFESSION_SLOT_SECTION = 'professions';

const text = (value) => (value === null || value === undefined ? '' : String(value).trim());
const whole = (value) => {
  const number = Number(value);
  return Number.isFinite(number) && number > 0 ? Math.floor(number) : 0;
};

/** A payload field that may arrive as a JSON string (older backends) or as the value itself. */
function parsed(value) {
  if (typeof value !== 'string') return value;
  try { return JSON.parse(value); } catch (error) { return value ? [value] : []; }
}

/** The pf1 subskill id of the profession at `index`: "pro1", "pro2", ... */
export const professionSubSkillId = (index) => `pro${index + 1}`;

/**
 * The character's professions, in payload order.
 *
 * @returns {Array<{name: string, buffRanks: number, skillRanks: number, cap: number|null, placeholder: boolean, associateSkills: string[]}>}
 *   `buffRanks` go on the Professions buff, `skillRanks` on the subskill itself. A backend from
 *   before the split sends only a total `ranks`; all of it is read as buff ranks, which is where a
 *   profession's ranks belong. A BLANK character has no professions and a few empty `professions`
 *   slots instead: each becomes a placeholder entry with nothing in it, so the sheet shows where
 *   the ranks go.
 *
 *   `associateSkills` are the skills the profession has unlocked (one at ranks 1, 4, 7, 10 and
 *   15), spelled as the backend spells them. They are tabulated on the Associate Skills buff
 *   (build/buffs.js); a payload that does not send them, and a placeholder, has none.
 */
export function professionEntries(characterData) {
  const names = parsed(characterData?.professions);
  const rows = parsed(characterData?.profession_ranks);
  if (Array.isArray(names) && names.length) {
    return names.map((name, index) => {
      const row = Array.isArray(rows) && rows[index] && typeof rows[index] === 'object' ? rows[index] : null;
      const split = row && row.buff_ranks !== undefined;
      return {
        name: text(name),
        buffRanks: whole(split ? row.buff_ranks : row?.ranks),
        skillRanks: split ? whole(row.skill_ranks) : 0,
        cap: row && Number.isFinite(Number(row.cap)) ? Number(row.cap) : null,
        placeholder: false,
        associateSkills: associateSkillsOf(row),
      };
    });
  }
  const slots = Array.isArray(characterData?.slots) ? characterData.slots : [];
  return slots
    .filter((row) => row && typeof row === 'object' && row.section === PROFESSION_SLOT_SECTION && row.label)
    .map((row) => ({
      name: text(row.label), buffRanks: 0, skillRanks: 0, cap: null, placeholder: true, associateSkills: [],
    }));
}

/** A `profession_ranks` row's associate skills: trimmed names, blanks dropped, [] when unsent. */
function associateSkillsOf(row) {
  const skills = parsed(row?.associate_skills);
  return Array.isArray(skills) ? skills.map(text).filter(Boolean) : [];
}

/**
 * The profession feats to file under the Professions divider: `[{ name, description }]`.
 *
 * They cost a general feat slot but are part of the character's vocation, so they are listed with
 * the professions and tagged "(Profession N)". A backend from before that ruling ALSO lists them in
 * the general `feats`, where the feats stage has already drawn them; any feat it drew there is
 * skipped here, so an old backend shows them once (in the old place) rather than twice.
 */
export function professionFeats(characterData) {
  const names = parsed(characterData?.profession_feats);
  if (!Array.isArray(names) || !names.length) return [];
  const general = new Set((Array.isArray(characterData?.feats) ? characterData.feats : [])
    .flat(Infinity).map((name) => text(name).toLowerCase()));
  const described = characterData?.profession_feat_desc;
  const descriptions = described && typeof described === 'object' ? described : {};
  return names
    .map(text)
    .filter((name) => name && !general.has(name.toLowerCase()))
    .map((name) => ({ name, description: text(descriptions[name]) }));
}
