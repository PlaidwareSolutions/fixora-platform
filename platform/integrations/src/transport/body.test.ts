import { describe, expect, test } from 'vitest';

import { readCappedBody } from './body.js';

/** FIX-ECO-006 plan D-7: the response body cap stops reading as soon as it is passed. */
describe('readCappedBody', () => {
  test('reads a body within the cap, including exactly the cap', async () => {
    const chunks = async function* () {
      await Promise.resolve();
      yield new Uint8Array([1, 2]);
      yield 'ab';
    };
    expect(await readCappedBody(chunks(), 4)).toEqual({
      bytes: new Uint8Array([1, 2, 97, 98]),
      exceeded: false,
    });
  });

  test('stops at the first chunk past the cap and reads no further', async () => {
    let pulled = 0;
    const endless = async function* () {
      for (;;) {
        await Promise.resolve();
        pulled += 1;
        yield new Uint8Array(1024);
      }
    };
    const body = await readCappedBody(endless(), 4096);
    expect(body.exceeded).toBe(true);
    expect(body.bytes.byteLength).toBe(0);
    expect(pulled).toBe(5);
  });
});
