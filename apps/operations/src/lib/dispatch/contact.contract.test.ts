import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import {
  CLOSE_REASON,
  CONTACT_CHANNELS,
  CONTACT_OUTCOMES,
  type CustomerContact,
  contactLabel,
  customerWish,
  isChannel,
  isOutcome,
} from './contact';

/** The screen's copy of the contact codes against the owning domain's source, read as text. */
const VALUES = join(
  import.meta.dirname,
  '..',
  '..',
  '..',
  '..',
  '..',
  'domains',
  'marketplace-fulfillment',
  'src',
  'domain',
  'value-objects',
);
function serverList(file: string, name: string): string[] {
  const text = readFileSync(join(VALUES, file), 'utf8');
  const list = new RegExp(`export const ${name} = Object\\.freeze\\(\\[([^\\]]*)\\]`).exec(text);
  // comment lines may name a code too: only a line that is the code itself counts
  return [...(list?.[1] ?? '').matchAll(/'([A-Z_]+)'/g)].map((m) => m[1] ?? '');
}

const tried = (...outcomes: string[]): CustomerContact[] =>
  outcomes.map((outcome, i) => ({
    channel: 'PHONE',
    outcome,
    recorded_at: `2026-11-20T1${String(i)}:00:00.000Z`,
  }));

describe('the contact codes are the server’s (G-FUL-002-1, Q7a)', () => {
  it('the ways, the outcomes and the close reason', () => {
    expect(CONTACT_CHANNELS.map((o) => o.code)).toEqual(
      serverList('homeowner-contact.ts', 'CONTACT_CHANNELS'),
    );
    expect(CONTACT_OUTCOMES.map((o) => o.code)).toEqual(
      serverList('homeowner-contact.ts', 'CONTACT_OUTCOMES'),
    );
    expect(serverList('staff-reasons.ts', 'STAFF_CLOSE_REASONS')).toContain(CLOSE_REASON);
  });

  it('nothing else can be chosen, and a code of a later server is shown as it is', () => {
    expect(isChannel('PHONE')).toBe(true);
    expect([isChannel(''), isChannel('LETTER'), isOutcome(''), isOutcome('CLOSED')]).toEqual([
      false,
      false,
      false,
      false,
    ]);
    expect(contactLabel(CONTACT_CHANNELS, 'LETTER')).toBe('LETTER');
  });
});

describe('what the customer last said', () => {
  it.each([
    [[], 'not_reached_yet'],
    [['NOT_REACHED', 'NOT_REACHED'], 'not_reached_yet'],
    [['ASKED_TO_CLOSE'], 'asked_to_close'],
    // no answer later does not take the wish back; another talk does, and the other way round
    [['ASKED_TO_CLOSE', 'NOT_REACHED'], 'asked_to_close'],
    [['ASKED_TO_CLOSE', 'WANTS_TO_GO_ON'], 'wants_to_go_on'],
    [['WANTS_TO_GO_ON', 'ASKED_TO_CLOSE'], 'asked_to_close'],
    // a word this screen does not know is not a wish to close
    [['ASKED_TO_CLOSE', 'SOMETHING_NEW'], 'unread'],
  ] as const)('%j is %s', (outcomes, wish) => {
    expect(customerWish(tried(...outcomes))).toBe(wish);
  });

  it('tries the server did not send are not "none"', () => {
    expect(customerWish(undefined)).toBe('unread');
  });
});
