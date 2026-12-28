import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';

import type { DetailOffer } from '../lib/offer-actions';
import { INTENTS_STORAGE_KEY, createIntentStore } from '../lib/pending-intents';
import {
  type Detail,
  DetailBody,
  announcementOf,
  focusKeyOf,
  loadedStep,
  takesFocus,
} from './job-offer-detail';

const NOW = Date.parse('2026-11-20T12:00:00Z');
const offer = (over: Partial<DetailOffer> = {}): DetailOffer => ({
  id: 'o1',
  requestId: 'REQUEST-ID-NEVER-SHOWN',
  state: 'OFFERED',
  expiresAt: '2026-11-20T13:52:00Z',
  tradeCode: 'PLUMBING',
  postalCode: '77406',
  windows: [{ startsAt: '2026-11-22T15:00:00Z', endsAt: '2026-11-22T19:00:00Z' }],
  ...over,
});
const handlers = {
  accept: () => undefined,
  decline: () => undefined,
  confirmDecline: () => undefined,
  keepOffer: () => undefined,
  check: () => undefined,
  reload: () => undefined,
};
const html = (detail: Detail, nowMs = NOW) =>
  renderToStaticMarkup(<DetailBody detail={detail} nowMs={nowMs} handlers={handlers} />);

describe('the offer detail states (FIX-TECH-003)', () => {
  it('an open offer shows context, Accept and Decline, and no free-text field or reason picker', () => {
    const out = html({ phase: 'ready', offer: offer(), confirmingDecline: false });
    expect(out).toContain('Plumbing');
    expect(out).toContain('77406');
    expect(out).toContain('Accept this job');
    expect(out).toContain('Decline');
    expect(out).not.toMatch(/<textarea|<input|<select/);
    expect(out).not.toContain('REQUEST-ID-NEVER-SHOWN');
    expect(out).not.toMatch(/street|address|\$|price|earn|distance|miles/i);
  });

  it('FIX-TECH-016 Part 2: an accept refused offline says nothing was sent or kept, keeps the buttons, and is announced', () => {
    const detail: Detail = {
      phase: 'ready',
      offer: offer(),
      confirmingDecline: false,
      offline: true,
    };
    const out = html(detail);
    expect(out).toContain('data-state="accept_offline"');
    expect(out).toContain('This device is offline, so the job was not accepted');
    expect(out).toContain('Nothing was sent and nothing is kept on this device.');
    expect(out).toContain('accept the job when you are back online');
    expect(out).not.toMatch(/queued|will be sent|not confirmed/i);
    expect(out).not.toMatch(/Accepted\./);
    expect(out).toContain('Accept this job');
    expect(announcementOf(detail)).toBe(
      'This device is offline, so the job was not accepted. Nothing was sent.',
    );
    expect(takesFocus(detail)).toBe(true);
    expect(html({ phase: 'ready', offer: offer(), confirmingDecline: false })).not.toContain(
      'accept_offline',
    );
  });

  it('review MINOR-2: a repeated offline refusal moves focus and is announced again', () => {
    const refused = (seq: number): Detail => ({
      phase: 'ready',
      offer: offer(),
      confirmingDecline: false,
      offline: true,
      seq,
    });
    expect(focusKeyOf(refused(2))).not.toBe(focusKeyOf(refused(1)));
    expect(announcementOf(refused(2))).not.toBe(announcementOf(refused(1)));
    expect(announcementOf(refused(3))).not.toBe(announcementOf(refused(2)));
  });

  it('review MAJOR-1: a stored response shown on opening is "not confirmed", offers the check, and takes no focus', () => {
    const detail: Detail = {
      phase: 'unconfirmed',
      offer: offer(),
      action: 'decline',
      initial: true,
    };
    const out = html(detail);
    expect(out).toContain('We could not confirm your decline');
    expect(out).toContain('Check with Fixora');
    expect(takesFocus(detail)).toBe(false);
    expect(takesFocus({ phase: 'unconfirmed', offer: offer(), action: 'accept' })).toBe(true);
  });

  it('decline asks one confirmation with no reason and no text field', () => {
    const out = html({ phase: 'ready', offer: offer(), confirmingDecline: true });
    expect(out).toContain('Decline this offer?');
    expect(out).toContain('Confirm decline');
    expect(out).toContain('Keep the offer');
    expect(out).not.toMatch(/<textarea|<input|<select|reason:/i);
    expect(out).not.toContain('Accept this job');
  });

  it('an offer past its instant offers no action', () => {
    const out = html({
      phase: 'ready',
      offer: offer({ expiresAt: '2026-11-20T11:00:00Z' }),
      confirmingDecline: false,
    });
    expect(out).toContain('not open any more');
    expect(out).not.toContain('Accept this job');
  });

  it('sending is pending, not confirmed, and offers no action', () => {
    const out = html({ phase: 'sending', offer: offer(), action: 'accept' });
    expect(out).toContain('Sending your acceptance');
    expect(out).toContain('not confirmed yet');
    expect(out).not.toContain('Accept this job');
    expect(out).not.toMatch(/Accepted\./);
  });

  it('unconfirmed says it is not final and offers the check with the same key', () => {
    const out = html({ phase: 'unconfirmed', offer: offer(), action: 'accept' });
    expect(out).toContain('We could not confirm your acceptance');
    expect(out).toContain('not final');
    expect(out).toContain('Check with Fixora');
    expect(out).not.toMatch(/Accepted\./);
  });

  it('while it checks it says so, keeps the button, and stays not final', () => {
    const detail: Detail = {
      phase: 'unconfirmed',
      offer: offer(),
      action: 'accept',
      checking: true,
    };
    const out = html(detail);
    expect(out).toContain('data-testid="checking"');
    expect(out).toContain('not final');
    expect(out).toMatch(/<button type="button">Check with Fixora/);
    expect(out).not.toContain('disabled');
    expect(announcementOf(detail)).toBe('Checking with Fixora.');
    expect(html({ ...detail, checking: false })).not.toContain('data-testid="checking"');
  });

  it('accepted shows the assignment as the server reveals it and nothing more', () => {
    const out = html({
      phase: 'settled',
      offer: offer(),
      settled: {
        kind: 'accepted',
        assignment: {
          assignedAt: '2026-11-20T11:30:00Z',
          tradeCode: 'PLUMBING',
          postalCode: '77406',
          windows: [{ startsAt: '2026-11-22T15:00:00Z', endsAt: '2026-11-22T19:00:00Z' }],
        },
      },
    });
    expect(out).toContain('Accepted. Fixora confirmed it.');
    expect(out).toContain('data-testid="assignment"');
    expect(out).toContain('Customer name, address and contact are not');
    expect(out).toContain('Back to job offers');
    expect(out).not.toContain('<button');
  });

  it('each closed state is its own, with a way back to the inbox', () => {
    const states: [Parameters<typeof html>[0], string, string][] = [
      [
        { phase: 'settled', offer: undefined, settled: { kind: 'lost' } },
        'lost',
        'Another technician accepted first',
      ],
      [
        { phase: 'settled', offer: undefined, settled: { kind: 'withdrawn' } },
        'withdrawn',
        'another technician may have accepted, or the',
      ],
      [
        { phase: 'settled', offer: undefined, settled: { kind: 'expired' } },
        'expired',
        'This offer has expired',
      ],
      [
        { phase: 'settled', offer: undefined, settled: { kind: 'closed', state: 'WITHDRAWN' } },
        'closed',
        'Withdrawn',
      ],
      [
        { phase: 'settled', offer: undefined, settled: { kind: 'declined' } },
        'declined',
        'Declined. Fixora confirmed it.',
      ],
      [
        {
          phase: 'settled',
          offer: undefined,
          settled: { kind: 'refused', reference: 'ref-9', cause: 'not_eligible' },
        },
        'refused',
        'ref-9',
      ],
      [
        { phase: 'settled', offer: undefined, settled: { kind: 'forbidden' } },
        'forbidden',
        'not available to you',
      ],
      [
        { phase: 'settled', offer: undefined, settled: { kind: 'conflict' } },
        'conflict',
        'This offer changed',
      ],
    ];
    for (const [detail, state, text] of states) {
      const out = html(detail);
      expect(out, state).toContain(`data-state="${state}"`);
      expect(out, state).toContain(text);
      expect(out, state).toContain('Back to job offers');
      expect(out, state).not.toContain('Accept this job');
    }
  });

  it('an undetermined or stale eligibility never reads as a failed check', () => {
    const out = html({
      phase: 'settled',
      offer: undefined,
      settled: { kind: 'refused', reference: 'ref-9', cause: 'unconfirmed' },
    });
    expect(out).toContain('could not be confirmed right now');
    expect(out).not.toContain('did not pass');
    expect(out).toContain('ref-9');
  });

  it('a job whose booking cannot be confirmed does not blame the technician, on the page and aloud', () => {
    const detail: Detail = {
      phase: 'settled',
      offer: undefined,
      settled: { kind: 'refused', reference: 'ref-9', cause: 'not_bookable' },
    };
    const out = html(detail);
    expect(out).toContain('This job cannot be accepted right now');
    expect(out).toContain(
      'Nothing was accepted. Fixora could not confirm the booking of this job. This is not about you or your eligibility.',
    );
    expect(out).toContain('ref-9');
    expect(out).not.toContain('could not confirm you');
    expect(announcementOf(detail)).toBe('This job cannot be accepted right now');
  });

  it('a hostile server state word renders the fallback and never crashes', () => {
    for (const state of ['__proto__', 'constructor', 'toString', 'hasOwnProperty']) {
      const out = html({ phase: 'settled', offer: undefined, settled: { kind: 'closed', state } });
      expect(out, state).toContain('No longer open.');
    }
  });

  it('the live region is mounted in every phase and carries the text of the state', () => {
    expect(html({ phase: 'loading' })).toContain('data-testid="live-region"');
    const sending = html({ phase: 'sending', offer: offer(), action: 'accept' });
    expect(sending).toMatch(/data-testid="live-region"[^>]*>Sending your acceptance/);
    // the status regions that take focus are not inserted with a role of their own
    expect(sending).toContain('data-state="sending" tabindex="-1"');
    const confirm = html({ phase: 'ready', offer: offer(), confirmingDecline: true });
    expect(confirm).toMatch(/data-testid="live-region"[^>]*>Decline this offer\?/);
    expect(confirm).toContain('tabindex="-1"');
  });

  it('an unreadable offer is the shared error state with the reference and a way back', () => {
    const out = html({ phase: 'error', state: 'unavailable', reference: 'ref-3' });
    expect(out).toContain('ref-3');
    expect(out).toContain('Back to job offers');
  });
});

describe('FIX-TECH-OWNER-BIND: the offer opened by another person shows nothing of the first', () => {
  const KEY = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
  const device = () => {
    let value: string | null = JSON.stringify({
      version: 1,
      intents: [
        {
          offerId: 'o1',
          ownerId: 'user-a',
          action: 'accept',
          idempotencyKey: KEY,
          correlationId: 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee',
          createdAt: NOW,
        },
      ],
    });
    return {
      getItem: (key: string) => (key === INTENTS_STORAGE_KEY ? value : null),
      setItem: (_key: string, next: string) => {
        value = next;
      },
      raw: () => value,
    };
  };
  /** What the screen shows after its read, exactly as `JobOfferDetailScreen` decides it for an open offer. */
  const shown = (owner: string | undefined, storage = device()) => {
    const store = createIntentStore(storage, { now: () => NOW });
    const { stored, step } = loadedStep(store, offer(), owner);
    const detail: Detail =
      step.kind === 'unconfirmed' && stored !== undefined
        ? { phase: 'unconfirmed', offer: offer(), action: stored.action, initial: true }
        : { phase: 'ready', offer: offer(), confirmingDecline: false };
    return { out: html(detail), stored };
  };

  it('person A sees their own unresolved acceptance as "not confirmed" with the check', () => {
    const { out, stored } = shown('user-a');
    expect(stored?.idempotencyKey).toBe(KEY);
    expect(out).toContain('We could not confirm your acceptance');
    expect(out).toContain('Check with Fixora');
  });

  it('person B sees the plain open offer: no "not confirmed", no check, and A\'s key is gone from the device', () => {
    const storage = device();
    const { out, stored } = shown('user-b', storage);
    expect(stored).toBeUndefined();
    expect(out).not.toContain('We could not confirm');
    expect(out).not.toContain('Check with Fixora');
    expect(out).toContain('data-testid="accept"');
    expect(storage.raw()).not.toContain(KEY);
  });

  it('no owner known: nothing stored is shown', () => {
    const { out, stored } = shown(undefined);
    expect(stored).toBeUndefined();
    expect(out).not.toContain('We could not confirm');
  });
});
