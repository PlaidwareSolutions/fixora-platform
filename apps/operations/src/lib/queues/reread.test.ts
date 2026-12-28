import { describe, expect, it } from 'vitest';

import type { QueueRefusal } from './refusals';
import {
  REREAD_AT_MOST_MS,
  REREAD_EVERY_MS,
  type RereadInput,
  firstAnswer,
  nextAnswer,
  rereadIn,
} from './reread';

/** G-OPS-004-10 D-7: when the home reads by itself, and what stays on screen while reads fail. */
const seen: RereadInput = {
  enabled: true,
  busy: false,
  hidden: false,
  offline: false,
  failures: 0,
  refusal: undefined,
};
const refusal = (id: QueueRefusal['id'], reference: string): QueueRefusal => ({
  id,
  effect: 'retry',
  reference,
});

describe('the home reads its queues again', () => {
  it('a minute after the last answer', () => {
    expect(REREAD_EVERY_MS).toBe(60_000);
    expect(rereadIn(seen)).toBe(60_000);
  });

  it('never beside a read in flight, in a hidden tab, offline, or for a person without the key', () => {
    for (const off of [{ busy: true }, { hidden: true }, { offline: true }, { enabled: false }]) {
      expect(rereadIn({ ...seen, ...off }), JSON.stringify(off)).toBeUndefined();
    }
  });

  it('later after each failure, but never later than five minutes', () => {
    const waits = [0, 1, 2, 3, 40].map((failures) => rereadIn({ ...seen, failures }));
    expect(waits).toEqual([60_000, 120_000, 240_000, 300_000, 300_000]);
    expect(REREAD_AT_MOST_MS).toBe(300_000);
  });

  it('not at all once the person has to sign in or be given access; still after a server fault', () => {
    for (const id of ['session_ended', 'session_limit', 'second_factor', 'forbidden'] as const) {
      expect(rereadIn({ ...seen, failures: 1, refusal: refusal(id, 'r') }), id).toBeUndefined();
    }
    for (const id of ['unavailable', 'timeout', 'refused'] as const) {
      expect(rereadIn({ ...seen, failures: 1, refusal: refusal(id, 'r') }), id).toBe(120_000);
    }
  });
});

describe('the answers', () => {
  const ready = (stale?: QueueRefusal) =>
    ({ phase: 'ready', data: 1, ...(stale === undefined ? {} : { stale }) }) as const;

  it('counts the failures in a row, and one good read ends them', () => {
    const start = firstAnswer<number>({ phase: 'loading' });
    const good = nextAnswer(start, ready());
    const one = nextAnswer(good, ready(refusal('unavailable', 'a')));
    const two = nextAnswer(one, ready(refusal('unavailable', 'b')));
    expect([start, good, one, two].map((a) => a.failures)).toEqual([0, 0, 1, 2]);
    expect(nextAnswer(two, ready()).failures).toBe(0);
    expect(nextAnswer(two, two.of)).toBe(two);
    expect(nextAnswer(start, { phase: 'failed', refusal: refusal('timeout', 'a') }).failures).toBe(
      1,
    );
  });

  it('keeps the first refusal while the same one repeats, so its alert is not spoken at every try', () => {
    const one = nextAnswer(firstAnswer<number>(ready()), ready(refusal('unavailable', 'a')));
    const two = nextAnswer(one, ready(refusal('unavailable', 'b')));
    expect(two.shown).toMatchObject({ stale: { reference: 'a' } });
    const other = nextAnswer(two, ready(refusal('timeout', 'c')));
    expect(other.shown).toMatchObject({ stale: { id: 'timeout', reference: 'c' } });
    expect(nextAnswer(other, ready()).shown).not.toHaveProperty('stale');
  });
});
