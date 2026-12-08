import { sendDataToServer } from './deliver-data.js';
import { main } from './modify-abilities.js';
import { createAndAssignActor } from './createCharacter.js';
import { openBlankCharacterDialog } from './blank-character.js';
import {
  classRowsHtml,
  normalizeClassRows,
  planClassRows,
  readClassRowsForm,
  rowsFromLegacyRequest,
} from './class-rows.js';
import {
  applySelectionToRequest,
  cleanSelection,
  conceptDropdownOptions,
  conceptSummary,
  fetchSelectionOptions,
  openConceptEditor,
  readActiveConceptName,
  readConcepts,
  setActiveConcept,
  showUnmetPins,
} from './selection-concepts.js';
import {
  readDeliverData,
  writeDeliverData,
  readCustomBuffsFlag,
  writeCustomBuffsFlag,
  readClassRows,
  writeClassRows,
  clearExportPath,
} from './shared/storage.js';

/**
 * A dev-toggle notice, shown at most once per session.
 *
 * The DEV toggles below narrate what they changed, and that narration matters exactly once: at the
 * moment you notice generation is not running stock. Repeating it on every character turns a useful
 * warning into wallpaper you read past -- which is worse than silence, because the whole point of
 * these notices is that an enabled toggle should be impossible to forget.
 *
 * Keyed on the finished message rather than on the setting, so a toggle that CHANGES value speaks
 * again ("tier 3" after "tier 7", the hosted fallback after the local backend went down) while an
 * unchanged one stays quiet. Deliberately not persisted: a reload is a fresh session and should
 * re-warn you once that the toggles are still on.
 */
const HOSTED_BACKEND = 'https://pathfinder-char-creator-web-public-use.onrender.com/update_character_data';

/**
 * The races the generator's dialog offers, in its order. One list, because the Blank Character
 * Generator offers the same ones (without "Random": a blank sheet has to be something).
 */
export const RACE_NAMES = Object.freeze([
  'Dwarf', 'Elf', 'Gnome', 'Half-Elf', 'Halfling', 'Half-Orc', 'Human',
  'Aasimar', 'Aquatic Elf', 'Catfolk', 'Changeling', 'Dhampir', 'Drow',
  'Fetchling', 'Gathlain', 'Ghoran', 'Gillman', 'Goblin', 'Grippli',
  'Hobgoblin', 'Ifrit', 'Kitsune', 'Kobold', 'Locathah', 'Merfolk',
  'Monkey Goblin', 'Nagaji', 'Orc', 'Oread', 'Ratfolk', 'Sahuagin',
  'Skinwalker', 'Strix', 'Svirfneblin', 'Sylph', 'Syrinx', 'Tengu',
  'Tiefling', 'Triaxian', 'Triton', 'Undine', 'Vanara', 'Vine Leshy',
  'Vishkanya', 'Wayang', 'Wyrwood', 'Wyvaran', 'Yaddithian',
]);

/**
 * The generation endpoint the concept EDITOR should read its lists from.
 *
 * Not the same question runGenerator answers at click time (it probes the local backend for
 * liveness and narrates the result); the editor only needs "which backend will tell me what can be
 * pinned". With the local-backend dev toggle on, the local one is asked first, since that is the
 * one a developer is about to generate against; otherwise, or if it does not answer, the configured
 * backend.
 */
export async function conceptEditorBackendUrl() {
  let configured = null;
  let preferLocal = false;
  let localUrl = '';
  try {
    configured = game.settings.get('pf1e_random_char_generator', 'backendUrl');
    preferLocal = !!game.settings.get('pf1e_random_char_generator', 'preferLocalBackend');
    localUrl = game.settings.get('pf1e_random_char_generator', 'localBackendUrl') || '';
  } catch (e) { /* settings not registered — fall through to the hosted default */ }
  if (preferLocal && localUrl && await fetchSelectionOptions(localUrl)) return localUrl;
  return configured || HOSTED_BACKEND;
}

const devNoticesShown = new Set();
function devNotice(message) {
  if (devNoticesShown.has(message)) return;
  devNoticesShown.add(message);
  ui.notifications?.info(message);
}

/**
 * Everything a "generate a character" click does, independent of where that click came from.
 *
 * This used to be the body of the floating button's listener in button.js, which made the floating
 * button the only possible entry point: the scene-control tool, the sidebar tab and the Create Actor
 * dialog all want the SAME sequence, and none of them can reach into another module's event handler
 * to get it. Extracting it changes no behaviour — the code below is the old listener verbatim — it
 * just gives the other three locations something to call.
 *
 * @param {object} [overrides]         Actor metadata the caller already knows, from the UI it was
 *                                     invoked from. Empty for every location except Create Actor.
 * @param {string} [overrides.name]    Name to give the actor instead of the generated one.
 * @param {string} [overrides.folder]  Folder id to file it under instead of "Random Characters".
 */
export async function runGenerator(overrides = {}) {
  // Drop the previous run's built sheet before doing anything else (see clearExportPath).
  clearExportPath();

  // What this click did with the player's build concept, and what the backend answered -- both
  // read AFTER the actor exists, to report any pin that could not be honoured.
  let conceptRun = { status: 'none' };
  let generated = null;

  // Import deliver-data.js
  try {
    const savedData = readDeliverData();

    // Read the backend endpoint from the module setting at click time, so a settings change takes
    // effect without reloading Foundry. Fall back to the hosted server if the setting is somehow
    // unavailable (e.g. registration hasn't run) — we must never silently POST to localhost.
    let deliver_location;
    try {
      deliver_location = game.settings.get('pf1e_random_char_generator', 'backendUrl');
    } catch (e) {
      deliver_location = null;
    }
    if (!deliver_location) {
      deliver_location = 'https://pathfinder-char-creator-web-public-use.onrender.com/update_character_data';
    }

    // Dev toggle (client-scoped, ships OFF): try the local backend first, falling back to the
    // hosted endpoint above when it isn't running — a dead Flask never breaks generation.
    // Liveness probe: any HTTP response from the local origin (even a 404) means the server is
    // up; only a network error / ~1.5s timeout means it's down. flask-cors makes this legal.
    let preferLocal = false;
    let localUrl = '';
    try {
      preferLocal = !!game.settings.get('pf1e_random_char_generator', 'preferLocalBackend');
      localUrl = game.settings.get('pf1e_random_char_generator', 'localBackendUrl') || '';
    } catch (e) { /* settings not registered — behave exactly as before */ }
    if (preferLocal && localUrl) {
      let localAlive = false;
      try {
        const probeOrigin = new URL(localUrl).origin;
        const abort = new AbortController();
        const timer = setTimeout(() => abort.abort(), 1500);
        await fetch(probeOrigin, { method: 'GET', signal: abort.signal, cache: 'no-store' });
        clearTimeout(timer);
        localAlive = true;
      } catch (e) {
        localAlive = false;
      }
      if (localAlive) {
        deliver_location = localUrl;
        devNotice(`Character Generator DEV: using LOCAL backend (${localUrl}).`);
      } else {
        devNotice('Character Generator DEV: local backend not reachable — falling back to the hosted server.');
      }
    }

    // Dev toggle (client-scoped, ships OFF): force the backend's luck branch. Merged in HERE rather
    // than stored with the dialog's inputs, so it is a per-click testing switch and never becomes
    // part of the saved character request. The backend ignores anything that is not 'buy'/'sell'.
    try {
      const forceLuck = game.settings.get('pf1e_random_char_generator', 'forceLuckDirection');
      if (forceLuck) {
        savedData.luck_direction = forceLuck;
        devNotice(`Character Generator DEV: forcing luck direction "${forceLuck}".`);
      }
    } catch (e) { /* setting not registered — behave exactly as before */ }

    // Dev toggle (client-scoped, ships OFF): request optimized mode. Merged in HERE for the same
    // reason as luck_direction above — per-click, never persisted with the dialog's inputs.
    // CAUTION: a backend without optimized mode parses the request positionally and an unknown
    // key corrupts it, so this must stay off against the hosted server until it ships there.
    try {
      if (game.settings.get('pf1e_random_char_generator', 'optimizeBuilds')) {
        savedData.optimize = true;
        devNotice('Character Generator DEV: OPTIMIZED build requested.');
      }
    } catch (e) { /* setting not registered — behave exactly as before */ }

    // Dev toggle (client-scoped, ships OFF): request a mythic character. Merged in HERE for the
    // same reason as the two above — per-click, never part of the saved character request, can
    // never ship enabled. Same CAUTION as optimize: keep it off against a hosted server that
    // predates the mythic input.
    try {
      const forceMythic = game.settings.get('pf1e_random_char_generator', 'forceMythic');
      if (forceMythic) {
        savedData.mythic = forceMythic;
        devNotice(`Character Generator DEV: MYTHIC requested (${forceMythic === 'y' ? 'random tier' : `tier ${forceMythic}`}).`);
      }
    } catch (e) { /* setting not registered — behave exactly as before */ }

    // Selection mode: the player's active build concept, as the named `selection` key. Merged in
    // HERE like the toggles above -- per click, never stored with the dialog's inputs -- but unlike
    // them it is a real feature, per player (a User flag), and it is only sent to a backend that has
    // said it knows the key: an older backend would fail the whole request on it. See
    // applySelectionToRequest.
    // The class rows travel the same way and through the same check: a single unlevelled row is
    // the classic `class` input, anything more is `selection.classes`. A browser that has never
    // saved rows (it last used the single class dropdown) reads its old class and Multiclass.
    try {
      const classRows = readClassRows() ?? rowsFromLegacyRequest(savedData);
      conceptRun = await applySelectionToRequest(savedData, {
        user: game.user, deliverUrl: deliver_location, classRows });
      if (conceptRun.status === 'unsupported') {
        const lost = [
          conceptRun.name ? `the build concept "${conceptRun.name}"` : '',
          conceptRun.classRows ? 'the class rows (only the first class was sent)' : '',
        ].filter(Boolean).join(' and ');
        ui.notifications?.warn(
          `Character Generator: this backend does not support build concepts yet, so ${lost} `
          + 'could not be applied in full.');
      } else if (conceptRun.dropped?.length) {
        // The backend has build concepts but not every kind of pin this one uses (a concept saved
        // against a newer backend). The rest was sent; say which pins were not.
        ui.notifications?.warn(
          `Character Generator: this backend does not read ${conceptRun.dropped.join(', ')} pins yet, `
          + `so those were left out of "${conceptRun.name}".`);
      }
    } catch (e) {
      conceptRun = { status: 'none' };   // a concept must never be the reason nothing generates
    }

    // Say WHICH backend: a local dev backend that quietly was not running, or a Backend URL left
    // on an old server, otherwise looks exactly like "my picks were ignored".
    const backendHost = (() => { try { return new URL(deliver_location).host; } catch (e) { return deliver_location; } })();
    ui.notifications?.info(`Character Generator: contacting the backend at ${backendHost}… (the first request after the server has idled can take up to a minute).`);
    console.log('deliver_location', deliver_location)
    // Fully awaited: sendDataToServer stores the returned character in localStorage before
    // resolving, so main()/createAndAssignActor() below read THIS click's fresh data.
    generated = await sendDataToServer(savedData, deliver_location);

  } catch (error) {
    console.error("Error deliver-data.js in generator-launch.js:", error);
    // deliver-data.js already notified the user; abort so we don't build an actor from stale data.
    return;
  }

  // Import main from modify-abilities.js (bulk of the character creation)
  // main() returns false (and notifies) when it couldn't build the sheet; abort rather than
  // handing createAndAssignActor() a half-built or absent exportFoundryPath.
  let built = false;
  try {
    built = await main();
  } catch (error) {
    console.error("Error importing modify-abilities in generator-launch.js:", error);
    ui.notifications?.error("Character Generator: character build failed. No character was created.");
  }
  if (!built) return;

  // Import createCharacterFunc from createCharacter.js
  try {
    await createAndAssignActor(overrides);
  } catch (error) {
    console.error("Error importing createCharacter in generator-launch.js:", error);
    ui.notifications?.error(`Character Generator: couldn't create the actor (${error.message}).`);
  }

  // Pins are guarantees, so a pin the backend could NOT honour is something the player has to be
  // told -- the character was still created, and nothing on the sheet says what is missing. Shown
  // after EVERY run, concept or not: the backend also reports a race, class, region, alignment or
  // deity from the dialog's own fields that it could not match and rolled instead.
  showUnmetPins(conceptRun.status === 'sent' ? conceptRun.name : '', generated);
}

/**
 * Open the Blank Character Generator (blank-character.js) against the backend this client talks
 * to. Here rather than there because which backend that is, and which races exist, are this
 * file's two facts.
 *
 * @param {object} [overrides]  Actor name / folder from the Create Actor dialog, as for runGenerator.
 */
export function openBlankGenerator(overrides = {}) {
  return openBlankCharacterDialog({ backendUrl: conceptEditorBackendUrl, races: RACE_NAMES, overrides });
}

/**
 * The generator's input form.
 *
 * Opening it generates NOTHING. A character is made when its Generate button is pressed, from
 * exactly what the form shows at that moment; the same press remembers the inputs for next time.
 *
 * It used to be the other way round: every location that opened this dialog also started a
 * generation alongside it, from the inputs saved by the PREVIOUS visit, and the dialog's one
 * button only saved. So a race, class or deity picked here took effect one click late -- which
 * read, reasonably, as the generator ignoring the pick.
 *
 * @param {object} [overrides]  Actor name / folder from the Create Actor dialog, handed on to
 *                              runGenerator when Generate is pressed.
 */
export function openGeneratorDialog(overrides = {}) {
  // Get the saved character data from localStorage
  const savedData = readDeliverData();
  const savedRows = normalizeClassRows(readClassRows() ?? rowsFromLegacyRequest(savedData));
  const savedAddBuffs = readCustomBuffsFlag();
  const concepts = readConcepts(game.user);
  const activeConceptName = readActiveConceptName(game.user);

  const html = `
    <div>
      <label for="rcg-build-concept">Build concept:</label>
      <select id="rcg-build-concept">
        ${conceptDropdownOptions(concepts, activeConceptName)}
      </select>
      <button type="button" id="rcg-edit-concepts" style="width:auto;">Edit concepts</button>
      <p id="rcg-build-concept-summary" class="notes" style="font-size:0.85em;opacity:0.8;margin:2px 0 6px;"></p>
    </div>
    <div>
      <label for="character-region">Select Region:</label>
      <select id="character-region">
        <option value="Random" ${savedData.region === "Random" ? "selected" : ""}>Random</option>
        <option value="Tal-falko" ${savedData.region === "Tal-falko" ? "selected" : ""}>Tal-falko</option>
        <option value="Dolestan" ${savedData.region === "Dolestan" ? "selected" : ""}>Dolestan</option>
        <option value="Sojoria" ${savedData.region === "Sojoria" ? "selected" : ""}>Sojoria</option>
        <option value="Ieso" ${savedData.region === "Ieso" ? "selected" : ""}>Ieso</option>
        <option value="Spire" ${savedData.region === "Spire" ? "selected" : ""}>Spire</option>
        <option value="Feyador" ${savedData.region === "Feyador" ? "selected" : ""}>Feyador</option>
        <option value="Esterdragon" ${savedData.region === "Esterdragon" ? "selected" : ""}>Esterdragon</option>
        <option value="Grundykin Damplands" ${savedData.region === "Grundykin Damplands" ? "selected" : ""}>Grundykin Damplands</option>
        <option value="Dust Cairn" ${savedData.region === "Dust Cairn" ? "selected" : ""}>Dust Cairn</option>
        <option value="Kaeru no Tochi" ${savedData.region === "Kaeru no Tochi" ? "selected" : ""}>Kaeru no Tochi</option>
      </select>
    </div>
    <div>
      <label for="character-race">Select Race:</label>
      <select id="character-race">
        ${['Random', ...RACE_NAMES].map(race =>
          `<option value="${race.toLowerCase().replace(/\s/g, '-')}"
            ${savedData.race === race.toLowerCase().replace(/\s/g, '-') ? "selected" : ""}>
            ${race}
          </option>`
        ).join('')}
      </select>
    </div>
    <div id="rcg-class-rows">
      ${classRowsHtml(savedRows)}
    </div>
    <div>
      <label for="character-bab">Select BAB:</label>
      <select id="character-bab">
        ${[
          'H', 'M', 'L', 'Random'
        ].map(bab =>
          `<option value="${bab.toLowerCase().replace(/\s/g, '-')}"
            ${savedData.bab === bab.toLowerCase().replace(/\s/g, '-') ? "selected" : ""}>
            ${bab}
          </option>`
        ).join('')}
      </select>
    </div>
    </div>
    <div>
      <label for="character-caster_level">Select Caster Level:</label>
      <select id="character-caster_level">
        ${[
          'High', 'Medium', 'Low', 'None', 'Random'
        ].map(caster_level =>
          `<option value="${caster_level.toLowerCase().replace(/\s/g, '-')}"
            ${savedData.caster_level === caster_level.toLowerCase().replace(/\s/g, '-') ? "selected" : ""}>
            ${caster_level}
          </option>`
        ).join('')}
      </select>
    </div>
    </div>
    <div>
      <label for="deity">Choose Deity:</label>
      <select id="deity">
        <option value="random" ${savedData.deity === "random" ? "selected" : ""}>Random</option>
        <option value="Abadar" ${savedData.deity === "Abadar" ? "selected" : ""}>Abadar</option>
        <option value="Achaekek" ${savedData.deity === "Achaekek" ? "selected" : ""}>Achaekek</option>
        <option value="Ahriman" ${savedData.deity === "Ahriman" ? "selected" : ""}>Ahriman</option>
        <option value="Alazhra" ${savedData.deity === "Alazhra" ? "selected" : ""}>Alazhra</option>
        <option value="Alseta" ${savedData.deity === "Alseta" ? "selected" : ""}>Alseta</option>
        <option value="Apsu" ${savedData.deity === "Apsu" ? "selected" : ""}>Apsu</option>
        <option value="Arazni" ${savedData.deity === "Arazni" ? "selected" : ""}>Arazni</option>
        <option value="Asmodeus" ${savedData.deity === "Asmodeus" ? "selected" : ""}>Asmodeus</option>
        <option value="Besmara" ${savedData.deity === "Besmara" ? "selected" : ""}>Besmara</option>
        <option value="Calistria" ${savedData.deity === "Calistria" ? "selected" : ""}>Calistria</option>
        <option value="Cayden Cailean" ${savedData.deity === "Cayden Cailean" ? "selected" : ""}>Cayden Cailean</option>
        <option value="Desna" ${savedData.deity === "Desna" ? "selected" : ""}>Desna</option>
        <option value="Easivra" ${savedData.deity === "Easivra" ? "selected" : ""}>Easivra</option>
        <option value="Erastil" ${savedData.deity === "Erastil" ? "selected" : ""}>Erastil</option>
        <option value="Erecura" ${savedData.deity === "Erecura" ? "selected" : ""}>Erecura</option>
        <option value="Gorum" ${savedData.deity === "Gorum" ? "selected" : ""}>Gorum</option>
        <option value="Gozreh" ${savedData.deity === "Gozreh" ? "selected" : ""}>Gozreh</option>
        <option value="Groetus" ${savedData.deity === "Groetus" ? "selected" : ""}>Groetus</option>
        <option value="Hanspur" ${savedData.deity === "Hanspur" ? "selected" : ""}>Hanspur</option>
        <option value="Iomedae" ${savedData.deity === "Iomedae" ? "selected" : ""}>Iomedae</option>
        <option value="Irori" ${savedData.deity === "Irori" ? "selected" : ""}>Irori</option>
        <option value="Kurgess" ${savedData.deity === "Kurgess" ? "selected" : ""}>Kurgess</option>
        <option value="Lamashtu" ${savedData.deity === "Lamashtu" ? "selected" : ""}>Lamashtu</option>
        <option value="Lissala" ${savedData.deity === "Lissala" ? "selected" : ""}>Lissala</option>
        <option value="Nethys" ${savedData.deity === "Nethys" ? "selected" : ""}>Nethys</option>
        <option value="Norgorber" ${savedData.deity === "Norgorber" ? "selected" : ""}>Norgorber</option>
        <option value="Pharasma" ${savedData.deity === "Pharasma" ? "selected" : ""}>Pharasma</option>
        <option value="Rovagug" ${savedData.deity === "Rovagug" ? "selected" : ""}>Rovagug</option>
        <option value="Sarenrae" ${savedData.deity === "Sarenrae" ? "selected" : ""}>Sarenrae</option>
        <option value="Shelyn" ${savedData.deity === "Shelyn" ? "selected" : ""}>Shelyn</option>
        <option value="Torag" ${savedData.deity === "Torag" ? "selected" : ""}>Torag</option>
        <option value="Urgathoa" ${savedData.deity === "Urgathoa" ? "selected" : ""}>Urgathoa</option>
        <option value="Zon-Kuthon" ${savedData.deity === "Zon-Kuthon" ? "selected" : ""}>Zon-Kuthon</option>
        <option value="Zyphus" ${savedData.deity === "Zyphus" ? "selected" : ""}>Zyphus</option>
      </select>
    </div>
    <div>
      <label for="alignment">Choose Alignment:</label>
      <select id="alignment">
        <option value="random" ${savedData.alignment === "random" ? "selected" : ""}>Random</option>
        <option value="cg" ${savedData.alignment === "cg" ? "selected" : ""}>Chaotic Good</option>
        <option value="cn" ${savedData.alignment === "cn" ? "selected" : ""}>Chaotic Neutral</option>
        <option value="ce" ${savedData.alignment === "ce" ? "selected" : ""}>Chaotic Evil</option>
        <option value="ng" ${savedData.alignment === "ng" ? "selected" : ""}>Neutral Good</option>
        <option value="n"  ${savedData.alignment === "n" || savedData.alignment === "tn" ? "selected" : ""}>Neutral</option>
        <option value="ne" ${savedData.alignment === "ne" ? "selected" : ""}>Neutral Evil</option>
        <option value="lg" ${savedData.alignment === "lg" ? "selected" : ""}>Lawful Good</option>
        <option value="ln" ${savedData.alignment === "ln" ? "selected" : ""}>Lawful Neutral</option>
        <option value="le" ${savedData.alignment === "le" ? "selected" : ""}>Lawful Evil</option>
      </select>
    </div>
    <div>
      <label for="gender">Choose Gender:</label>
      <select id="gender">
        <option value="random" ${savedData.gender === "random" ? "selected" : ""}>Random</option>
        <option value="male" ${savedData.gender === "male" ? "selected" : ""}>Male</option>
        <option value="female" ${savedData.gender === "female" ? "selected" : ""}>Female</option>
      </select>
    </div>
    <div>
      <label for="random-feats">Truly Randomized Feats:</label>
      <select id="random-feats">
        <option value="y" ${savedData.randomFeats === "y" ? "selected" : ""}>Yes</option>
        <option value="n" ${savedData.randomFeats === "n" ? "selected" : ""}>No</option>
      </select>
    </div>
    <div>
      <label for="inherents">Do you want inherent stats:</label>
      <select id="inherents">
        <option value="y" ${savedData.inherents === "y" ? "selected" : ""}>Yes</option>
        <option value="n" ${savedData.inherents === "n" ? "selected" : ""}>No</option>
      </select>
    </div>
    <div>
      <label for="modded_char_sheet">Do you use mods that affect your character sheet:</label>
      <select id="modded_char_sheet">
        <option value="y" ${savedData.modded_char_sheet === "y" ? "selected" : ""}>Yes</option>
        <option value="n" ${savedData.modded_char_sheet === "n" ? "selected" : ""}>No</option>
      </select>
    </div>
    <div>
      <label for="add_custom_buffs">Add custom buffs:</label>
      <select id="add_custom_buffs">
        <option value="n" ${savedAddBuffs === "n" ? "selected" : ""}>No</option>
        <option value="y" ${savedAddBuffs === "y" ? "selected" : ""}>Yes</option>
      </select>
    </div>
    <div>
      <label for="homebrew_feat_amount">Do you want my homebrew feat amount:</label>
      <select id="homebrew_feat_amount">
        <option value="y" ${savedData.homebrew_feat_amount === "y" ? "selected" : ""}>Yes</option>
        <option value="n" ${savedData.homebrew_feat_amount === "n" ? "selected" : ""}>No</option>
      </select>
    </div>
    <div>
      <label for="spheres_of_power">Do you want Spheres of Power/Might:</label>
      <select id="spheres_of_power">
        <option value="n" ${savedData.spheres_of_power === "n" ? "selected" : ""}>No</option>
        <option value="y" ${savedData.spheres_of_power === "y" ? "selected" : ""}>Yes</option>
      </select>
    </div>
    <div>
      <label for="dice-rolls">Number of Dice:</label>
      <input type="number" id="dice-rolls" min="1" value="${savedData.diceRolls || ''}">
    </div>
    <div>
      <label for="dice-sides">Number of Sides on Each Die:</label>
      <input type="number" id="dice-sides" min="1" value="${savedData.diceSides || ''}">
    </div>
    <div>
      <label for="highest-level">Enter Highest Level:</label>
      <input type="number" id="highest-level" min="1" value="${savedData.highestLevel || ''}">
    </div>
    <div>
      <label for="lowest-level">Enter Lowest Level:</label>
      <input type="number" id="lowest-level" min="1" value="${savedData.lowestLevel || ''}">
    </div>
    <div>
      <label for="gold-amount">Desired Gold Amount (or leave blank):</label>
      <input type="number" id="gold-amount" min="0" value="${savedData.goldAmount || ''}" placeholder="Optional">
    </div>
    <div class="resizable-handle"></div> <!-- Resizable handle -->
  `;

  const dialog = new Dialog({
    title: "Random Character Generator",
    content: html,
    buttons: {
      generate: {
        label: "Generate",
        callback: async (html) => {
          // Read EVERYTHING before the first await: the dialog closes as soon as this callback
          // yields, and its form goes with it.
          const root = html?.[0] ?? html;
          const classRows = readClassRowsForm(root);
          const plan = planClassRows(classRows);
          const characterData = {
            input: "Y",  // Ensure the first value is "Y"
            region: document.getElementById('character-region').value,
            race: document.getElementById('character-race').value,
            // `class` and `multiclass` keep their places because the backend reads this object
            // positionally. What is stored is the classic reading of the rows (first class,
            // Multiclass when there are more); runGenerator replaces both per run from the rows.
            class: plan.fallback.class,
            bab: document.getElementById('character-bab').value,
            caster_level: document.getElementById('character-caster_level').value,
            multiclass: plan.fallback.multiclass,
            alignment: document.getElementById('alignment').value,
            deity: document.getElementById('deity').value,
            gender: document.getElementById('gender').value,
            randomFeats: document.getElementById('random-feats').value,
            inherents: document.getElementById('inherents').value,
            modded_char_sheet: document.getElementById('modded_char_sheet').value,
            homebrew_feat_amount: document.getElementById('homebrew_feat_amount').value,
            spheres_of_power: document.getElementById('spheres_of_power').value,
            diceRolls: document.getElementById('dice-rolls').value,
            diceSides: document.getElementById('dice-sides').value,
            highestLevel: document.getElementById('highest-level').value,
            lowestLevel: document.getElementById('lowest-level').value,
            goldAmount: document.getElementById('gold-amount').value,
          };
          const addBuffs = document.getElementById('add_custom_buffs').value;
          const conceptName = document.getElementById('rcg-build-concept').value;

          // Save the data to localStorage
          writeDeliverData(characterData);
          writeClassRows(classRows);
          // Stored separately (NOT in the backend payload) so it doesn't break the fixed 19-input endpoint
          writeCustomBuffsFlag(addBuffs);
          // The build concept is per PLAYER, so it goes on the User document rather than into the
          // per-browser inputs above. Awaited: runGenerator reads the active concept back.
          try {
            await setActiveConcept(game.user, conceptName);
          } catch (error) {
            ui.notifications?.error(
              `Character Generator: could not save the build concept choice (${error.message}).`);
          }

          await runGenerator(overrides);
        }
      },
      cancel: { label: "Cancel" }
    },
    default: 'generate',
    // Build concepts: choosing one COPIES its classes into the class rows, where they stay
    // editable -- the rows are what is sent (applySelectionToRequest). Nothing is greyed out: a
    // field that looks live and is not is how a pick comes to look ignored. The line under the
    // dropdown says what else the chosen concept pins.
    render: (rendered) => {
      const root = rendered?.[0] ?? rendered;
      const pick = root.querySelector('#rcg-build-concept');
      const summary = root.querySelector('#rcg-build-concept-summary');
      const rowsHost = root.querySelector('#rcg-class-rows');
      if (!pick) return;
      const refresh = ({ fillRows = false } = {}) => {
        const all = readConcepts(game.user);
        const chosen = all[pick.value];
        if (summary) summary.textContent = chosen ? `Pins: ${conceptSummary(chosen)}` : '';
        const pinned = cleanSelection(chosen)?.classes;
        if (fillRows && rowsHost && pinned?.length) rowsHost.innerHTML = classRowsHtml(pinned);
      };
      pick.addEventListener('change', () => refresh({ fillRows: true }));
      root.querySelector('#rcg-edit-concepts')?.addEventListener('click', async () => {
        openConceptEditor({
          deliverUrl: await conceptEditorBackendUrl(),
          name: pick.value,
          onChange: (name) => {
            pick.innerHTML = conceptDropdownOptions(readConcepts(game.user), name);
            refresh({ fillRows: true });
          },
        });
      });
      refresh();
    }
  }).render(true);

}
