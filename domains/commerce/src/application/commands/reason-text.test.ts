import { describe, expect, test } from 'vitest';

import { looksLikeCardNumber, reasonText } from './reason-text.js';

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
    // the review of 2026-12-24: telephone numbers, dates, times and postal codes side by side
    '(281) 555-1234 2026-12-24',
    'called 555-123-4567 2026-12-24',
    'homeowner 281-555-1234 281-555-9876',
    'homeowner 410-555-1234 410-555-9876',
    'ZIP 77406 281-555-1234',
    'at 20261224 103000',
    'visit 12/24/2026, 12/26/2026, paid $4,500,000 of $4,600,000',
    // one digit away from a card number: the check digit does not agree
    'case 4111 1111 1111 1112',
    'x'.repeat(500),
    // separators of every kind between ordinary numbers
    'parts #1042; #1043; #1044 (2 of 3) at 10:30:15',
    "bill 1200 + 1300 + 1400 + 1500 = 5400, the owner's copy",
    '[2026/12/24] (281) 555-1234 * 77406 | order 10442',
    'called (281) 555-1234 (281) 555-9876 (281) 555-4321',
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
    ['with spaced hyphens', '4111 - 1111 - 1111 - 1111'],
    ['with commas', '4111, 1111, 1111, 1111'],
    ['with three spaces', '4111   1111   1111   1111'],
    ['run together with its expiry', '41111111111111111227'],
    ['its last group run together with its expiry', '4111 1111 1111 11111227'],
    ['after another number, run together', '124111111111111111'],
    [
      'in Arabic-Indic digits',
      '\u0664\u0661\u0661\u0661 '.concat('\u0661\u0661\u0661\u0661 '.repeat(3)),
    ],
    ['in Devanagari digits', '\u096a'.concat('\u0967'.repeat(15))],
    ['beside a date', '4111 1111 1111 1111 2026-12-24'],
    ['after a date', '2026-12-24 4111 1111 1111 1111'],
    // its last four digits read as a year: a date must never hide a card
    ['running into its expiry like a date', '4000-0000-0000-2024-12-24'],
    ['a Mastercard number', '5555 5555 5555 4444'],
    ['a Mastercard number of the newer range', '2223 0031 2200 3222'],
    ['a UnionPay number of nineteen digits', '6205 5000 0000 0000 004'],
    ...[':', ';', '|', '*', '+', "'", '#', '\\', '\u00b7', ' : ', '=', '~'].map(
      (separator): [string, string] => [
        `split by ${JSON.stringify(separator)}`,
        ['4111', '1111', '1111', '1111'].join(separator),
      ],
    ),
    ['with brackets round each group', '(4111) (1111) (1111) (1111)'],
    ['with square brackets and no space', '[4111][1111][1111][1111]'],
    ['with four spaces', '4111    1111    1111    1111'],
    ['with a digit against the first group', '14111 1111 1111 1111'],
    ['with digits against the first group of an American Express number', '993782 822463 10005'],
    ['in full-width digits', '\uff14\uff11\uff11\uff11 1111 1111 1111'],
  ])('is refused when it holds something shaped like a card number: %s', (_, value) => {
    expect(() => reasonText(value)).toThrow(
      expect.objectContaining({
        code: 'COMMERCE_REQUEST_INVALID',
        // staff are told why, and what they typed is not repeated
        details: { fields: ['reason'], problem: 'REASON_LOOKS_LIKE_CARD_NUMBER' },
      }) as Error,
    );
  });

  test('ordinary references are seldom refused by chance', () => {
    // a fixed sequence, so the counts never change between runs
    let seed = 20261224;
    const digits = (length: number) =>
      Array.from({ length }, () => {
        seed = (seed * 48271) % 2147483647;
        return String(seed % 10);
      }).join('');
    const share = (make: () => string) =>
      Array.from({ length: 4000 }, make).filter(looksLikeCardNumber).length / 4000;
    const phone = () => `${digits(3)}-${digits(3)}-${digits(4)}`;
    expect(share(() => `${phone()} ${phone()} 2026-12-24`)).toBe(0);
    expect(share(() => `${digits(10)} 2026-12-24`)).toBeLessThan(0.02);
    expect(share(() => `${digits(5)} ${digits(4)} ${digits(4)} ${digits(4)}`)).toBeLessThan(0.1);
    expect(share(() => digits(16))).toBeLessThan(0.06);
    expect(share(() => digits(20))).toBeLessThan(0.2);
  });
});
