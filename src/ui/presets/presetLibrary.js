// Presets screen: a top row with the PRESETS │ BANKS tabs and the list's actions (+ Add, Import, Export), a persistent
// list of presets for quick switching, and a bottom bar with the amp's actions (Save to amp, Backup, Restore) right
// above the runtime's memory strip. Save to amp arms that strip: a press on a memory stores what plays now there (the
// press is the confirmation; boot routes it), and a gold banner in place of the bar says so. Self-contained like
// src/ai: it imports nothing from the rest of the app and gets every operation from boot, so it never touches the
// store or sends a frame itself.
// With saveSet, a switch beside Backup and Restore shows the banks instead (memory sets in the code): named groups of
// five list entries, one per amp memory (or none: that memory is left as it is), saved to the amp in one go. A bank
// refers to its entries, so an entry's update or rename shows in every bank; a bank file carries the preset texts.
// Export (of either tab) makes the list a choice: a tap on a row checks it, and a banner in place of the bottom bar
// sends the checked presets or banks as files to the share menu (SEND) or saves them (SAVE).
//
// deps (all from boot):
//   run(action)        'backup' | 'restore' | 'save:N'
//   saveSet(name, texts)  five preset texts or null to the five memories; null when sets are off (flags.memorySets)
//   armMemories({ slots, pick, onPick })  the memory strip as the target of a save; disarmMemories() ends it
//   importText(text)   loads a .thrl6p text into the Actual settings; resolves to { ok, message, refused } (refused:
//                      the text cannot be loaded at all; otherwise a failure is the amp's, and the text is fine)
//   pickTexts(accept)  the file dialog with multiple selection; resolves to [{ name, text }]
//   saveFiles(files)   [{ name, text }] to files (one: the save dialog); resolves to whether they were written
//   shareFiles(files)  [{ name, text }] to the share menu; resolves to 'shared', 'txt' (sent as .txt files) or null
//                      (cancelled); canShare() says whether the browser can share files at all
//   currentText()      the current settings as .thrl6p text, under the header name (throws without settings)
//   describe(text)     { name, amp } of a preset text the app can load (throws for one it cannot)
//   differs(text)      whether the current settings (header name included) differ from a preset text
//   generation()       counts every wholesale replacement of the settings (an import, a dump read)
//   cleanName(text)    the preset name the app would keep of a typed text
//   setName(name)      sets the header name
//   isConnected(), confirm(text), notify(text)

const STORAGE_KEY = 'thrii.presets';
const SETS_KEY = 'thrii.memorySets';
const SET_FORMAT = 'thrii-memory-set';
const LIST_MAX = 200;
// Below this many entries the search line is left out: the whole list fits.
const SEARCH_FROM = 8;
// The app's preset name limit: an entry's name goes to the amp when it is saved to a memory.
const NAME_MAX = 20;
const SLOTS = [1, 2, 3, 4, 5];
const plural = (count, word) => `${count} ${word}${count === 1 ? '' : 's'}`;

function isBankText(text) {
  try {
    return JSON.parse(text).format === SET_FORMAT;
  } catch {
    return false;
  }
}

function el(tag, props = {}, ...children) {
  const node = document.createElement(tag);
  Object.entries(props).forEach(([key, value]) => {
    if (key === 'text') node.textContent = value;
    else if (key === 'class') node.className = value;
    else node.setAttribute(key, value);
  });
  node.append(...children);
  return node;
}

const button = (props, onClick) => {
  const node = el('button', { type: 'button', ...props });
  node.addEventListener('click', onClick);
  return node;
};

// The preset text with another name, so the name an entry shows is the one it loads with.
function withName(text, name) {
  const preset = JSON.parse(text);
  preset.data.meta.name = name;
  return JSON.stringify(preset);
}

// storage, now and uuid are replaceable for tests.
export function createPresetLibrary(deps, { storage = null, now = () => Date.now(), uuid = () => crypto.randomUUID() } = {}) {
  const { run, saveSet, armMemories, disarmMemories, importText, pickTexts, saveFiles, shareFiles, canShare, currentText, describe, differs, generation, cleanName, setName, isConnected, confirm, notify } = deps;
  // The list survives a reload where the browser allows storage (reading localStorage can throw).
  const stored = action => {
    try { return action(storage || globalThis.localStorage); } catch { return null; }
  };
  // entries: { id, name, text, amp, time }, most recently added or updated first.
  const saved = stored(box => JSON.parse(box.getItem(STORAGE_KEY))) || { entries: [] };
  const save = () => stored(box => box.setItem(STORAGE_KEY, JSON.stringify(saved)));
  // sets: { id, name, slots: five entry ids or null, time }, most recently made first.
  const memorySets = stored(box => JSON.parse(box.getItem(SETS_KEY))) || { sets: [] };
  const saveSets = () => stored(box => box.setItem(SETS_KEY, JSON.stringify(memorySets)));

  // The entry the current settings came from, with the settings generation right after it was loaded. Any later
  // wholesale replacement (a memory recall, a connect, an AI result) moves the generation and ends it. Not stored: a
  // new session starts with whatever the amp plays.
  let loaded = null;
  // Whether the current settings differ from the loaded entry: its row then shows * and ↻.
  let edited = false;
  let connected = false;
  // An import of this screen runs: the rows take no input.
  let busy = false;
  // A save waiting for its target: { kind: 'save' } (a memory to be pressed on the strip) or { kind: 'bank', setId,
  // slots } (the open bank's memories, shown on the strip until SAVE). The bottom bar shows its banner meanwhile.
  let armed = null;
  // 'presets' or 'sets'; in sets mode one set may be open, and a tap on one of its memories picks an entry for it
  // from the presets list ({ setId, slot }).
  let mode = 'presets';
  let openSet = null;
  let picking = null;
  // Export's choice, or null: the ids of the checked entries (or banks, in sets mode), and what plays now when it is
  // no unchanged entry ({ text, name, amp, checked }: a row of its own on top, kept in the list once it is exported).
  let selecting = null;
  // The list's filters: the search text (matched against name and amp model) and an amp model picked from a row.
  let query = '';
  let ampFilter = null;
  // The entry or set being renamed ({ id, text, set }); the list is not rebuilt meanwhile, so the field keeps its focus.
  let renaming = null;
  let view = null;

  const entryOf = id => saved.entries.find(entry => entry.id === id) || null;
  const setOf = id => memorySets.sets.find(set => set.id === id) || null;
  const loadedEntry = () => {
    if (loaded && loaded.generation !== generation()) loaded = null;
    return (loaded && entryOf(loaded.id)) || null;
  };
  const markLoaded = (entry) => { loaded = { id: entry.id, generation: generation() }; };
  const checkEdited = () => {
    const entry = loadedEntry();
    try {
      edited = !!entry && differs(entry.text);
    } catch {
      edited = false;
    }
  };

  // A new entry at the top, or null when the list is full. describe() throws for a text the app cannot load.
  function add(text) {
    if (saved.entries.length >= LIST_MAX) {
      notify(`The list is full (${LIST_MAX} presets); remove some first.`);
      return null;
    }
    const entry = { id: uuid(), ...describe(text), text, time: now() };
    saved.entries.unshift(entry);
    save();
    return entry;
  }
  const findText = text => saved.entries.find(entry => entry.text === text);

  async function withBusy(work) {
    busy = true;
    render();
    try {
      return await work();
    } finally {
      busy = false;
    }
  }

  async function load(entry) {
    if (busy || renaming) return;
    const result = await withBusy(() => importText(entry.text));
    if (result.ok) markLoaded(entry);
    checkEdited();
    render();
  }

  // A file of either kind is taken by the Import of either mode (a file filter cannot tell a bank's .json from a
  // backup, and an Android dialog that does not know .thrl6p needs JSON allowed; .txt: a file sent from a browser that
  // shares no .thrl6p or .json, see shareFiles in src/app/files.js). Banks become banks, the rest is
  // listed; a file already in the list is not added again, nor a bank with the same name and memories.
  function addFiles(files) {
    const before = saved.entries.length;
    const result = { banks: 0, same: 0, refused: [] };
    files.forEach(({ name, text }) => {
      try {
        if (isBankText(text)) addBank(JSON.parse(text), result);
        else if (!findText(text)) add(text);
      } catch {
        result.refused.push(name);
      }
    });
    if (result.banks) saveSets();
    return { ...result, presets: saved.entries.length - before };
  }

  // The toast of an import: what was added (what the mode imports first), banks already there, files refused.
  function report({ presets, banks, same, refused }, first) {
    const counts = [[presets, 'preset'], [banks, 'bank']];
    if (first === 'banks') counts.reverse();
    const added = counts.filter(([count]) => count).map(([count, word]) => plural(count, word));
    const parts = [];
    if (added.length || (!same && !refused.length)) parts.push(`Added ${added.join(' and ') || plural(0, counts[0][1])}`);
    if (same) parts.push(`${plural(same, 'bank')} already there`);
    if (refused.length) parts.push(`not loadable: ${refused.join(', ')}`);
    const text = parts.join('; ');
    notify(text[0].toUpperCase() + text.slice(1));
  }

  // One preset file is loaded and listed; anything else is listed only. One file the amp failed to take is still
  // listed (not loaded), so a tap on its row tries again.
  async function importFiles() {
    const picked = await pickTexts('.thrl6p,application/json,.txt,text/plain');
    if (picked.length === 1 && !isBankText(picked[0].text)) {
      const { text } = picked[0];
      const result = await withBusy(() => importText(text));
      const entry = !result.refused && (findText(text) || add(text));
      if (entry && result.ok) markLoaded(entry);
    } else if (picked.length) {
      report(addFiles(picked), 'presets');
    }
    checkEdited();
    render();
  }

  // Puts what plays now in the list and marks it loaded. It is already there when it is the loaded entry, unchanged,
  // or an entry with the very same text. Returns { entry, added }; entry is null when the list is full.
  function keep(text) {
    checkEdited();
    const existing = (!edited && loadedEntry()) || findText(text);
    const entry = existing || add(text);
    if (entry) markLoaded(entry);
    checkEdited();
    render();
    return { entry, added: !!entry && !existing };
  }

  // Export: the list becomes a choice, with what plays now checked (the open bank, in sets mode), so EXPORT then SAVE
  // writes what plays now, as Export always did. A second tap on Export ends the choice.
  function startSelect() {
    if (busy) return;
    if (selecting) {
      selecting = null;
      render();
      return;
    }
    disarm();
    picking = null;
    selecting = { ids: new Set(), now: null };
    if (mode === 'sets') {
      if (setOf(openSet)) selecting.ids.add(openSet);
    } else {
      try {
        const text = currentText();
        checkEdited();
        const entry = (!edited && loadedEntry()) || findText(text);
        if (entry) selecting.ids.add(entry.id);
        else selecting.now = { text, ...describe(text), checked: true };
      } catch {
        // No settings: nothing plays, nothing is checked.
      }
    }
    render();
  }

  function toggle(id) {
    if (selecting.ids.has(id)) selecting.ids.delete(id);
    else selecting.ids.add(id);
    render();
  }

  // The checked items as files, in list order: { label, name, text }.
  function selectedFiles() {
    if (mode === 'sets') {
      return memorySets.sets.filter(set => selecting.ids.has(set.id))
        .map(set => ({ label: set.name, name: `THR bank ${set.name}.json`, text: bankText(set) }));
    }
    const { now } = selecting;
    return [...(now && now.checked ? [now] : []), ...saved.entries.filter(entry => selecting.ids.has(entry.id))]
      .map(({ name, text }) => ({ label: name, name: `${name}.thrl6p`, text }));
  }

  // The files went out: the choice ends, and what plays now, when it was sent, is kept in the list (as Export did).
  function endSelect(files, verb, note = '') {
    const { now } = selecting;
    selecting = null;
    if (now && now.checked) keep(now.text);
    const what = files.length === 1 ? files[0].label : plural(files.length, mode === 'sets' ? 'bank' : 'preset');
    notify(`${verb} ${what}${note}`);
    render();
  }

  // No await before shareFiles: the share menu opens only straight from the tap.
  async function sendSelected() {
    const files = selectedFiles();
    let result;
    try {
      result = await shareFiles(files);
    } catch (err) {
      notify('Send failed: ' + err.message);
      return;
    }
    if (result) endSelect(files, 'Sent', result === 'txt' ? ' as .txt (this browser shares no .thrl6p or .json files); THR-II imports .txt files as they are' : '');
  }

  async function saveSelected() {
    const files = selectedFiles();
    if (await saveFiles(files)) endSelect(files, 'Exported');
  }

  function addCurrent() {
    let text;
    try {
      text = currentText();
    } catch (err) {
      notify('Add failed: ' + err.message);
      return;
    }
    const { entry, added } = keep(text);
    if (entry) notify(added ? 'Added ' + entry.name : 'Already in the list');
  }

  // ↻: the current settings, with the header name, replace the loaded entry's.
  function updateEntry(entry) {
    const text = currentText();
    Object.assign(entry, describe(text), { text, time: now() });
    saved.entries = [entry, ...saved.entries.filter(other => other !== entry)];
    save();
    checkEdited();
    notify('Updated ' + entry.name);
    render();
  }

  // An entry in sets leaves their memories empty.
  function remove(entry) {
    const using = memorySets.sets.filter(set => set.slots.includes(entry.id));
    const note = using.length ? ` It is in ${using.length} bank${using.length === 1 ? '' : 's'}; those memories become empty.` : '';
    if (busy || !confirm(`Remove ${entry.name} from the list?${note}`)) return;
    saved.entries = saved.entries.filter(other => other !== entry);
    if (loaded && loaded.id === entry.id) loaded = null;
    save();
    if (using.length) {
      using.forEach((set) => { set.slots = set.slots.map(id => (id === entry.id ? null : id)); });
      saveSets();
    }
    checkEdited();
    render();
  }

  // Ends a rename: the name is taken when kept and not empty. Enter, Escape and leaving the field can each end it.
  function endRename(keepText) {
    if (!renaming) return;
    const { id, text, set: isSet } = renaming;
    renaming = null;
    if (isSet) {
      const set = setOf(id);
      const name = text.trim();
      if (set && keepText && name) {
        set.name = name;
        saveSets();
      }
    } else {
      const entry = entryOf(id);
      const name = cleanName(text).trim();
      if (entry && keepText && name && name !== entry.name) {
        entry.name = name;
        entry.text = withName(entry.text, name);
        save();
        // The loaded entry's name is the header's: renaming it is no edit.
        if (entry === loadedEntry()) setName(name);
      }
    }
    checkEdited();
    render();
  }

  function startRename(item, isSet = false) {
    renaming = { id: item.id, text: item.name, set: isSet };
    renderBody();
    const input = view.list.querySelector('.pr-name-input');
    input.focus();
    input.select();
  }

  function nameInput(label) {
    const input = el('input', { type: 'text', class: 'pr-name-input', 'aria-label': label, maxlength: String(NAME_MAX), autocomplete: 'off' });
    input.value = renaming.text;
    input.addEventListener('input', () => { renaming.text = input.value; });
    input.addEventListener('keydown', (event) => {
      if (event.key === 'Enter' || event.key === 'Escape') {
        event.preventDefault();
        endRename(event.key === 'Enter');
      }
    });
    input.addEventListener('blur', () => endRename(true));
    return input;
  }

  // ↻ on the loaded entry's rows while it is edited (its list row and its memory rows in banks); an empty cell elsewhere.
  const updateButton = (entry, isLoaded) => (isLoaded && edited
    ? button({ class: 'pr-icon pr-update', 'aria-label': `Update ${entry.name}`, title: 'Store the current settings in this preset', text: '↻' }, () => updateEntry(entry))
    : el('span'));
  const isRenaming = (item, isSet) => !!renaming && renaming.set === isSet && renaming.id === item.id;
  const renameButton = (item, isSet) => button({ class: 'pr-icon', 'aria-label': `Rename ${isSet ? 'bank ' : ''}${item.name}`, title: 'Rename', text: '✎' }, () => startRename(item, isSet));

  const checkMark = checked => el('span', { class: 'pr-check', text: checked ? '✓' : '' });
  const checkButton = (text, checked, onTap) => button({ class: 'pr-name', 'aria-pressed': String(checked), text }, onTap);

  // While picking, a tap on a row puts the entry in the memory picked, and the row has no other tools. While choosing
  // for Export, a tap checks or unchecks it, and a ✓ marks it.
  function row(entry, current) {
    const isSelected = selecting ? selecting.ids.has(entry.id) : entry === current;
    let name;
    let tools = [];
    if (picking) name = button({ class: 'pr-name', text: entry.name }, () => assign(entry));
    else if (selecting) name = checkButton(entry.name, isSelected, () => toggle(entry.id));
    else if (isRenaming(entry, false)) name = nameInput('Preset name');
    else name = button({ class: 'pr-name', text: `${entry.name}${isSelected && edited ? ' *' : ''}` }, () => load(entry));
    if (selecting) {
      tools = [checkMark(isSelected)];
    } else if (!picking) {
      tools = [
        updateButton(entry, isSelected),
        renameButton(entry, false),
        button({ class: 'pr-icon pr-remove', 'aria-label': `Remove ${entry.name}`, title: 'Remove from the list', text: '×' }, () => remove(entry))
      ];
    }
    const node = el('div', { class: `pr-entry${picking ? ' is-pick' : ''}${selecting ? ' is-check' : ''}${isSelected ? ' is-selected' : ''}` },
      name,
      button({ class: 'pr-amp', 'aria-label': `Show only ${entry.amp}`, title: `Show only ${entry.amp}`, text: entry.amp }, () => {
        ampFilter = ampFilter === entry.amp ? null : entry.amp;
        renderList();
      }),
      ...tools);
    if (isSelected && !selecting) node.setAttribute('aria-current', 'true');
    return node;
  }

  // Export's row for what plays now when it is no unchanged entry.
  function nowRow(now) {
    return el('div', { class: `pr-entry is-check${now.checked ? ' is-selected' : ''}` },
      checkButton(`What plays now: ${now.name}`, now.checked, () => {
        now.checked = !now.checked;
        render();
      }),
      el('span', { class: 'pr-amp', text: now.amp }),
      checkMark(now.checked));
  }

  function renderList() {
    const current = picking ? entryOf(setOf(picking.setId).slots[picking.slot - 1]) : loadedEntry();
    const match = query.trim().toLowerCase();
    const shown = saved.entries.filter(entry => (!ampFilter || entry.amp === ampFilter)
      && (entry.name.toLowerCase().includes(match) || entry.amp.toLowerCase().includes(match)));
    // An amp filter also shows on a short list, so it can be cleared.
    view.search.hidden = saved.entries.length < SEARCH_FROM && !ampFilter;
    view.ampChip.hidden = !ampFilter;
    view.ampChip.textContent = `${ampFilter} ×`;
    view.count.textContent = `${shown.length} / ${saved.entries.length}`;
    const now = selecting && selecting.now ? [nowRow(selecting.now)] : [];
    view.list.replaceChildren(...now, ...(saved.entries.length ? shown.map(entry => row(entry, current)) : [
      el('p', { class: 'pr-hint', text: 'Import preset files — several at once, if you like.' }),
      el('p', { class: 'pr-hint', text: '+ Add keeps what plays now, for example a result of the AI screen.' })
    ]));
    view.list.querySelectorAll('button').forEach((node) => { node.disabled = busy; });
  }

  // Sets mode. The sets are listed with their count of filled memories; the open one also shows its five memories.

  function newSet() {
    const names = new Set(memorySets.sets.map(set => set.name));
    let number = memorySets.sets.length + 1;
    while (names.has(`Bank ${number}`)) number += 1;
    const set = { id: uuid(), name: `Bank ${number}`, slots: SLOTS.map(() => null), time: now() };
    memorySets.sets.unshift(set);
    saveSets();
    openSet = set.id;
    startRename(set, true);
  }

  function removeSet(set) {
    if (busy || !confirm(`Remove the bank ${set.name}?`)) return;
    memorySets.sets = memorySets.sets.filter(other => other !== set);
    if (openSet === set.id) openSet = null;
    saveSets();
    render();
  }

  function setSlot(set, slot, id) {
    set.slots[slot - 1] = id;
    saveSets();
  }

  function assign(entry) {
    setSlot(setOf(picking.setId), picking.slot, entry.id);
    picking = null;
    render();
  }

  // The file holds the preset texts as they are in the list, so an import finds the very same entries.
  function bankText(set) {
    const slots = SLOTS.map(slot => ({ slot, preset: (entryOf(set.slots[slot - 1]) || {}).text || null }));
    return JSON.stringify({ format: SET_FORMAT, version: 1, name: set.name, slots }, null, 1) + '\n';
  }

  // A bank file becomes a new bank; its presets are listed unless the list has them already. A file with a preset the
  // app cannot load is refused as a whole. The bank imported, or the one it matches, is opened.
  function addBank(json, result) {
    const presets = json.version === 1 && Array.isArray(json.slots) && json.slots.length === SLOTS.length
      ? json.slots.map(entry => (entry && typeof entry.preset === 'string' ? entry.preset : null))
      : null;
    if (!presets) throw new Error('not a bank');
    presets.forEach(preset => preset && describe(preset));
    const slots = presets.map(preset => (preset ? ((findText(preset) || add(preset)) || {}).id || null : null));
    const name = String(json.name || '').trim().slice(0, NAME_MAX) || 'Bank';
    const same = memorySets.sets.find(set => set.name === name && set.slots.every((id, index) => id === slots[index]));
    if (same) {
      result.same += 1;
      openSet = same.id;
      return;
    }
    const set = { id: uuid(), name, slots, time: now() };
    memorySets.sets.unshift(set);
    openSet = set.id;
    result.banks += 1;
  }

  async function importSets() {
    const picked = await pickTexts('.json,application/json,.txt,text/plain');
    if (!picked.length) return;
    report(addFiles(picked), 'banks');
    render();
  }

  const filledSlots = set => SLOTS.filter(slot => entryOf(set.slots[slot - 1]));

  // Ends a waiting save; the strip recalls again.
  function disarm() {
    if (!armed) return;
    armed = null;
    disarmMemories();
  }

  function cancelArmed() {
    disarm();
    render();
  }

  // SAVE TO AMP: in the presets mode the strip waits for the memory that what plays now goes to; in the banks mode it
  // shows which memories the open bank writes, until SAVE in the banner.
  function armSave() {
    if (mode === 'sets') {
      const set = setOf(openSet);
      armed = { kind: 'bank', setId: set.id, slots: filledSlots(set) };
      armMemories({ slots: armed.slots, pick: false });
    } else {
      armed = { kind: 'save' };
      armMemories({
        slots: SLOTS,
        pick: true,
        onPick: (slot) => {
          armed = null;
          render();
          run(`save:${slot}`);
        }
      });
    }
    render();
  }

  async function saveSetToAmp() {
    const set = setOf(openSet);
    disarm();
    if (!set || busy) return;
    await withBusy(() => saveSet(set.name, set.slots.map(id => (entryOf(id) || {}).text || null)));
    checkEdited();
    render();
  }

  // A banner's two lines: what a tap does, and on the second line what it is about (a name reads best on its own line).
  function bannerLines() {
    if (selecting) {
      const count = selectedFiles().length;
      return [`Choose ${mode === 'sets' ? 'banks' : 'presets'}`, count ? `${count} selected` : 'tap to check'];
    }
    if (picking) return [`Tap a preset for memory ${picking.slot}`, `of “${setOf(picking.setId).name}”`];
    if (armed.kind === 'bank') {
      const set = setOf(armed.setId);
      const kept = SLOTS.filter(slot => !armed.slots.includes(slot));
      let where = `in memories ${armed.slots.join(', ')} (${kept.join(', ')} kept)`;
      if (!kept.length) where = 'in all five memories';
      else if (armed.slots.length === 1) where = `in memory ${armed.slots[0]} (${kept.join(', ')} kept)`;
      return [`Store “${set.name}”`, where];
    }
    let name = '';
    try {
      name = describe(currentText()).name;
    } catch {
      // No settings to describe: the banner names none.
    }
    return ['Tap a memory below to store', name ? `“${name}”` : 'what plays now'];
  }

  // A memory row works as the preset's list row: a tap on the name loads it, and the loaded one shows * and ↻ when
  // edited. ⇄ picks another preset for the memory, × empties it. An empty memory is one button over the whole row, its
  // number included (outlined: a save leaves that memory as it is on the amp), and a tap on it picks a preset.
  function slotRow(set, slot, current) {
    const entry = entryOf(set.slots[slot - 1]);
    const isLoaded = !!entry && entry === current;
    const startPick = () => {
      picking = { setId: set.id, slot };
      render();
    };
    const number = el('span', { class: 'pr-memory-number', text: String(slot) });
    if (!entry) {
      const pick = button({ class: 'pr-memory-pick', 'aria-label': `Memory ${slot}: empty` }, startPick);
      pick.append(number, el('span', { text: 'Tap to pick a preset' }));
      return el('div', { class: 'pr-memory is-empty' }, pick);
    }
    return el('div', { class: isLoaded ? 'pr-memory is-selected' : 'pr-memory' },
      number,
      button({ class: 'pr-name', 'aria-label': `Memory ${slot}: ${entry.name}`, text: `${entry.name}${isLoaded && edited ? ' *' : ''}` }, () => load(entry)),
      el('span', { class: 'pr-memory-amp', text: entry.amp }),
      updateButton(entry, isLoaded),
      button({ class: 'pr-icon', 'aria-label': `Choose preset for memory ${slot}`, title: 'Choose another preset', text: '⇄' }, startPick),
      button({ class: 'pr-icon pr-remove', 'aria-label': `Clear memory ${slot}`, title: 'Empty this memory (the preset stays in the list)', text: '×' }, () => {
        setSlot(set, slot, null);
        render();
      }));
  }

  function setRows(set) {
    const isOpen = set.id === openSet;
    const filled = set.slots.filter(id => entryOf(id)).length;
    // While choosing for Export the banks stay closed, and a tap checks one.
    if (selecting) {
      const checked = selecting.ids.has(set.id);
      return [el('div', { class: `pr-set is-check${checked ? ' is-selected' : ''}` },
        checkButton(`▸ ${set.name}`, checked, () => toggle(set.id)),
        el('span', { class: 'pr-count', text: `${filled}/${SLOTS.length}` }),
        checkMark(checked))];
    }
    const head = el('div', { class: isOpen ? 'pr-set is-selected' : 'pr-set' },
      isRenaming(set, true)
        ? nameInput('Bank name')
        : button({ class: 'pr-name', 'aria-expanded': String(isOpen), text: `${isOpen ? '▾' : '▸'} ${set.name}` }, () => {
          openSet = isOpen ? null : set.id;
          render();
        }),
      el('span', { class: 'pr-count', text: `${filled}/${SLOTS.length}` }),
      renameButton(set, true),
      button({ class: 'pr-icon pr-remove', 'aria-label': `Remove bank ${set.name}`, title: 'Remove the bank', text: '×' }, () => removeSet(set)));
    return isOpen ? [head, ...SLOTS.map(slot => slotRow(set, slot, loadedEntry()))] : [head];
  }

  function renderSets() {
    view.search.hidden = true;
    view.list.replaceChildren(...(memorySets.sets.length ? memorySets.sets.flatMap(setRows) : [
      el('p', { class: 'pr-hint', text: '+ New makes a bank: one preset of the list for each of the five amp memories.' }),
      el('p', { class: 'pr-hint', text: 'Save to amp then saves them all; an empty memory is left as it is.' })
    ]));
    view.list.querySelectorAll('button').forEach((node) => { node.disabled = busy; });
  }

  const renderBody = () => (mode === 'sets' && !picking ? renderSets() : renderList());

  function setMode(next) {
    disarm();
    mode = next;
    picking = null;
    selecting = null;
    render();
  }

  function render() {
    if (!view) return;
    connected = isConnected();
    const sets = mode === 'sets';
    const open = setOf(openSet);
    // A waiting save ends when the amp goes, and a bank's when what it shows changed (another bank, a memory edited).
    const bankChanged = armed && armed.kind === 'bank'
      && (!open || armed.setId !== open.id || filledSlots(open).join() !== armed.slots.join());
    if (armed && (!connected || bankChanged)) disarm();

    // While a preset is picked for a bank's memory, the tabs still switch (which ends the pick); the actions wait. While
    // choosing for Export, only Export (which ends the choice) and the tabs stay on.
    view.presetTools.hidden = sets;
    view.presetTools.querySelectorAll('button').forEach((node) => { node.disabled = !!selecting && node !== view.exportFile; });
    view.exportFile.setAttribute('aria-pressed', String(!!selecting));
    if (view.tabs) {
      view.tabs.forEach(tab => tab.setAttribute('aria-selected', String(tab.dataset.mode === mode)));
      view.bankTools.hidden = !sets;
      view.bankTools.querySelectorAll('button').forEach((node) => { node.disabled = !!picking || (!!selecting && node !== view.exportSet); });
      view.exportSet.setAttribute('aria-pressed', String(!!selecting));
      if (!picking && !selecting) view.exportSet.disabled = !memorySets.sets.length;
    }

    // The bottom: the amp's actions, or the banner of a waiting save, of a pick or of Export's choice.
    const banner = armed || picking || selecting;
    view.bar.hidden = !!banner;
    view.banner.hidden = !banner;
    view.toAmp.disabled = !connected || (sets && !(open && filledSlots(open).length));
    view.toAmp.setAttribute('aria-label', sets ? 'Save bank to amp' : 'Save to amp memory');
    [view.backup, view.restore].forEach((node) => { node.disabled = !connected; });
    if (banner) {
      view.bannerText.replaceChildren(...bannerLines().map(line => el('span', { class: 'pr-banner-line', text: line })));
      view.bannerSave.hidden = !armed || armed.kind !== 'bank';
      const none = !!selecting && !selectedFiles().length;
      view.bannerSend.hidden = !selecting || !canShare();
      view.bannerFiles.hidden = !selecting;
      [view.bannerSend, view.bannerFiles].forEach((node) => { node.disabled = none; });
      let cancel = 'Cancel save';
      if (picking) cancel = 'Cancel pick';
      else if (selecting) cancel = 'Cancel export';
      view.bannerCancel.setAttribute('aria-label', cancel);
    }
    if (!renaming) renderBody();
  }

  function build(host) {
    document.head.append(el('link', { rel: 'stylesheet', href: new URL('./presets.css', import.meta.url).href }));
    const text = (props, onClick) => button({ class: 'pr-text', ...props }, onClick);
    const searchInput = el('input', { type: 'search', 'aria-label': 'Search presets', placeholder: 'Search…', autocomplete: 'off' });
    searchInput.addEventListener('input', () => {
      query = searchInput.value;
      if (!renaming) renderList();
    });
    const count = el('span', { class: 'pr-count' });
    const ampChip = button({ class: 'pr-chip', 'aria-label': 'Clear amp filter' }, () => {
      ampFilter = null;
      renderList();
    });
    const presetTools = el('div', { class: 'pr-tools' },
      text({ 'aria-label': 'Add', title: 'Keep what plays now in the list', text: '+ Add' }, addCurrent),
      text({ text: 'Import' }, importFiles),
      text({ text: 'Export', title: 'Send or save presets as files' }, startSelect));
    const toAmp = text({ text: 'Save to amp' }, armSave);
    const backup = text({ text: 'Backup' }, () => run('backup'));
    const restore = text({ text: 'Restore' }, () => run('restore'));
    const bannerLabel = el('span', { class: 'pr-banner-text' });
    const bannerSave = button({ class: 'pr-banner-button', 'aria-label': 'Save the bank now', text: 'Save' }, saveSetToAmp);
    const bannerSend = button({ class: 'pr-banner-button', 'aria-label': 'Send files', title: 'Send to another app (chat, mail)', text: 'Send' }, sendSelected);
    const bannerFiles = button({ class: 'pr-banner-button', 'aria-label': 'Save files', title: 'Save as files', text: 'Save' }, saveSelected);
    // Cancel ends what the banner waits for: a pick, Export's choice, or a save.
    const bannerCancel = button({ class: 'pr-banner-button', text: 'Cancel' }, () => {
      if (selecting) {
        selecting = null;
        render();
      } else if (picking) {
        picking = null;
        render();
      } else {
        cancelArmed();
      }
    });
    view = {
      top: el('div', { class: 'pr-top' }),
      presetTools,
      search: el('div', { class: 'pr-search' }, searchInput, ampChip, count),
      count,
      ampChip,
      list: el('div', { class: 'pr-list' }),
      // The amp's actions, and in their place the banner of a waiting save or of a pick.
      bar: el('div', { class: 'pr-bar' }, toAmp, el('span', { class: 'pr-gap' }), backup, restore),
      banner: el('div', { class: 'pr-banner' }, bannerLabel, bannerSave, bannerSend, bannerFiles, bannerCancel),
      bannerText: bannerLabel,
      bannerSave,
      bannerSend,
      bannerFiles,
      exportFile: presetTools.lastChild,
      bannerCancel,
      toAmp,
      backup,
      restore
    };

    // With banks: the tabs on the left of the top row, and the banks' own actions in place of the presets' ones.
    if (saveSet) {
      view.tabs = [['presets', 'Presets'], ['sets', 'Banks']].map(([key, label]) => {
        const tab = button({ class: 'pr-tab', role: 'tab', 'aria-selected': String(key === mode), text: label }, () => setMode(key));
        tab.dataset.mode = key;
        return tab;
      });
      view.exportSet = text({ 'aria-label': 'Export banks', title: 'Send or save banks as files', text: 'Export' }, startSelect);
      view.bankTools = el('div', { class: 'pr-tools' },
        text({ 'aria-label': 'New bank', text: '+ New' }, newSet),
        text({ 'aria-label': 'Import banks', text: 'Import' }, importSets),
        view.exportSet);
      view.top.append(el('div', { class: 'pr-tabs', role: 'tablist', 'aria-label': 'Presets or banks' }, ...view.tabs), presetTools, view.bankTools);
    } else {
      view.top.append(el('span', { class: 'pr-gap' }), presetTools);
    }

    host.replaceChildren(el('section', { class: 'pr-screen', 'aria-label': 'Presets' },
      view.top,
      view.search,
      view.list,
      view.bar,
      view.banner));
  }

  return {
    // The page is shown: built on the first showing, refreshed on later ones.
    open(host) {
      if (!view) build(host);
      checkEdited();
      render();
    },
    // Another screen is shown: a waiting save, and Export's choice, end.
    cancelArmed() {
      if (!armed && !selecting) return;
      selecting = null;
      cancelArmed();
    },
    // Files another app shared to this one (the installed app's share target), taken as an Import of several files.
    // The banks tab shows when banks came.
    receive(files) {
      const result = addFiles(files);
      report(result, result.banks ? 'banks' : 'presets');
      if (result.banks && saveSet) setMode('sets');
      else render();
    },
    // The settings or the connection changed. Renders only when what the screen shows changed.
    update() {
      if (!view) return;
      const before = [edited, connected, loaded && loaded.id];
      checkEdited();
      const after = [edited, isConnected(), loaded && loaded.id];
      if (before.some((value, index) => value !== after[index])) render();
    }
  };
}
