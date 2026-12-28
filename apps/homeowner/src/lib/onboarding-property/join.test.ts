import { describe, expect, it } from 'vitest';

import { joinWaitlist } from './join';
import {
  ALL_DOWN,
  SIGNED_IN,
  createFakeApi,
  createKeyedServer,
  createPresses,
  read,
} from './keyed-server.test-support';

const ZIP = '00000';

function page(consentGranted = false) {
  const consent = createKeyedServer(consentGranted ? 'GRANTED' : 'NONE');
  const entry = createKeyedServer('NONE');
  const commands = createPresses();
  const live = { alive: true, readable: true };
  const granted: boolean[] = [];
  const { api, calls } = createFakeApi({
    grantConsent: (intent) => consent.send(intent, 'GRANTED'),
    getEffectiveConsent: () =>
      read(
        live.readable
          ? { consents: [{ consent_type: 'waitlist', status: consent.state }] }
          : undefined,
      ),
    joinWaitlist: (intent) => entry.send(intent, 'JOINED'),
    listMyWaitlistEntries: () =>
      read({ entries: entry.state === 'JOINED' ? [{ postal_code: ZIP }] : [] }),
  });
  return {
    consent,
    entry,
    live,
    granted,
    calls,
    join: () =>
      joinWaitlist({
        api,
        session: SIGNED_IN,
        commands,
        zip: ZIP,
        consentGranted,
        granted: () => {
          granted.push(true);
        },
        alive: () => live.alive,
      }),
  };
}

describe('one press of Join when the consent or the entry changes on another device', () => {
  it('joins, and says so once the list holds the entry', async () => {
    const { join, granted, calls } = page();
    expect(await join()).toEqual({ kind: 'joined' });
    expect(granted).toEqual([true]);
    // a first answer to the consent needs no read: the join is refused without it
    expect(calls).toEqual(['grantConsent', 'joinWaitlist', 'listMyWaitlistEntries']);
  });

  it('a consent given without an answer is read before anything is joined', async () => {
    const { join, consent, calls } = page();
    consent.next.push('lost', 'down', 'down');
    expect(await join()).toEqual({ kind: 'joined' });
    expect(calls.slice(3)).toEqual([
      'getEffectiveConsent',
      'joinWaitlist',
      'listMyWaitlistEntries',
    ]);
  });

  it('left elsewhere between two tries: not said to be joined, and not joined again', async () => {
    const { join, entry } = page(true);
    entry.next.push({ lostThen: 'NONE' });
    expect(await join()).toEqual({ kind: 'unconfirmed', step: 'join' });
    expect(entry.done).toEqual(['JOINED']);
    // a new press of the person really joins
    expect(await join()).toEqual({ kind: 'joined' });
    expect(entry.done).toEqual(['JOINED', 'JOINED']);
  });

  it('left elsewhere between two presses: the next press has a new key and really joins', async () => {
    const { join, entry } = page(true);
    entry.next.push({ lostThen: 'NONE' }, 'down', 'down');
    expect(await join()).toMatchObject({ kind: 'failed', step: 'join' });
    expect(await join()).toEqual({ kind: 'joined' });
    expect(entry.state).toBe('JOINED');
    expect(new Set(entry.keys).size).toBe(2);
  });

  it('consent withdrawn elsewhere between two tries: not given again, and nothing is joined', async () => {
    const { join, consent, entry, granted } = page();
    consent.next.push({ lostThen: 'WITHDRAWN' });
    expect(await join()).toEqual({ kind: 'unconfirmed', step: 'grant' });
    expect([consent.state, consent.done, entry.keys, granted]).toEqual([
      'WITHDRAWN',
      ['GRANTED'],
      [],
      [],
    ]);
  });

  it('no answer to the consent and the read says that it is not held: asked for again', async () => {
    const { join, consent, entry } = page();
    consent.next.push({ lostThen: 'WITHDRAWN' }, 'down', 'down');
    expect(await join()).toEqual({ kind: 'unconfirmed', step: 'grant' });
    expect(entry.keys).toEqual([]);
    // chosen again: a new key, so it is really given
    expect(await join()).toEqual({ kind: 'joined' });
    expect(new Set(consent.keys).size).toBe(2);
  });

  it('no answer to the consent and no read either: a failure to try again', async () => {
    const { join, consent, live } = page();
    live.readable = false;
    consent.next.push(...ALL_DOWN);
    expect(await join()).toMatchObject({ kind: 'failed', step: 'grant' });
  });

  it('no answer at all, but the list holds the entry: joined', async () => {
    const { join, entry, consent } = page();
    consent.next.push('lost', 'down', 'down');
    entry.next.push('lost', 'down', 'down');
    expect(await join()).toEqual({ kind: 'joined' });
  });

  it('a clear refusal keeps its recovery, and nothing is sent once the screen is gone', async () => {
    const refused = page(true);
    refused.entry.next.push('refused');
    expect(await refused.join()).toMatchObject({ kind: 'failed', recovery: 'fail' });
    const gone = page();
    gone.live.alive = false;
    expect(await gone.join()).toBeUndefined();
    expect(gone.entry.keys).toEqual([]);
  });
});
