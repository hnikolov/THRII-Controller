import { it, assertEqual, assertDeepEqual, assertTrue } from '../support/assert.js';
import { bootApp, until } from '../support/fakeAmp.js';
import { flags } from '../../src/core/flags.js';

const sample = async name => ({ name: `${name}.thrl6p`, text: await (await fetch('/test/fixtures/presets/' + encodeURIComponent(name) + '.thrl6p')).text() });
const statusHas = (app, text) => until(() => app.status().includes(text), `status "${text}" (got "${app.status()}")`);

// Boots with the sets mode on (flags.memorySets) and the presets listed.
async function bootWithSets(options, names) {
  const before = flags.memorySets;
  flags.memorySets = true;
  let app;
  try {
    app = await bootApp(options);
  } finally {
    flags.memorySets = before;
  }
  app.files.next = await Promise.all(names.map(sample));
  app.presets('Import');
  await statusHas(app, `Added ${names.length} presets`);
  return app;
}

const find = (app, name) => [...app.container.querySelectorAll('.pr-screen button')]
  .find(button => (button.getAttribute('aria-label') || button.textContent) === name);
// The sets as lines: '> ' for the open one, its name and count; under the open one its memories.
const setLines = app => [...app.container.querySelectorAll('.pr-set, .pr-memory')].map(row => (row.classList.contains('pr-set')
  ? `${row.classList.contains('is-selected') ? '> ' : ''}${row.querySelector('.pr-name').textContent} ${row.querySelector('.pr-count').textContent}`
  : `  ${row.querySelector('.pr-memory-number').textContent} ${row.classList.contains('is-empty') ? '-' : row.querySelector('.pr-name').textContent}`));
const rename = (app, name) => {
  const input = app.container.querySelector('.pr-name-input');
  input.value = name;
  input.dispatchEvent(new Event('input'));
  input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }));
};
const pick = (app, slot, name) => {
  app.container.querySelectorAll('.pr-memory')[slot - 1].querySelector('button').click();
  [...app.container.querySelectorAll('.pr-entry .pr-name')].find(button => button.textContent === name).click();
};

it('memory sets: with the flag off, the Presets page has no tabs', async () => {
  const before = flags.memorySets;
  flags.memorySets = false;
  let app;
  try {
    app = await bootApp();
  } finally {
    flags.memorySets = before;
  }
  try {
    app.page('☰');
    assertEqual(app.container.querySelector('.pr-tab'), null, 'no tabs');
    assertDeepEqual([...app.container.querySelectorAll('.pr-bar button')].map(button => button.textContent),
      ['Save to amp', 'Backup', 'Restore'], 'the amp actions');
  } finally {
    app.cleanup();
  }
});

it('memory sets: a new set is named, its memories picked from the presets list and cleared; it survives a reload', async () => {
  const app = await bootWithSets({}, ['01. EarlyVH', 'walsh-hotel-solo']);
  let reloaded = null;
  try {
    app.presets('Banks');
    assertEqual(find(app, 'Banks').getAttribute('aria-selected'), 'true', 'Banks shown');
    assertDeepEqual([find(app, 'Add').closest('.pr-tools').hidden, find(app, 'New bank').closest('.pr-tools').hidden],
      [true, false], 'the banks actions in place of the presets ones');
    assertEqual(find(app, 'Save bank to amp').disabled, true, 'To amp is off without a set and an amp');

    app.presets('New bank');
    assertEqual(app.container.querySelector('.pr-name-input').value, 'Bank 1', 'named, and the name field open');
    rename(app, 'Gig');
    assertDeepEqual(setLines(app), ['> ▾ Gig 0/5', '  1 -', '  2 -', '  3 -', '  4 -', '  5 -'], 'open and empty');

    const playing = app.nameBox().value;
    find(app, 'Memory 3: empty').click();
    assertDeepEqual([...app.container.querySelectorAll('.pr-banner:not([hidden]) .pr-banner-line')].map(line => line.textContent), ['Tap a preset for memory 3', 'of “Gig”'], 'the pick banner');
    assertDeepEqual([...app.container.querySelectorAll('.pr-entry')].map(row => row.querySelectorAll('button').length), [2, 2], 'pick rows: name and amp only');
    [...app.container.querySelectorAll('.pr-entry .pr-name')].find(button => button.textContent === 'EarlyVH').click();
    pick(app, 1, 'Walsh Hotel Solo');
    assertDeepEqual(setLines(app).slice(0, 4), ['> ▾ Gig 2/5', '  1 Walsh Hotel Solo', '  2 -', '  3 EarlyVH'], 'assigned');
    assertEqual(app.nameBox().value, playing, 'a pick loads nothing');

    // A memory row works as the preset's list row: the name loads it, an edit shows * and ↻, which stores it.
    find(app, 'Memory 3: EarlyVH').click();
    await until(() => app.nameBox().value === 'EarlyVH', 'loaded from the bank');
    assertTrue(find(app, 'Memory 3: EarlyVH').closest('.pr-memory').classList.contains('is-selected'), 'the loaded memory row');
    app.knob('MASTER').dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true }));
    await until(() => find(app, 'Update EarlyVH'), 'the ↻ of the edited preset');
    assertEqual(find(app, 'Memory 3: EarlyVH').textContent, 'EarlyVH *', 'marked as edited');
    find(app, 'Update EarlyVH').click();
    await statusHas(app, 'Updated EarlyVH');
    assertEqual(find(app, 'Memory 3: EarlyVH').textContent, 'EarlyVH', 'stored');

    // ⇄ picks another preset for a filled memory.
    find(app, 'Choose preset for memory 3').click();
    assertDeepEqual([...app.container.querySelectorAll('.pr-banner:not([hidden]) .pr-banner-line')].map(line => line.textContent), ['Tap a preset for memory 3', 'of “Gig”'], 'picking');
    app.presets('Cancel pick');

    find(app, 'Clear memory 1').click();
    assertEqual(setLines(app)[0], '> ▾ Gig 1/5', 'cleared');

    reloaded = await bootApp();
    reloaded.presets('Banks');
    assertDeepEqual(setLines(reloaded), ['▸ Gig 1/5'], 'the bank after a reload, closed');
    const stored = JSON.parse(localStorage.getItem('thrii.memorySets'));
    assertDeepEqual(stored.sets.map(set => [set.name, set.slots.filter(Boolean).length]), [['Gig', 1]], 'stored');
  } finally {
    if (reloaded) reloaded.cleanup();
    app.cleanup();
  }
});

it('memory sets: a removed preset empties its memories; export and import bring a set back without listing a preset twice', async () => {
  const app = await bootWithSets({}, ['01. EarlyVH', 'walsh-hotel-solo']);
  try {
    app.presets('Banks');
    app.presets('New bank');
    rename(app, 'Gig');
    pick(app, 2, 'EarlyVH');
    pick(app, 5, 'Walsh Hotel Solo');

    app.presets('Export banks');
    app.presets('Save files');
    await statusHas(app, 'Exported Gig');
    const file = app.files.saved[app.files.saved.length - 1];
    assertEqual(file.name, 'THR bank Gig.json', 'the file name');
    assertDeepEqual(JSON.parse(file.text).slots.map(entry => !!entry.preset), [false, true, false, false, true], 'the presets in it');

    app.presets('Presets');
    find(app, 'Remove EarlyVH').click();
    assertEqual(app.confirms[app.confirms.length - 1], 'Remove EarlyVH from the list? It is in 1 bank; those memories become empty.', 'asked');
    app.presets('Banks');
    assertDeepEqual(setLines(app).slice(0, 3), ['> ▾ Gig 1/5', '  1 -', '  2 -'], 'memory 2 is empty');

    app.files.next = [{ name: 'THR bank Gig.json', text: file.text }, { name: 'bad.json', text: '{"format":"other"}' }];
    app.presets('Import banks');
    await statusHas(app, 'Added 1 bank and 1 preset; not loadable: bad.json');
    assertDeepEqual(setLines(app).slice(0, 6), ['> ▾ Gig 2/5', '  1 -', '  2 EarlyVH', '  3 -', '  4 -', '  5 Walsh Hotel Solo'], 'imported and open');
    const entries = JSON.parse(localStorage.getItem('thrii.presets')).entries.map(entry => entry.name);
    assertDeepEqual(entries.sort(), ['EarlyVH', 'Walsh Hotel Solo'], 'EarlyVH listed again, Walsh not twice');

    // The same bank again is not added; nor through the Import of the presets mode, which takes bank files too.
    app.files.next = [{ name: 'THR bank Gig.json', text: file.text }];
    app.presets('Import banks');
    await statusHas(app, '1 bank already there');
    app.presets('Presets');
    app.container.querySelector('.status-toast').textContent = '';
    app.files.next = [{ name: 'THR bank Gig.json', text: file.text }];
    app.presets('Import');
    await statusHas(app, '1 bank already there');
    app.presets('Banks');
    assertEqual(setLines(app).filter(line => !line.startsWith('  ')).length, 2, 'the two banks only');

    // A preset file picked under Banks is listed as a preset.
    app.files.next = [await sample('neo-classical-fury')];
    app.presets('Import banks');
    await statusHas(app, 'Added 1 preset');

    find(app, 'Remove bank Gig').click();
    assertEqual(setLines(app).filter(line => !line.startsWith('  ')).length, 1, 'one bank left');
  } finally {
    app.cleanup();
  }
});

it('memory sets: To amp backs up the five memories, uploads each preset of the set, recalls and checks it; empty memories are left', async () => {
  const app = await bootWithSets({ connect: true, takesUploads: true }, ['01. EarlyVH', 'walsh-hotel-solo']);
  try {
    app.presets('Banks');
    app.presets('New bank');
    rename(app, 'Gig');
    pick(app, 1, 'EarlyVH');
    pick(app, 3, 'Walsh Hotel Solo');
    app.labels.length = 0;

    // The banner and the strip show what is written and kept; SAVE is the confirmation.
    app.presets('Save bank to amp');
    assertDeepEqual([...app.container.querySelectorAll('.pr-banner:not([hidden]) .pr-banner-line')].map(line => line.textContent), ['Store “Gig”', 'in memories 1, 3 (2, 4, 5 kept)'], 'the banner');
    assertDeepEqual([...app.container.querySelectorAll('.footer-memory-button')].map(button => (button.classList.contains('is-written') ? 'w' : 'k') + (button.disabled ? '-' : '+')),
      ['w-', 'k-', 'w-', 'k-', 'k-'], 'written and kept, no presses meanwhile');
    assertEqual(app.labels.length, 0, 'nothing sent yet');
    const confirmsBefore = app.confirms.length;
    app.presets('Save the bank now');
    await statusHas(app, 'Gig is on the amp');
    assertEqual(app.confirms.length, confirmsBefore, 'no question');
    assertEqual(app.container.querySelector('.footer-strip').classList.contains('is-target'), false, 'the strip recalls again');
    assertTrue(app.files.saved.some(file => file.name.endsWith('before Gig.json')), 'a backup first');
    const steps = app.labels.map(label => label.replace(/ \d+\/\d+$/, '')).filter((label, index, all) => label !== all[index - 1]);
    assertDeepEqual(steps, [
      'TX read memory 1', 'TX read memory 2', 'TX read memory 3', 'TX read memory 4', 'TX read memory 5',
      'TX sync: actual dump',
      'TX save memory 1', 'TX memory slot 1', 'TX sync: actual dump',
      'TX save memory 3', 'TX memory slot 3', 'TX sync: actual dump'
    ], 'frame order');
    assertEqual(app.nameBox().value, 'Walsh Hotel Solo', 'the last memory written plays');

    // A full bank names no memories.
    [2, 4, 5].forEach(slot => pick(app, slot, 'EarlyVH'));
    app.presets('Save bank to amp');
    assertDeepEqual([...app.container.querySelectorAll('.pr-banner:not([hidden]) .pr-banner-line')].map(line => line.textContent),
      ['Store “Gig”', 'in all five memories'], 'a full bank');
    app.presets('Cancel save');
  } finally {
    app.cleanup();
  }
});

it('memory sets: Export checks the open bank; two banks are sent as two bank files', async () => {
  const app = await bootWithSets({}, ['01. EarlyVH', 'walsh-hotel-solo']);
  try {
    app.presets('Banks');
    app.presets('New bank');
    rename(app, 'Gig');
    pick(app, 1, 'EarlyVH');
    app.presets('New bank');
    rename(app, 'Practice');
    pick(app, 2, 'Walsh Hotel Solo');

    app.presets('Export banks');
    assertDeepEqual(setLines(app), ['> ▸ Practice 1/5', '▸ Gig 1/5'], 'closed, the open one checked');
    find(app, '▸ Gig').click();
    app.presets('Send files');
    await statusHas(app, 'Sent 2 banks');
    const sent = app.files.shared[app.files.shared.length - 1];
    assertDeepEqual(sent.map(file => [file.name, JSON.parse(file.text).format, JSON.parse(file.text).name]),
      [['THR bank Practice.json', 'thrii-memory-set', 'Practice'], ['THR bank Gig.json', 'thrii-memory-set', 'Gig']], 'the bank files');
    assertDeepEqual(setLines(app).slice(0, 1), ['> ▾ Practice 1/5'], 'the banks again, the open one open');
  } finally {
    app.cleanup();
  }
});
