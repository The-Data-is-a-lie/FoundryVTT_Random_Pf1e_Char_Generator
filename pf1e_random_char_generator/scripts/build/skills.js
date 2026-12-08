/**
 * Skills — rank assignment onto the pf1 skill block.
 *
 * The backend names skills its own way and hands over a flat `skill_ranks` map; this renames them to
 * pf1 ids (`skillsDict`, in shared/skills-dict.js — see that file for why the table is load-bearing)
 * and writes the ranks into a copy of the base skill block, which becomes `system.skills`.
 *
 * Two things in here look like accidents and are not:
 *
 *   - **The template is cloned before use.** `createUpdatedSkills` writes this character's ranks and
 *     subskills straight into the skill entries it is handed, so without the clone the next character
 *     built in the same Foundry session starts from these ranks. That is exactly what the harness's
 *     cross-payload fixture exists to catch.
 *   - **Craft / Perform / Profession are CONTAINER skills.** Their ranks live under `.subSkills`,
 *     never on the container's own `rank`, and professions run on a homebrew rank pool the backend
 *     has already distributed — this stage assigns what it is given and must not redistribute it.
 *   - **A Profession subskill carries almost no ranks.** The pool's ranks are not skill ranks; they
 *     ride the permanent Professions buff (build/buffs.js). The subskill holds only the ordinary
 *     ranks Always Improving adds, and is usable untrained so it can be rolled at 0. See
 *     build/professions.js, which all three profession stages read.
 *
 * `overwriteData` used to be here as its own function, reading back what `createUpdatedSkills` had
 * just written out to `localStorage`. Prep reduced the round trip to a one-line assignment, and that
 * line is now inlined at the bottom of this stage rather than kept as a function that only forwards.
 */
import { skillsDict } from '../shared/skills-dict.js';
import { professionEntries, professionSubSkillId } from './professions.js';
import { log } from '../shared/log.js';

async function convertSkillNames(characterData, skillsDict) {
  // The backend sends skill_ranks as a JSON string; parse it if it hasn't been already.
  const characterDataParsed = typeof characterData === 'string' ? JSON.parse(characterData) : characterData;

  // Change skill_rank names -> foundry names
  const newCharacterData = {};

  for (const skill in characterDataParsed) {
    // Check if the skill name exists in the skillsDict
    if (skillsDict[skill]) {
      // Map the original skill name to the new name from the dictionary
      newCharacterData[skillsDict[skill]] = characterDataParsed[skill];
    } else {
      // If the skill isn't in the dictionary, keep the original name
      newCharacterData[skill] = characterDataParsed[skill];
    }
  }

  return newCharacterData;
}

async function createUpdatedSkills(updatedCharacterData, baseSkillPathData, professions, craftType) {
  // Craft/Perform/Profession are pf1e "container" skills: their ranks must live under
  // .subSkills (e.g. crf.subSkills.crf1.rank), not on the container's own rank.
  const CONTAINERS = { crf: "Craft", prf: "Perform", pro: "Profession" };

  for (let skill in updatedCharacterData) {
    const rank = updatedCharacterData[skill];
    const parent = baseSkillPathData[skill];
    if (!parent) {
      // Unmapped skill -> its ranks would vanish off the sheet. Shout, don't swallow.
      if (rank > 0) console.warn(`pf1e_random_char_generator: dropping ${rank} rank(s) in unmapped skill "${skill}"`);
      continue;
    }

    if (CONTAINERS[skill]) {
      parent.rank = 0; // ranks live on the subskill, not the container

      if (skill === "pro" && professions.length) {
        // The professions name the Profession subskills; they are written below, once, whether or
        // not the payload carried a `profession` skill rank at all.
      } else if (rank > 0) {
        parent.subSkills = parent.subSkills || {};
        // Craft shows its specialization ("Craft: Pottery"); fall back to "Craft" when the
        // backend hasn't been redeployed with craft_type. Perform stays "Perform".
        let name = CONTAINERS[skill];
        if (skill === "crf") name = craftType ? ("Craft: " + craftType) : "Craft";
        parent.subSkills[skill + "1"] = {
          name,
          ability: parent.ability,
          rt: parent.rt,
          acp: parent.acp,
          rank
        };
      }
    } else {
      parent.rank = rank; // normal flat skills: unchanged behavior
    }
  }

  // One subskill per profession ("Profession: <name>"). Its rank is ONLY the ordinary skill ranks
  // Always Improving put there -- the profession pool's ranks are on the Professions buff, aimed
  // at this same subskill id (build/buffs.js). `rt: false` because pf1 will not roll a
  // trained-only skill at 0 ranks, and most professions sit at exactly 0 here. This used to carry
  // the pool's ranks as skill ranks, which made them read as bought with skill points.
  //
  // Outside the loop above on purpose: that loop walks the payload's `skill_ranks`, and a blank
  // character's is empty -- its empty professions would never be reached from in there.
  const profession = baseSkillPathData.pro;
  if (profession && professions.length) {
    profession.rank = 0; // ranks live on the subskill, not the container
    profession.subSkills = profession.subSkills || {};
    professions.forEach((entry, index) => {
      profession.subSkills[professionSubSkillId(index)] = {
        name: "Profession: " + entry.name,
        ability: profession.ability,
        rt: false,
        acp: profession.acp,
        rank: entry.skillRanks
      };
    });
  }

  return baseSkillPathData;
}

export async function addSkills(ctx) {
  const characterData = ctx.characterData;
  // Load the collected skills into an accessible object
  try {
    const updatedCharacterData = await convertSkillNames(characterData.skill_ranks, skillsDict);
    // The character's professions (or a blank sheet's empty ones), each with its two kinds of rank.
    const professions = professionEntries(characterData);
    // Clone: createUpdatedSkills() writes this character's ranks and subSkills straight into the
    // template's skill entries, so the next character would start from these ranks instead of 0.
    const baseSkillTemplate = structuredClone(ctx.templates.baseSkill);
    // Now we have a JSON object with the proper names and ranks -> need to update the skills
    const collectedSkills = await createUpdatedSkills(
      updatedCharacterData, baseSkillTemplate, professions, characterData.craft_type);
    ctx.exportTemplate.system.skills = collectedSkills;
  } catch (error) {
    console.error("Error in skills processing:", error);
    log.debug("characterData.skill_ranks:", characterData.skill_ranks);
    log.debug("skillsDict:", skillsDict);
    log.debug("baseSkill template:", ctx.templates.baseSkill);
  }
}
