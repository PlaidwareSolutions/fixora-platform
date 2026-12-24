import { describe, expect, test } from 'vitest';

import { reasonText } from './reason-text.js';

const refused = (value: unknown) => {
  try {
    reasonText(value);
  } catch (error) {
    return (error as { code?: string }).code;
  }
  return undefined;
};

describe('the reason of a money action (third review of G-COM-005-2)', () => {
  test.each([
    'the homeowner asked for part of it back',
    '客户要求退款',
    'work order 12, visited 2026-12-24 2026-12-25 at 10:30',
    'called +1 555 123 4567 twice',
    'ref po_1QabcDEF234, 3 of 4 parts',
    'operation 3f2a1b4c-9d8e-4f70-a1b2-c3d4e5f60718',
    'x'.repeat(500),
  ])('is kept as it was written: %s', (value) => {
    expect(reasonText(value)).toBe(value);
  });

  test.each([
    ['nothing', ''],
    ['spaces', '  \u00a0\u3000 '],
    ['zero-width characters', '\u200b\u200c\u200d\ufeff'],
    ['a joiner, a soft hyphen and a filler', '\u2060\u00ad\u3164'],
    ['a direction mark and a variation selector', '\u202e\ufe0f'],
    ['the blank braille cell', '\u2800'],
    ['a control character', 'late\u0007'],
    ['too long', 'x'.repeat(501)],
    ['not text', 12],
  ])('is refused when it says nothing or cannot be kept: %s', (_, value) => {
    expect(refused(value)).toBe('COMMERCE_REQUEST_INVALID');
  });

  test.each([
    ['whole', 'card 4111111111111111 again'],
    ['in fours', '4111 1111 1111 1111'],
    ['with hyphens', '4111-1111-1111-1111'],
    ['with other dashes and wide spaces', '4111\u20131111\u20131111\u00a0\u00a01111'],
    ['fifteen digits', '3782 822463 10005'],
    ['thirteen digits', '4222222222222'],
    ['nineteen digits', '6304000000000000000'],
    ['with its expiry', '4111 1111 1111 1111 12/27 123'],
    ['after another number', '12 4111 1111 1111 1111'],
    ['hidden between invisible characters', '4111\u200b1111\u200b1111\u200b1111'],
    ['in full-width digits', '\uff14\uff11\uff11\uff11 1111 1111 1111'],
  ])('is refused when it holds something shaped like a card number: %s', (_, value) => {
    expect(refused(value)).toBe('COMMERCE_REQUEST_INVALID');
  });
});
