import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import {
  CLOSE_REASON,
  CONTACT_CHANNELS,
  CONTACT_OUTCOMES,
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
  it('every word of the server has its own meaning here', () => {
    const words = serverList('homeowner-contact.ts', 'HOMEOWNER_WISHES');
    expect(words.length).toBeGreaterThan(2);
    expect(words.map((word) => [word, customerWish(word)])).toEqual([
      ['NOT_SAID', 'not_said'],
      ['ASKED_TO_CLOSE', 'asked_to_close'],
      ['WANTS_TO_GO_ON', 'wants_to_go_on'],
    ]);
  });

  it('a word it does not know is read as a missing one, never as a wish to close', () => {
    for (const sent of [undefined, '', 'SOMETHING_NEW', 'asked_to_close', 'constructor']) {
      expect(customerWish(sent), String(sent)).toBe('unread');
    }
  });
});
