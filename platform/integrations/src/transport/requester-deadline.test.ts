import { EventEmitter } from 'node:events';
import { Readable } from 'node:stream';

import { expect, test } from 'vitest';

import { RequesterFailure, createHttpsRequester } from './requester.js';

/**
 * Review gap (kills mutation M14): the one deadline covers the answer's body, not only the headers.
 * Uses the requester's own `request` seam: the fake answers headers at once, then trickles one byte
 * every 20 ms forever (slowloris).
 */
test('an answer whose body trickles forever is cut off by the one deadline', async () => {
  let destroyed = false;
  const fakeRequest = ((_options: unknown, onResponse: (response: unknown) => void) => {
    const req = new EventEmitter() as EventEmitter & { end: () => void; destroy: () => void };
    const body = new Readable({
      read() {
        // pushed by the interval below
      },
    });
    const timer = setInterval(() => {
      body.push(Buffer.from('x'));
    }, 20);
    req.end = () => {
      setTimeout(() => {
        onResponse(Object.assign(body, { statusCode: 200 }));
      }, 5);
    };
    req.destroy = () => {
      destroyed = true;
      clearInterval(timer);
      body.destroy();
    };
    return req;
  }) as never;
  const started = Date.now();
  const outcome = await createHttpsRequester({ request: fakeRequest })({
    target: {
      hostname: 'hooks.partner.co',
      address: '93.184.216.34',
      family: 4,
      port: 443,
      path: '/',
    },
    headers: {},
    body: new Uint8Array(),
    timeoutMs: 200,
    maxResponseBytes: 1_000_000,
  }).catch((error: unknown) => error);
  expect(outcome).toBeInstanceOf(RequesterFailure);
  expect((outcome as RequesterFailure).phase).toBe('timeout');
  expect(Date.now() - started).toBeLessThan(1000);
  expect(destroyed).toBe(true);
});
