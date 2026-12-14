// Browser file access for the shells. Call pickText straight from a user gesture (a menu pick): browsers open the
// file dialog only then. Resolves to { name, text }, or null when the dialog is cancelled.
export function pickText(accept) {
  return new Promise((resolve, reject) => {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = accept;
    input.addEventListener('cancel', () => resolve(null));
    input.addEventListener('change', () => {
      const file = input.files && input.files[0];
      if (!file) {
        resolve(null);
        return;
      }
      file.text().then(text => resolve({ name: file.name, text }), reject);
    });
    input.click();
  });
}

// Several files at once (same rules as pickText). Resolves to [{ name, text }], empty when the dialog is cancelled.
export function pickTexts(accept) {
  return new Promise((resolve, reject) => {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = accept;
    input.multiple = true;
    input.addEventListener('cancel', () => resolve([]));
    input.addEventListener('change', () => {
      Promise.all([...(input.files || [])].map(file => file.text().then(text => ({ name: file.name, text })))).then(resolve, reject);
    });
    input.click();
  });
}

// Lets the user choose where a file goes (folder and name), in browsers with a save dialog; elsewhere the file becomes
// a download to the browser's download folder. Call it straight from a user gesture: the dialog opens only then.
// The content can come later (a backup is read from the amp after the place is chosen).
// Resolves to { write(text) }, or null when the dialog is cancelled.
export async function choose(name) {
  if (typeof window.showSaveFilePicker !== 'function') return { write: async text => download(name, text) };
  let handle;
  try {
    handle = await window.showSaveFilePicker({ suggestedName: name });
  } catch (err) {
    if (err.name === 'AbortError') return null;
    throw err;
  }
  return {
    async write(text) {
      const writable = await handle.createWritable();
      await writable.write(text);
      await writable.close();
    }
  };
}

export function download(name, text) {
  const url = URL.createObjectURL(new Blob([text], { type: 'application/json' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = name;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 0);
}

// The share menu (Web Share) for files [{ name, text }]. Browsers share only some file types. The Chromium ones
// (Chrome, Edge, Samsung Internet; the only ones with navigator.userAgentData) take no .thrl6p and no .json, but plain
// text, and their canShare cannot tell: it says yes to any file, and share then fails with "Permission denied" (seen
// on Android). There the files go as "<name>.txt", the same text; Import reads a file by its content, so either comes
// back in. Another browser that refuses the real names gets .txt from its next tap on (a share uses up the tap, so it
// cannot be retried at once). Call it straight from a tap, as the share menu opens only then: nothing before
// navigator.share waits. Resolves to 'shared', 'txt' (sent as .txt) or null (cancelled).
let refusesTypes = false;
const asFiles = (list, txt) => list.map(({ name, text }) => new File([text], txt ? `${name}.txt` : name, { type: txt ? 'text/plain' : 'application/json' }));

export function canShareFiles() {
  return typeof navigator.share === 'function' && typeof navigator.canShare === 'function'
    && navigator.canShare({ files: asFiles([{ name: 'a.thrl6p', text: '{}' }], true) });
}

export async function shareFiles(list) {
  const txt = refusesTypes || !!navigator.userAgentData;
  try {
    await navigator.share({ files: asFiles(list, txt) });
    return txt ? 'txt' : 'shared';
  } catch (err) {
    if (err.name === 'AbortError') return null;
    if (err.name === 'NotAllowedError' && !txt) {
      refusesTypes = true;
      throw new Error('this browser refuses .thrl6p and .json files; tap SEND again to send them as .txt');
    }
    throw err;
  }
}
