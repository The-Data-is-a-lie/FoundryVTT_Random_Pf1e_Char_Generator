/**
 * Feats and traits — the Feats tab and the Traits tab, and the homebrew that hangs off them.
 *
 * The largest stage on the map: every feat bucket the backend sends (flavor, flaw, story, general,
 * class bonus, teamwork, bloodline), the homebrew Trainers and Professions, then the creation traits
 * and the mechanical flaws. Feats that the compendium has no row for are SYNTHESIZED rather than
 * dropped — dropping one shifts the positional "(Feat N)" labels of everything after it, so a missing
 * feat would silently mislabel the rest of the list instead of just being absent.
 *
 * **Two stages, not one, and the gap between them is deliberate.** `Feats_n_Traits` used to build the
 * Spheres talents in its own middle: the talent items existed only as a side effect of placing feats
 * (hazard 3 on the strangler-split map). Rather than move that call — which would change the order
 * items are appended in, and the fixtures record that order — the function is split at exactly that
 * boundary. `addFeats` is everything before it, `addTraits` everything after, and the Spheres work
 * happens between the two calls where it always did. Nothing about the sequence changed; it is just
 * no longer hidden inside something that claims to be about feats.
 *
 * `addFeatSeparator` is exported because the Path of War stage lays its own section divider with it.
 *
 * IN THE FOG, DO NOT FIX HERE: `processFeatTrait` hand-aligns three parallel arrays by index — the
 * matched items, their labels, and their feat-tax chains. Any of the three arriving short silently
 * mislabels feats rather than failing.
 */
import {
  appendJsonToTemplate,
  appendFeatDivider,
  synthesizeFeatItem,
  assignSequentialSort,
  assignToFeatSection,
  addingReceivedLocationToName,
  applyBuffData,
  applyFeatBuffOverlay,
} from './items.js';
import { capitalizeFirstLetter, toTitleCase } from '../shared/text.js';
import { PROFESSIONS_DIVIDER, PROFESSIONS_DIVIDER_SORT, professionFeats } from './professions.js';
import { log } from '../shared/log.js';

async function processFeatTrait(ctx, templateName, dataListChooseFrom, dataType, startingSort = 100, label = "level", shouldIncrement = true, startingNumber = 1, step = 1, customLevels = null, labelArray = null, taxDict = null, labelsAreTags = false, sortStep = undefined) {
  try {
    // No `ctx.templates[templateName]` guard any more. Feats and traits come from compendium packs
    // and the loader no longer fetches their JSON at all, so an "is it an array" check on a bundle
    // that is deliberately absent would abort every bucket. The catalog owns source selection now,
    // and a name it cannot resolve falls through to the synthesize branch below exactly as an
    // unmatched name always did.

    // The object, not JSON.stringify(..., null, 2): arguments are evaluated before the call, so a
    // stringify here would still build the string with logging off. See shared/log.js.
    log.debug(`${dataType} list structure`, dataListChooseFrom);

    // Consolidate all data from the nested list
    const allMatchedItems = [];
    const matchedLabels = []; // per-feat labels (e.g. "Fighter 1"), aligned with allMatchedItems
    const matchedTax = []; // per-feat tax chains (granted feats), aligned with allMatchedItems

    for (let idx = 0; idx < dataListChooseFrom.length; idx++) {
      const item = dataListChooseFrom[idx];
      // Logs all data being processed
      log.debug(`Processing ${dataType}:`, item);

      const itemLc = String(item).toLowerCase();
      // Match on the name before the first parenthesis, case-insensitively, skipping mythic entries.
      // That rule and its index now live in build/catalog.js: this used to be a `.find()` over all
      // 8,816 rows of every_feat.json PER FEAT, re-lowercasing every candidate to compare it against
      // one query, nine buckets deep.
      const matchedItem = ctx.catalog.lookup(templateName, item);

      if (matchedItem) {
        // Clone so later name/description edits don't mutate the shared template object.
        const _featItem = structuredClone(matchedItem);
        if (dataType === 'feat') applyFeatBuffOverlay(ctx, _featItem, itemLc);
        allMatchedItems.push(_featItem);
        if (labelArray) matchedLabels.push(labelArray[idx]);
        matchedTax.push(taxDict && taxDict[item] ? taxDict[item] : null);
      } else if (dataType === 'feat') {
        // Feat absent from every_feat.json (incomplete compendium export, homebrew style chains,
        // Martial Training, etc.): SYNTHESIZE the row instead of dropping it. Dropping a feat shifts
        // the positional "(Feat N)" labels and makes the sheet look short -- the backend already
        // guarantees the right COUNT, so every feat must render. Use the backend-supplied description
        // when present (ctx.homebrewFeatDescs, now populated for every placed feat), else a bare row.
        const hb = ctx.homebrewFeatDescs[itemLc];
        const _synthFeat = synthesizeFeatItem(hb ? hb.name : String(item), hb ? `<p>${hb.desc}</p>` : '');
        applyFeatBuffOverlay(ctx, _synthFeat, itemLc);
         allMatchedItems.push(_synthFeat);
        if (labelArray) matchedLabels.push(labelArray[idx]);
        matchedTax.push(taxDict && taxDict[item] ? taxDict[item] : null);
      } else {
        console.warn(`${dataType} "${item}" not found.`);
      }
    }

    if (allMatchedItems.length > 0) {
      // 🔥 Apply sort order
      // `sortStep` undefined keeps assignSequentialSort's own default; only a block that has to
      // fit a fixed range (the Trainers, below) passes one.
      assignSequentialSort(allMatchedItems, startingSort, sortStep);
      if (dataType === 'feat') {
      // Add Received location
      addingReceivedLocationToName(allMatchedItems, label, shouldIncrement, startingNumber, step, customLevels, labelArray ? matchedLabels : null, labelsAreTags);
      // Assign Feat subType
      assignToFeatSection(allMatchedItems);
      // Feat tax: bundle granted chain feats onto the primary entry (name + merged description)
      applyFeatTax(ctx, allMatchedItems, templateName, matchedTax);
      }         
      // Assign a unique ID to each item
         

      // Append matched items to the ctx.exportTemplate
      appendJsonToTemplate(allMatchedItems, ctx.exportTemplate, capitalizeFirstLetter(dataType));

    } else {
      console.error(`No matching ${dataType}s were found in the list.`);
    }
  } catch (error) {
    console.error(`Error reading or processing the ${dataType} Section:`, error);
  }
}

/**
 * How the position-numbered feat rows are tagged: "(Level 1)", "(Level 3)", "(Story Feat 5)",
 * "(Flaw 2)", "(Flavor 1)". Each entry is the label and the count `addingReceivedLocationToName`
 * walks -- a start and a step, or an explicit ladder of numbers.
 *
 * One table because two paths number these rows and must agree: `addFeats` below, for a generated
 * character's feats, and build/slots.js, for a blank character's empty slots. A blank sheet is a
 * generated one with the names rubbed out, so its "(Level 5)" has to be the row a generated
 * character's fifth-level feat would be in.
 *
 * A LEVEL FEAT READS "(Level N)" (ruled 2026-12-07, from the table: "this should be (Level 1)
 * (Level 3) (Level 5) (Level 7)"). It read "(Feat N)", which says nothing a feat row does not
 * already say; the number is the level the feat is gained at. The backend sends the same word in
 * `feat_labels`, and this table is what an older backend's rows fall back to.
 */
export const FEAT_ROW_NUMBERING = Object.freeze({
  flavor_feats: { label: 'Flavor', start: 1, step: 1, levels: null },
  flaw_feats:   { label: 'Flaw', start: 1, step: 1, levels: null },
  story_feats:  { label: 'Story Feat', start: 1, step: 5,
                  levels: [1,5,10,15,20,25,30,35,40,45,50,55,60,65,70,75,80,85,90,95,100] },
  // The general feats are counted this way only for a backend that sends no `feat_labels`.
  feats:        { label: 'Level', start: 1, step: 2, levels: null },
});

/**
 * The Trainers block's sort range: its heading, its first row, and where it must END -- which is
 * the Professions heading, the next thing down the Feats tab. One table because the two blocks
 * meet at `end`, and the bug this replaces was exactly that they were two unrelated literals.
 * `end` is the Professions heading's own sort (build/professions.js), not a copy of it.
 *
 * The range cannot simply be moved or widened: Path of War starts at 4000 and Psionics at 4200.
 */
export const TRAINER_ROWS = Object.freeze({ heading: 3600, first: 3610, end: PROFESSIONS_DIVIDER_SORT });

/**
 * The sort step that keeps `rowCount` trainer rows inside `TRAINER_ROWS`.
 *
 * Rows used to step by a fixed 10, which fits 29. A high-level or mythic character has more --
 * the backend allows `1 + level // 3 + mythic rank` trainers, plus the Path of War and Spheres
 * mentors -- and its 30th row onwards sorted past the Professions heading, so "(Trainer 12)" was
 * listed as a profession. The step now shrinks as the block grows; up to 29 rows it is still 10,
 * so every sheet that was right before is byte-for-byte unchanged.
 */
export function trainerSortStep(rowCount) {
  const lastSlot = TRAINER_ROWS.end - 1 - TRAINER_ROWS.first;   // the last row may sit at end - 1
  if (rowCount <= 1) return 10;
  return Math.max(1, Math.min(10, Math.floor(lastSlot / (rowCount - 1))));
}

// --- adding Feat separators --- //
export async function addFeatSeparator(ctx, templateName, dataType, startingSort = 0) {
  try {
    // Clone: assignSequentialSort() stamps .sort onto these objects and they are then appended to
    // the sheet by reference, so the separator templates would accumulate the last run's sorts.
    const data = structuredClone(ctx.templates[templateName]);
    const wrappedData = Array.isArray(data) ? data : [data];

    // 🔥 Apply sort
    assignSequentialSort(wrappedData, startingSort);

    appendJsonToTemplate(wrappedData, ctx.exportTemplate, capitalizeFirstLetter(dataType));
    log.debug(`${dataType} data successfully added from ${templateName}`);
  } catch (error) {
    console.error(`Error processing ${dataType} from ${templateName}:`, error);
  }
}

// Feat tax: fold each granted chain feat into its primary entry -- append " > <Feat>" to the name
// (using the compendium's real casing) and merge the granted feat's description into the primary's
// details under a labeled separator. `bundleName` names the template bundle each chain feat is
// resolved from, and the catalog owns the resolving.
function applyFeatTax(ctx, items, bundleName, taxArray) {
  for (let i = 0; i < items.length; i++) {
    const tax = taxArray?.[i];
    if (!Array.isArray(tax) || !tax.length) continue;

    const names = [];
    let desc = items[i].system?.description?.value || "";
    for (const childRaw of tax) {
      const child = String(childRaw);
      // The second full scan of the same array, once per granted chain feat. Same rule, same index.
      const childItem = ctx.catalog.lookup(bundleName, child);
      // Homebrew chain children (style-chain followers, Martial Training partners) aren't in
      // every_feat.json -- resolve display name + description from the backend export instead
      // of falling through to toTitleCase (which would mangle apostrophes, e.g. "Fool'S").
      const hb = !childItem ? ctx.homebrewFeatDescs[child.toLowerCase()] : null;
      const displayName = childItem ? childItem.name.split(' (')[0] : (hb ? hb.name : toTitleCase(child));
      names.push(displayName);
      const childDesc = childItem?.system?.description?.value ?? (hb ? `<p>${hb.desc}</p>` : null);
      if (childDesc) desc += `<hr><p><strong>${displayName}</strong></p>${childDesc}`;
    }

    items[i].name = `${items[i].name} > ${names.join(" > ")}`;
    if (items[i].system?.description) items[i].system.description.value = desc;
  }
}


// Homebrew profession abilities -> feat-section items (subType:"feat", bottom of the Feats tab).
// Each backend item is {name, description, changes[], contextNotes[], uses{}}; passive `changes` are
// mechanically applied, `uses` becomes a charge pool, and the rich HTML body is preserved verbatim
// (Rank 5 / Rank 15 entries bundle several abilities, <hr>-separated, like the reference sheets).
async function processProfessionAbilities(ctx, items, startingSort = 3900) {
  if (!Array.isArray(items) || items.length === 0) return;
  const built = [];
  for (const it of items) {
    const item = synthesizeFeatItem(it.name || "Profession", it.description || "");
    const changes = Array.isArray(it.changes) ? it.changes : [];
    if (changes.length) {
      // Fill the pf1 ChangeModel defaults the backend omits (_id + value), keeping its formula/target.
      item.system.changes = changes.map(ch => Object.assign(
        { formula: "0", target: "", type: "untyped", operator: "add", priority: 0, value: 0 },
        ch, { _id: (ch && ch._id) || ctx.newChangeId(ch) }
      ));
    }
    if (Array.isArray(it.contextNotes) && it.contextNotes.length) item.system.contextNotes = it.contextNotes;
    if (it.uses && typeof it.uses === "object") {
      item.system.uses = Object.assign(
        { value: null, per: "", autoDeductChargesCost: "", maxFormula: "", rechargeFormula: "" }, it.uses);
    }
    built.push(item);
  }
  assignSequentialSort(built, startingSort);
  appendJsonToTemplate(built, ctx.exportTemplate, "Feat");
}

/**
 * Every feat or trait name this stage will ask the catalog for, flattened out of the payload.
 *
 * The catalog resolves a pack-backed family in ONE batch — see `prime` in build/catalog.js — and
 * that only works because nothing here is computed mid-build: every name is already a field on
 * `characterData` before the stage starts.
 *
 * THE TAX CHAINS ARE THE EASY HALF TO MISS. `applyFeatTax` resolves a second wave of names taken
 * from the VALUES of the `*_tax_dict` maps, not from the `*_feats` arrays. Leave them out and the
 * chain feats quietly stop resolving, which shows up as granted feats losing their real names and
 * descriptions rather than as an error.
 */
function namesToResolve(characterData, { arrays, taxDicts = [] }) {
  const names = [];
  for (const field of arrays) {
    const value = characterData?.[field];
    if (Array.isArray(value)) names.push(...value.flat(Infinity));
  }
  for (const field of taxDicts) {
    const dict = characterData?.[field];
    if (!dict || typeof dict !== 'object') continue;
    for (const chain of Object.values(dict)) {
      if (Array.isArray(chain)) names.push(...chain.flat(Infinity));
    }
  }
  return names.filter((n) => typeof n === 'string' && n);
}

const FEAT_ARRAYS = ['flavor_feats', 'flaw_feats', 'story_feats', 'feats', 'teamwork_feats',
                     'class_feats', 'bloodline_feats', 'trainer_feats'];
const FEAT_TAX_DICTS = ['flavor_feat_tax_dict', 'flaw_feat_tax_dict', 'story_feat_tax_dict',
                        'feats_feat_tax_dict', 'class_feat_tax_dict', 'trainer_feat_tax_dict'];

export async function addFeats(ctx) {
  // One batch for the whole stage, before any of it runs. A no-op when everyFeat is JSON-backed.
  await ctx.catalog.prime('everyFeat',
    namesToResolve(ctx.characterData, { arrays: FEAT_ARRAYS, taxDicts: FEAT_TAX_DICTS }));

  // Feats section
  await addFeatSeparator(ctx, 'spaceBackground', 'space_function', 1);
  const { flavor_feats: flavor, flaw_feats: flaw, story_feats: story, feats: general } = FEAT_ROW_NUMBERING;
  await processFeatTrait(ctx, 'everyFeat', ctx.characterData.flavor_feats, 'feat', 200, flavor.label, true, flavor.start, flavor.step, flavor.levels, null, ctx.characterData.flavor_feat_tax_dict);
  await processFeatTrait(ctx, 'everyFeat', ctx.characterData.flaw_feats, 'feat', 250, flaw.label, true, flaw.start, flaw.step, flaw.levels, null, ctx.characterData.flaw_feat_tax_dict);
  await processFeatTrait(ctx, 'everyFeat', ctx.characterData.story_feats, 'feat', 500, story.label, true, story.start, story.step, story.levels, null, ctx.characterData.story_feat_tax_dict);
  await addFeatSeparator(ctx, 'spaceFeats', 'space_function', 1000);
  // ----- Luck: E-Kat Traits, and the feats negative luck paid for ----------------------------- //
  // Both live in the FEATS area (subType 'feat'), matching the hand-built reference sheet -- the
  // divider text and sorts are copied from it so a generated sheet lands in the same place a
  // hand-built one does. Luck Traits are NOT character traits ("may only be purchased with
  // E-Kats"), which is why they are here and not on the Traits tab.
  const _luck = ctx.characterData.luck;
  const _luckTraits = _luck?.traits || [];
  if (_luckTraits.length) {
    const benefits = _luck?.trait_benefits || {};
    await appendFeatDivider(ctx, "__________________________ E-Kat Traits _____________________", -99999);
    // Repeats are real -- Expanded Luck twice is +10 to the cap -- so they are counted and shown as
    // "(x2)" on ONE row rather than as indistinguishable twins.
    const counts = new Map();
    for (const n of _luckTraits) counts.set(n, (counts.get(n) || 0) + 1);
    // The MECHANICS of the negative Luck Traits, from the backend's `trait_changes`. These items are
    // SYNTHESIZED rather than looked up in a compendium, so the changes attach directly here -- no
    // trait_changes.json and no change to the trait pipeline (which never runs the buff overlay).
    //
    // Formulas are live and read `@resources.personalLuck.value`, which only resolves because the
    // Personal Luck pool carries an explicit `tag` (see class-features.js). Pool items ship tag:''
    // and pf1 otherwise derives the key from the item NAME -- which the "(Negative)" prefix changes.
    const _traitChanges = _luck?.trait_changes || {};
    let sort = -98999;
    for (const [name, count] of counts) {
      const label = count > 1 ? `(E-Kat Trait) ${name} (x${count})` : `(E-Kat Trait) ${name}`;
      const item = synthesizeFeatItem(label, benefits[name] ? `<p>${benefits[name]}</p>` : "");
      item.system.subType = 'feat';
      item.sort = sort;
      sort += 100;
      // A repeated trait applies its change once per stack, so the same change is attached `count`
      // times -- but applyBuffData dedupes by target, so stacking would silently collapse to one.
      // None of the eight mechanical traits is repeatable, so this is asserted rather than handled:
      // if a repeatable one ever gains a change, this is where it has to be dealt with.
      applyBuffData(ctx, item, _traitChanges[name]);
      if (count > 1 && (_traitChanges[name]?.changes || []).length) {
        console.warn(`Luck: "${name}" is held x${count} but its change is applied once — `
          + `repeatable traits with changes need explicit stacking.`);
      }
      appendJsonToTemplate([item], ctx.exportTemplate, "Feat");
    }
    log.debug(`Luck: added ${counts.size} E-Kat Trait row(s).`);
  }

  // Feats bought with negative luck, labelled with the running cost: "(-5 Luck) X", "(-10 Luck) Y".
  // The backend picks these and guarantees none is a feat-tax primary or child, so lifting them out
  // of the ordinary list below cannot orphan a chain.
  const _negFeats = _luck?.negative_feats || [];
  const _negNames = new Set(_negFeats.map(e => String(e.name).toLowerCase()));
  // WHERE EACH GENERAL FEAT COMES FROM. A backend with feat source tracing sends `feat_labels`,
  // one per row of `feats`: "Human", "Level 5", "Martial Training 1", "Sphere 2".
  // Those name the row instead of the position count, which numbered every row as a level feat --
  // a 20th-level character showed "(Feat 23)", and a human's racial feat was an anonymous
  // "(Feat 1)". The labels are paired with their feats BEFORE the luck rows are lifted out below,
  // so the two lists cannot slip against each other. An older backend sends none, and the rows
  // are counted by position as they always were.
  const _allFeats = ctx.characterData.feats || [];
  const _allLabels = ctx.characterData.feat_labels;
  const _labelled = Array.isArray(_allLabels) && _allLabels.length > 0 && _allLabels.length === _allFeats.length;
  const _ordinary = _allFeats
    .map((name, index) => ({ name, label: _labelled ? _allLabels[index] : null }))
    .filter(entry => !_negNames.has(String(entry.name).toLowerCase()));
  const _ordinaryFeats = _ordinary.map(entry => entry.name);
  const _ordinaryLabels = _labelled ? _ordinary.map(entry => entry.label) : null;
  if (_negFeats.length) {
    await appendFeatDivider(ctx, "_________________Negative Luck_________________", -97000);
    let sort = -96999;
    for (const entry of _negFeats) {
      const item = synthesizeFeatItem(`(${entry.cumulative} Luck) ${entry.name}`,
        ctx.homebrewFeatDescs[String(entry.name).toLowerCase()]
          ? `<p>${ctx.homebrewFeatDescs[String(entry.name).toLowerCase()].desc}</p>` : "");
      item.system.subType = 'feat';
      item.sort = sort;
      sort += 100;
      appendJsonToTemplate([item], ctx.exportTemplate, "Feat");
    }
    log.debug(`Luck: added ${_negFeats.length} negative-luck feat row(s).`);
  }

  await processFeatTrait(ctx, 'everyFeat', _ordinaryFeats, 'feat', 1500, general.label, true, general.start, general.step, general.levels, _ordinaryLabels, ctx.characterData.feats_feat_tax_dict, true);
  await addFeatSeparator(ctx, 'spaceClassBonusFeats', 'space_function', 2000);
  await processFeatTrait(ctx, 'everyFeat', ctx.characterData.teamwork_feats, 'feat', 2500, "Class Bonus Feat", true, 3, 3, null, ctx.characterData.teamwork_feat_labels);
  await processFeatTrait(ctx, 'everyFeat', ctx.characterData.class_feats, 'feat', 3000, "Class Bonus Feat", true, 1, 2, null, ctx.characterData.class_feat_labels, ctx.characterData.class_feat_tax_dict);
  // Bloodline bonus feats (Sorcerer/Bloodrager), labeled by granting class + level
  // (e.g. "Sorcerer 7: Combat Casting"). Guarded so an un-redeployed backend that doesn't
  // send bloodline_feats simply skips this step instead of erroring.
  if (Array.isArray(ctx.characterData.bloodline_feats) && ctx.characterData.bloodline_feats.length) {
    await processFeatTrait(ctx, 'everyFeat', ctx.characterData.bloodline_feats, 'feat', 3500, "Bloodline Feat", true, 1, 1, null, ctx.characterData.bloodline_feat_labels);
  }
  // Homebrew Trainers -> bottom of the Feats section, rendered as normal feats: one item per taught
  // feat-tax chain, grouped by its "(Trainer N)" label, full compendium text, NO caliber line.
  if (Array.isArray(ctx.characterData.trainer_feats) && ctx.characterData.trainer_feats.length) {
    const trainerFeats = ctx.characterData.trainer_feats;
    await appendFeatDivider(ctx, "__________________________ Trainers _______________________", TRAINER_ROWS.heading);
    await processFeatTrait(ctx, 'everyFeat', trainerFeats, 'feat', TRAINER_ROWS.first, "Trainer", true, 1, 1, null, ctx.characterData.trainer_feat_labels, ctx.characterData.trainer_feat_tax_dict, false, trainerSortStep(trainerFeats.length));
  }
  // Homebrew Professions -> bottom of the Feats section, under one divider: first the profession
  // FEATS (True Calling, Multi Talented, Always Improving), tagged "(Profession N)", then the
  // tiered Rank 5 / Rank 15 ability items, each carrying pf1 changes/contextNotes/uses. The feats
  // used to be listed among the general feats; they cost a general slot but belong with the
  // vocation they modify (build/professions.js::professionFeats).
  const professionFeatRows = professionFeats(ctx.characterData);
  const professionAbilities = Array.isArray(ctx.characterData.profession_ability_items)
    ? ctx.characterData.profession_ability_items : [];
  if (professionFeatRows.length || professionAbilities.length) {
    await appendFeatDivider(ctx, PROFESSIONS_DIVIDER, PROFESSIONS_DIVIDER_SORT);
    const featItems = professionFeatRows.map((row, index) =>
      synthesizeFeatItem(`(Profession ${index + 1}) ${row.name}`, row.description));
    if (featItems.length) {
      assignSequentialSort(featItems, PROFESSIONS_DIVIDER_SORT + 1, 1);
      appendJsonToTemplate(featItems, ctx.exportTemplate, "Feat");
    }
    // The abilities follow the feats; 3910 is where they have always started, and they only move
    // down when there are more profession feats than the nine sorts in front of it.
    await processProfessionAbilities(ctx, professionAbilities, Math.max(3910, PROFESSIONS_DIVIDER_SORT + 1 + featItems.length));
  }
}

export async function addTraits(ctx) {
  // Traits carry no tax chains -- only the one array.
  await ctx.catalog.prime('everyTrait',
    namesToResolve(ctx.characterData, { arrays: ['selected_traits'] }));

  // Traits section: divider, then the creation traits (sorts 100+ from processFeatTrait).
  await appendFeatDivider(ctx, "____________________ Traits______________________", -100000, 'trait');
  await processFeatTrait(ctx, 'everyTrait', ctx.characterData.selected_traits, 'trait');
  // Flaws: mechanical drawbacks from flaw_effects_dict — one trait item per flaw, named with its
  // tier, full rules text as the description, pf1 changes/contextNotes via applyBuffData.
  const flawEffects = ctx.characterData.flaw_effects_dict || {};
  if (Object.keys(flawEffects).length) {
    await appendFeatDivider(ctx, "____________________ Flaws______________________", 50000, 'trait');
    let flawSort = 50100;
    for (const [flawName, entry] of Object.entries(flawEffects)) {
      const tierLabel = String(entry.tier || 'minor') === 'major' ? 'Major' : 'Minor';
      const item = synthesizeFeatItem(`(Flaw, ${tierLabel}) ${flawName}`,
        entry.description ? `<p>${entry.description}</p>` : "");
      item.system.subType = 'trait';
      item.sort = flawSort;
      flawSort += 100;
      applyBuffData(ctx, item, entry);
      appendJsonToTemplate([item], ctx.exportTemplate, "Trait");
    }
    log.debug(`Flaws: added ${Object.keys(flawEffects).length} mechanical flaw trait(s).`);
  }

}
