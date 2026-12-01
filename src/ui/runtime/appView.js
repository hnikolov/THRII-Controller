import { AmpView } from './ampView.js';
import { MemoryView } from './memoryView.js';
import { ModuleView } from './moduleView.js';
import { createTapTimer, tapValue } from './tapTempo.js';
import { defaultsForType, knobToValue, nextFamilyModel } from './viewModel.js';

// A status message stays 2 s, longer when long enough to need reading (70 ms per character beyond 30), at most 8 s.
export function statusShownMs(text) {
  return Math.min(8000, 2000 + Math.max(0, text.length - 30) * 70);
}

// The messages of a failure: every one the app makes says 'failed' or 'did not' (Import failed: …, memory 4 did not
// verify …). They get a red edge.
export const isFailureStatus = text => /\bfailed\b|\bdid not\b/i.test(text);

// Whole runtime tree. Built once; update() applies a view model. User actions become intents here.
export class AppView {
  constructor(layout, intents) {
    this.layout = layout;
    this.intents = intents;
    this.model = null;
    this.modules = new Map();
    // Page hosts by key, and the key of the page shown instead of the knob area (null: the knobs). View state only.
    this.pages = new Map();
    this.shownPage = null;
    this.memory = new MemoryView({
      pages: layout.pages,
      onPage: key => this.showPage(key),
      onSelectSlot: slot => this.intents.selectSlot(slot),
      onConnect: connected => (connected ? this.intents.disconnect() : this.intents.connect()),
      onName: name => this.intents.setPresetName(name)
    });
    this.statusTimer = null;
    this.build();
  }

  build() {
    const { layout } = this;
    this.root = document.createElement('main');
    this.root.className = 'thr-app';
    this.root.append(this.memory.buildTop());

    const body = document.createElement('div');
    body.className = 'ui-body';
    this.body = body;

    this.amp = new AmpView({
      ampGroups: layout.ampGroups,
      ampVoices: layout.ampVoices,
      cabinets: layout.cabinets,
      knobs: layout.amp.knobs
    }, {
      onModel: name => this.selectModel(name),
      onFamily: () => this.cycleAmpFamily(),
      onCabinet: name => this.selectCabinet(name),
      onKnob: (index, percent) => this.setKnob(null, index, percent)
    });
    this.amp.mount(body);

    layout.rows.forEach((row) => {
      const rowEl = document.createElement('div');
      if (row.type === 'dual') {
        rowEl.className = 'module-row dual';
        row.modules.forEach(config => this.mountModule(rowEl, config));
      } else {
        rowEl.className = 'module-row';
        this.mountModule(rowEl, row.module);
      }
      body.append(rowEl);
    });

    this.status = document.createElement('div');
    this.status.className = 'status-toast';
    this.status.setAttribute('role', 'status');
    this.status.hidden = true;
    // A tap on the message hides it at once.
    this.status.addEventListener('click', () => this.setStatus(''));
    layout.pages.forEach(({ key }) => {
      const host = document.createElement('div');
      host.className = 'ui-page is-hidden';
      this.pages.set(key, host);
    });
    this.root.append(body, ...this.pages.values(), this.memory.buildFooter(), this.status);
  }

  // A tab of the top strip: shows its page in place of the knob area, or (key null) the knob area. The one shown stays
  // as it is. The shell fills a page; it is told on every showing, so the content can be built once and refreshed.
  showPage(key) {
    if (key === this.shownPage) return;
    this.shownPage = key;
    this.body.classList.toggle('is-hidden', this.shownPage !== null);
    this.pages.forEach((host, pageKey) => host.classList.toggle('is-hidden', pageKey !== this.shownPage));
    this.memory.setPage(this.shownPage);
    this.intents.showPage(key);
    if (this.shownPage) this.intents.openPage(key, this.pages.get(key));
  }

  // Shell-driven feedback (operation progress, results, errors): an ink band on the memory strip, over the bottom band
  // of the screen, gone after a while (longer for a long text) or at a tap on it.
  setStatus(text) {
    clearTimeout(this.statusTimer);
    this.status.textContent = text;
    this.status.hidden = !text;
    this.status.classList.toggle('is-failure', !!text && isFailureStatus(text));
    if (text) this.statusTimer = setTimeout(() => { this.status.hidden = true; }, statusShownMs(text));
  }

  // Shell-driven: while a long operation runs (import, save, restore) the controls do not take input.
  setBusy(busy) {
    this.root.classList.toggle('is-busy', busy);
  }

  mountModule(parent, config) {
    const tapTimer = config.tap ? createTapTimer() : null;
    const view = new ModuleView(config, {
      onTap: () => this.tapTempo(config, tapTimer.tap()),
      onKnob: (index, percent) => this.setKnob(config.key, index, percent),
      onEnable: next => this.setEnable(config.key, next),
      onUnit: name => this.selectUnit(config, name)
    }).mount(parent);
    this.modules.set(config.key, view);
  }

  update(model) {
    this.model = model;
    this.amp.update(model.amp);
    this.modules.forEach((view, key) => view.update(model.modules[key]));
    this.memory.update(model.memory);
  }

  // User actions become intents; the store marks the memory as modified.
  setKnob(moduleKey, index, percent) {
    const knobs = moduleKey ? this.model.modules[moduleKey].knobs : this.model.amp.knobs;
    const ref = knobs[index] && knobs[index].ref;
    if (!ref) return;
    this.intents.setParam(ref, knobToValue(ref, percent));
  }

  setEnable(moduleKey, next) {
    const ref = this.model.modules[moduleKey].enableRef;
    if (!ref) return;
    this.intents.setParam(ref, next);
  }

  // The second and later taps of a run set the tapped interval, through the same intent as a knob turn.
  tapTempo(config, intervalMs) {
    const ref = this.model.modules[config.key].tapRef;
    if (!ref || intervalMs === null) return;
    this.intents.setParam(ref, tapValue(intervalMs, config.tap.fullScaleMs));
  }

  selectModel(name) {
    const unitId = this.model.amp.unitId;
    if (unitId === null) return;
    this.intents.selectUnit(unitId, name);
  }

  // The LED tap steps to the next amp family, keeping the model's position in it.
  cycleAmpFamily() {
    const unitId = this.model.amp.unitId;
    const next = nextFamilyModel(this.model.amp.modelName);
    if (unitId === null || !next) return;
    this.intents.selectUnit(unitId, next);
  }

  selectCabinet(name) {
    const ref = this.model.amp.cabinet.ref;
    const index = this.layout.cabinets.indexOf(name);
    if (!ref || index < 0) return;
    this.intents.setParam(ref, index);
  }

  // A type pick switches the module on (the defaults and the enable go to the amp after the select frames).
  selectUnit(config, name) {
    const module = this.model.modules[config.key];
    if (module.unitId === null) return;
    this.intents.selectUnit(module.unitId, name, defaultsForType(config, name), module.enableRef);
  }

  mount(parent) {
    parent.replaceChildren(this.root);
    return this;
  }
}
