import { it, assertEqual, assertDeepEqual, assertTrue } from '../support/assert.js';
import { canShareFiles, shareFiles } from '../../src/app/files.js';

// navigator.share, canShare and userAgentData (present: a Chromium browser) replaced on the instance for one test.
async function withBrowser({ chromium, canShare = () => true, share }, test) {
  const keys = ['share', 'canShare', 'userAgentData'];
  const own = keys.map(key => [key, Object.getOwnPropertyDescriptor(navigator, key)]);
  Object.defineProperty(navigator, 'canShare', { configurable: true, value: canShare });
  Object.defineProperty(navigator, 'share', { configurable: true, value: share });
  Object.defineProperty(navigator, 'userAgentData', { configurable: true, value: chromium ? {} : undefined });
  try {
    await test();
  } finally {
    own.forEach(([key, descriptor]) => {
      if (descriptor) Object.defineProperty(navigator, key, descriptor);
      else delete navigator[key];
    });
  }
}

it('files: Chromium browsers share .txt files (their canShare says yes to anything), others the real names; a refusal there means .txt from the next tap', async () => {
  const shared = [];
  const share = async ({ files }) => { shared.push(await Promise.all(files.map(async file => [file.name, file.type, await file.text()]))); };
  // Chrome on Android: canShare takes any file, share refuses all but its own types with "Permission denied".
  const chromeShare = async ({ files }) => {
    if (!files.every(file => file.type === 'text/plain')) throw new DOMException('Permission denied', 'NotAllowedError');
    await share({ files });
  };
  const list = [{ name: 'Lead.thrl6p', text: '{"a":1}' }, { name: 'THR bank Gig.json', text: '{"b":2}' }];

  await withBrowser({ chromium: true, share: chromeShare }, async () => {
    assertEqual(canShareFiles(), true, 'can share');
    assertEqual(await shareFiles(list), 'txt', 'Chromium: shared as .txt');
  });
  await withBrowser({ chromium: false, share }, async () => {
    assertEqual(await shareFiles(list), 'shared', 'elsewhere: shared as they are');
  });
  assertDeepEqual(shared, [
    [['Lead.thrl6p.txt', 'text/plain', '{"a":1}'], ['THR bank Gig.json.txt', 'text/plain', '{"b":2}']],
    [['Lead.thrl6p', 'application/json', '{"a":1}'], ['THR bank Gig.json', 'application/json', '{"b":2}']]
  ], 'the same texts either way');

  const cancel = async () => { throw new DOMException('cancelled', 'AbortError'); };
  await withBrowser({ chromium: false, share: cancel }, async () => {
    assertEqual(await shareFiles(list), null, 'cancelled');
  });
  await withBrowser({ chromium: false, canShare: () => false, share }, async () => {
    assertEqual(canShareFiles(), false, 'no file type taken: no SEND');
  });

  // Last: the refusal is remembered for the rest of the session.
  await withBrowser({ chromium: false, share: chromeShare }, async () => {
    let message = '';
    try {
      await shareFiles(list);
    } catch (err) {
      message = err.message;
    }
    assertTrue(message.includes('tap SEND again'), 'refused under the real names: ' + message);
    assertEqual(await shareFiles(list), 'txt', 'the next tap sends .txt');
  });
});
