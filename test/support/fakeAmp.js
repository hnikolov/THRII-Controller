import { toHex, writeU32LE } from '../../src/core/bytes.js';
import { buildCommandFrameFromRawPayload } from '../../src/protocol/builders.js';
import { parseIncomingThrFrame } from '../../src/protocol/frames.js';
import { boot } from '../../src/app/boot.js';
import { loadInboundFrames } from './transcripts.js';

export const until = async (condition, label) => {
  for (let i = 0; i < 300; i += 1) {
    if (condition()) return;
    await new Promise(resolve => setTimeout(resolve, 10));
  }
  throw new Error('timed out waiting for ' + label);
};

// A USB MIDI port pair standing in for the amp. sent holds every frame written (hex); onSend(frame, count) lets a test
// answer; deliver(frames) sends frames to the app; unplug() reports the port as disconnected.
// install() makes the browser offer this port (and no Bluetooth, so the BLE-first connect falls back to USB).
export function createFakeAmp() {
  const sent = [];
  let onMessage = null;
  let onState = null;
  const amp = {
    sent,
    onSend: () => {},
    deliver: frames => setTimeout(() => frames.forEach(data => onMessage && onMessage({ data })), 0),
    unplug: () => onState({ port: { id: 'out', state: 'disconnected' } }),
    install() {
      Object.defineProperty(navigator, 'bluetooth', { value: undefined, configurable: true });
      Object.defineProperty(navigator, 'requestMIDIAccess', { value: async () => access, configurable: true });
    },
    uninstall() {
      delete navigator.bluetooth;
      delete navigator.requestMIDIAccess;
    }
  };
  const output = {
    id: 'out',
    name: 'THR',
    send(bytes) {
      sent.push(toHex(Uint8Array.from(bytes)));
      amp.onSend(Uint8Array.from(bytes), sent.length);
    }
  };
  const input = {
    id: 'in',
    name: 'THR',
    addEventListener(type, fn) { onMessage = fn; },
    removeEventListener() { onMessage = null; }
  };
  const access = {
    outputs: new Map([['o', output]]),
    inputs: new Map([['i', input]]),
    addEventListener(type, fn) { onState = fn; },
    removeEventListener() { onState = null; }
  };
  return amp;
}

// The frames the amp answers a dump request with, for a patch: opcode 01 and the length, the 16-byte dump header, the
// patch, in pieces of 256 bytes on group 1.
function dumpFramesFor(patch) {
  const payload = Uint8Array.of(...writeU32LE(1), ...writeU32LE(patch.length + 16), ...writeU32LE(0), ...writeU32LE(0), ...writeU32LE(1), ...writeU32LE(0), ...patch);
  const frames = [];
  for (let offset = 0; offset < payload.length; offset += 256) {
    const chunk = payload.subarray(offset, offset + 256);
    frames.push(buildCommandFrameFromRawPayload(chunk, { group: 1, counter: 0x20 + frames.length, pc: frames.length, lastValidIndex: chunk.length - 1 }));
  }
  return frames;
}

// A booted app with stubbed file dialogs and confirm, for driving the runtime through its DOM.
// presetSources goes to boot as it is (the plug-in hook of the pages). presets() presses a button of the Presets page
// by its spoken name, or its label when it has none, showing the page first; 'Save to THR memory N' presses Save to
// amp and then memory N on the armed memory strip. page() presses a tab of the top strip by its label or spoken name ('Amp settings' for the knobs).
// files.next is the file (or a list of files, for Import) the next pick returns; files.saved collects the downloads.
// files.shared collects each share (a list of files); files.shareResult is what a share resolves to, files.canShare
// whether the browser can share files.
// With connect: the fake amp answers the activation and every dump request (Actual and memories) with the captured
// Actual dump, and the app is connected and filled before this resolves. With takesUploads the fake amp behaves like
// the real one for an upload to the Actual settings: it then answers Actual reads with the uploaded patch; and for an
// upload to a memory: a recall of that memory then makes the uploaded patch the Actual settings.
export async function bootApp({ connect = false, takesUploads = false, presetSources = {} } = {}) {
  const container = document.createElement('div');
  document.body.append(container);
  const files = {
    next: null,
    saved: [],
    pickText: async () => files.next,
    pickTexts: async () => [].concat(files.next || []),
    download: (name, text) => files.saved.push({ name, text }),
    choose: async name => ({ write: async text => { files.saved.push({ name, text }); } }),
    shared: [],
    shareResult: 'shared',
    canShare: true,
    canShareFiles: () => files.canShare,
    shareFiles: async (list) => {
      files.shared.push(list);
      return files.shareResult;
    }
  };
  const confirms = [];
  const labels = [];
  const amp = createFakeAmp();
  const app = await boot(container, {
    sleep: async () => {},
    files,
    presetSources,
    confirm: text => { confirms.push(text); return true; }
  });

  const helpers = {
    app,
    amp,
    container,
    files,
    confirms,
    labels,
    status: () => container.querySelector('.status-toast').textContent,
    knob: label => container.querySelector(`[aria-label="${label} control"]`),
    nameBox: () => container.querySelector('[aria-label="User memory label"]'),
    presets(label) {
      const pageButton = container.querySelector('.strip-page-button[aria-label="Presets"]');
      if (pageButton.getAttribute('aria-pressed') !== 'true') pageButton.click();
      const press = name => [...container.querySelectorAll('.pr-screen button')]
        .find(button => (button.getAttribute('aria-label') || button.textContent) === name).click();
      if (label.startsWith('Save to THR memory')) {
        press('Save to amp memory');
        container.querySelector(`.footer-memory-button[aria-label="Save to memory ${label.split(' ').pop()}"]`).click();
        return;
      }
      press(label);
    },
    page(label) {
      [...container.querySelectorAll('.strip-page-button')]
        .find(button => button.textContent === label || button.getAttribute('aria-label') === label).click();
    },
    // The Presets list lives in the browser's storage; it is cleared here, so no test sees another's entries. A test
    // that checks the list over a reload boots the second app before cleaning up the first.
    cleanup() {
      app.disconnect();
      amp.uninstall();
      container.remove();
      localStorage.removeItem('thrii.presets');
      localStorage.removeItem('thrii.memorySets');
    }
  };

  if (connect) {
    const [identityReply] = await loadInboundFrames('/test/fixtures/transcripts/activation_req_resp.txt');
    const dumpFrames = await loadInboundFrames('/test/fixtures/transcripts/actual_dump.txt');
    amp.install();
    let uploading = [];
    let actualFrames = dumpFrames;
    const memories = {};
    app.transports.bus.on('raw:out', ({ bytes, label }) => {
      labels.push(label);
      if (label === 'TX THR activation 1/4') amp.deliver([identityReply]);
      const upload = label.match(/^TX (import upload|save memory (\d)) (\d+)\/(\d+)$/);
      if (takesUploads && upload) {
        const [index, count] = [Number(upload[3]), Number(upload[4])];
        if (index === 1) uploading = [];
        else uploading.push(...parseIncomingThrFrame(bytes, 'app').decodedPayload);
        if (index === count && upload[2]) memories[upload[2]] = dumpFramesFor(Uint8Array.from(uploading));
        else if (index === count) actualFrames = dumpFramesFor(Uint8Array.from(uploading));
      }
      const recall = label.match(/^TX memory slot (\d)$/);
      if (recall && memories[recall[1]]) actualFrames = memories[recall[1]];
      if (label === 'TX sync: actual dump') amp.deliver(actualFrames);
      if (label.startsWith('TX read memory')) amp.deliver(dumpFrames);
    });
    container.querySelector('.strip-button').click();
    await until(() => helpers.knob('MASTER').getAttribute('aria-valuenow') !== null, 'the first dump');
    labels.length = 0;
  }
  return helpers;
}
