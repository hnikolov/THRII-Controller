import { it, assertEqual, assertDeepEqual } from '../support/assert.js';
import { canShareFiles, shareFiles } from '../../src/app/files.js';

// navigator.share and canShare replaced on the instance for one test; accepts(file) is the browser's file-type rule.
async function withShare(accepts, share, test) {
  const own = ['share', 'canShare'].map(key => [key, Object.getOwnPropertyDescriptor(navigator, key)]);
  Object.defineProperty(navigator, 'canShare', { configurable: true, value: ({ files }) => files.every(accepts) });
  Object.defineProperty(navigator, 'share', { configurable: true, value: share });
  try {
    await test();
  } finally {
    own.forEach(([key, descriptor]) => {
      if (descriptor) Object.defineProperty(navigator, key, descriptor);
      else delete navigator[key];
    });
  }
}

it('files: shareFiles sends the real names where the browser takes them, else .txt files; a cancelled share is null', async () => {
  const shared = [];
  const share = async ({ files }) => { shared.push(await Promise.all(files.map(async file => [file.name, file.type, await file.text()]))); };
  const list = [{ name: 'Lead.thrl6p', text: '{"a":1}' }, { name: 'THR bank Gig.json', text: '{"b":2}' }];

  await withShare(() => true, share, async () => {
    assertEqual(canShareFiles(), true, 'can share');
    assertEqual(await shareFiles(list), 'shared', 'shared as they are');
  });
  await withShare(file => file.type === 'text/plain', share, async () => {
    assertEqual(canShareFiles(), true, 'can share as text');
    assertEqual(await shareFiles(list), 'txt', 'shared as .txt');
  });
  assertDeepEqual(shared, [
    [['Lead.thrl6p', 'application/json', '{"a":1}'], ['THR bank Gig.json', 'application/json', '{"b":2}']],
    [['Lead.thrl6p.txt', 'text/plain', '{"a":1}'], ['THR bank Gig.json.txt', 'text/plain', '{"b":2}']]
  ], 'the same texts either way');

  const cancel = async () => { throw new DOMException('cancelled', 'AbortError'); };
  await withShare(() => true, cancel, async () => {
    assertEqual(await shareFiles(list), null, 'cancelled');
  });
  await withShare(() => false, share, async () => {
    assertEqual(canShareFiles(), false, 'no file type taken: no SEND');
  });
});
