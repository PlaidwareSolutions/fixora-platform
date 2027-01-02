import { describe, expect, it } from 'vitest';

import {
  confirmHolds,
  correctFormKey,
  formHolds,
  formKey,
  newFormKey,
  withAnswer,
} from './confirm';
import { HOME_SUBJECT, emptyWarrantyDraft } from './form';
import { EQ, P, W1, W2, warrantyPage, wireWarranty } from './fixtures.test-support';
import { parsePage } from './read';
import type { RecordAction } from './send';

const entries = (wire: unknown[]) => {
  const page = parsePage(warrantyPage(wire), 'warranty', P);
  return page.kind === 'page' ? page.page.entries : undefined;
};
const item = { type: 'equipment' as const, id: EQ };
const add: RecordAction = {
  propertyId: P,
  draft: { ...emptyWarrantyDraft(item), providerName: 'A' },
};
const correct: RecordAction = { ...add, correcting: W1 };

describe('FIX-HO-016 D-10: the confirm state holds only while the read shows what it names', () => {
  it('a correction holds while its target is current, and closes once another member corrected it', () => {
    expect(confirmHolds(correct, entries([wireWarranty()]), [item])).toBe(true);
    const corrected = entries([
      wireWarranty({ warranty_id: W2, supersedes_warranty_id: W1 }),
      wireWarranty({ status: 'SUPERSEDED', superseded_by_warranty_id: W2 }),
    ]);
    expect(confirmHolds(correct, corrected, [item])).toBe(false);
    expect(confirmHolds(correct, entries([]), [item])).toBe(false);
    // and so does its form, which the page shows with the entry it corrects
    expect(formHolds(W1, entries([wireWarranty()]))).toBe(true);
    expect(formHolds(W1, corrected)).toBe(false);
    expect(formHolds(undefined, corrected)).toBe(true);
    expect(formHolds(W1, undefined)).toBe(true);
  });

  it('a form keeps its send that may have arrived until an entry of it is recorded', () => {
    const lost = { kind: 'failed', state: 'offline', unclear: true } as const;
    const both = withAnswer(withAnswer(new Set(), 'a', lost), 'b', lost);
    expect([...both]).toEqual(['a', 'b']);
    // another text from the same form, not sent or refused
    expect(withAnswer(both, 'a', { kind: 'failed', state: 'rate_limited' })).toEqual(both);
    expect(withAnswer(both, 'a', { kind: 'invalid' })).toEqual(both);
    expect([...withAnswer(both, 'a', { kind: 'recorded', entry: {} as never })]).toEqual(['b']);
    expect(withAnswer(new Set(), 'a', { kind: 'refused' }).size).toBe(0);
  });

  it('a subject no longer listed closes it; the home itself is always listed', () => {
    expect(confirmHolds(add, entries([]), [item])).toBe(true);
    expect(confirmHolds(add, entries([]), [])).toBe(false);
    expect(
      confirmHolds({ ...add, draft: { ...add.draft, subject: HOME_SUBJECT } }, entries([]), []),
    ).toBe(true);
  });

  it('an unreadable read holds nothing', () => {
    expect(confirmHolds(add, undefined, [item])).toBe(false);
  });

  it('names one form per list and one per corrected entry', () => {
    expect(formKey(add)).toBe(newFormKey('warranty'));
    expect(formKey(correct)).toBe(correctFormKey('warranty', W1));
    expect(newFormKey('maintenance')).not.toBe(newFormKey('warranty'));
  });
});
