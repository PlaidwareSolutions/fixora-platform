import { describe, expect, it } from 'vitest';

import { type Confirming, confirmedBody, reviewDraft, stillNamed } from './confirm-state';
import { draftFromPrice, readPrice } from './price-entry';

/** FIX-TECH-021 review MINOR-2: the confirm state's rules, as behaviour (TEST DATA amounts). */
const WO = '66666666-6666-4666-8666-666666666666';
const PRICE = {
  lines: [
    { kind: 'LABOR' as const, amount: { amount_minor: 10000, currency: 'USD' } },
    { kind: 'MATERIALS' as const, amount: { amount_minor: 2550, currency: 'USD' } },
  ],
  total: { amount_minor: 12550, currency: 'USD' },
};
const view = readPrice(PRICE);
if (view === undefined) throw new Error('fixture');
const named: Confirming = { workOrderId: WO, version: 6, words: 'Clear it.', price: PRICE, view };

describe('stillNamed', () => {
  it('holds only for the same work order, the same version, while the priced command is offered', () => {
    expect(stillNamed(named, { workOrderId: WO, version: 6, offered: true })).toBe(true);
    // a re-read with another work-order version closes it
    expect(stillNamed(named, { workOrderId: WO, version: 7, offered: true })).toBe(false);
    // a lost offer closes it
    expect(stillNamed(named, { workOrderId: WO, version: 6, offered: false })).toBe(false);
    // another work order closes it
    expect(
      stillNamed(named, {
        workOrderId: '77777777-7777-4777-8777-777777777777',
        version: 6,
        offered: true,
      }),
    ).toBe(false);
  });
});

describe('confirmedBody', () => {
  it('is exactly the reviewed version, words and price', () => {
    expect(confirmedBody(named)).toEqual({
      expected_version: 6,
      work_description: 'Clear it.',
      price: PRICE,
    });
  });
});

describe('draftFromPrice (review NOTE, plan D-10)', () => {
  it('restores the sent amounts as exact text; an unreadable price restores nothing', () => {
    expect(draftFromPrice(PRICE)).toEqual({ labor: '100.00', materials: '25.50' });
    const materials = {
      kind: 'MATERIALS' as const,
      amount: { amount_minor: 2550, currency: 'USD' },
    };
    expect(draftFromPrice({ lines: [materials], total: materials.amount })).toEqual({
      labor: '',
      materials: '25.50',
    });
    expect(draftFromPrice({ ...PRICE, total: { amount_minor: 1, currency: 'USD' } })).toEqual({
      labor: '',
      materials: '',
    });
  });
});

describe('reviewDraft (re-review option)', () => {
  const now = { workOrderId: WO, version: 6 };
  it('opens a confirm state naming the read version, never a request body', () => {
    const reviewed = reviewDraft(
      now,
      { text: 'Clear it.', price: { labor: '100', materials: '25.50' } },
      4000,
    );
    expect(reviewed.kind).toBe('confirm');
    if (reviewed.kind !== 'confirm') return;
    expect(reviewed.confirming).toMatchObject({
      workOrderId: WO,
      version: 6,
      words: 'Clear it.',
      price: PRICE,
    });
    expect(Object.keys(reviewed)).toEqual(['kind', 'confirming']);
    expect(JSON.stringify(reviewed)).not.toMatch(/expected_version|work_description/);
  });
  it('returns the problems, and nothing to confirm, for empty or too long words, or a price not understood', () => {
    expect(
      reviewDraft(now, { text: ' ', price: { labor: '1', materials: '' } }, 4000),
    ).toMatchObject({
      kind: 'problem',
      text: 'empty',
    });
    expect(reviewDraft(now, { text: 'xx', price: { labor: '1', materials: '' } }, 1)).toMatchObject(
      {
        kind: 'problem',
        text: 'too_long',
      },
    );
    expect(
      reviewDraft(now, { text: 'ok', price: { labor: '10.505', materials: '' } }, 4000),
    ).toEqual({
      kind: 'problem',
      text: undefined,
      price: { kind: 'invalid', labor: 'too_precise' },
    });
    expect(
      reviewDraft(now, { text: 'ok', price: { labor: '', materials: '' } }, 4000),
    ).toMatchObject({
      kind: 'problem',
      price: { kind: 'empty' },
    });
  });
});
