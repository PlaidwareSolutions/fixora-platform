import type { ModelEvaluationAgreementResponse } from '@fixora/api-client';
import { describe, expect, it } from 'vitest';

import { agreementMinimumText, agreementRows, ofSet } from './evidence';

const SET = {
  model_version_id: 'a0000000-0000-4000-8000-000000000001',
  prompt_version_id: 'b0000000-0000-4000-8000-000000000001',
  rule_version_id: 'c0000000-0000-4000-8000-000000000001',
};
const UNDECIDED = { status: 'WITHHELD', reason: 'MINIMUM_GROUP_SIZE_UNDECIDED' } as const;
const WITHHELD: ModelEvaluationAgreementResponse = {
  ...SET,
  minimum_group_size: null,
  rounded_to: null,
  evaluations: UNDECIDED,
  review_agreement: UNDECIDED,
  technician_confirmed: UNDECIDED,
};
const texts = (answer: ModelEvaluationAgreementResponse) =>
  agreementRows(answer).map((row) => row.text);

describe('the evaluation evidence in words (FIX-MGMT-007 Part 2, D-16 to D-18)', () => {
  it('a withheld figure is the words of why, never zero and never a number, even when a number is sent with it (B7)', () => {
    expect(texts(WITHHELD)).toEqual(Array(3).fill('Withheld: no smallest group is set'));
    const leaking = {
      ...WITHHELD,
      evaluations: { status: 'WITHHELD', reason: 'BELOW_MINIMUM_GROUP_SIZE', numerator: 3 },
      review_agreement: { status: 'WITHHELD', numerator: 2, denominator: 3 },
    } as ModelEvaluationAgreementResponse;
    expect(texts(leaking)).toEqual([
      'Withheld: too few to show',
      'Withheld',
      'Withheld: no smallest group is set',
    ]);
    expect(texts(leaking).join(' ')).not.toMatch(/[0-9]/);
  });

  it('a shown figure is the counts as sent: agreement is two counts, never a percentage (B8)', () => {
    const shown: ModelEvaluationAgreementResponse = {
      ...SET,
      minimum_group_size: 5,
      rounded_to: 5,
      evaluations: { status: 'SHOWN', numerator: 12 },
      review_agreement: { status: 'SHOWN', numerator: 6, denominator: 11 },
      technician_confirmed: { status: 'SHOWN', numerator: 7 },
    };
    expect(texts(shown)).toEqual(['12', '6 of 11', '7']);
    expect(agreementRows(shown).map((row) => row.key)).toEqual([
      'evaluations',
      'review_agreement',
      'technician_confirmed',
    ]);
    expect(agreementMinimumText(shown)).toContain(
      'at least 5 distinct homes, and a figure that is shown is rounded down to a multiple of 5; for agreement that includes the number that did not agree',
    );
    expect(agreementMinimumText(WITHHELD)).toBe(
      'Every figure is withheld: the server gave no smallest group that may be shown.',
    );
  });

  it('a malformed or missing figure reads as withheld (fail closed)', () => {
    const malformed = {
      ...SET,
      minimum_group_size: 5,
      rounded_to: 5,
      evaluations: { status: 'SHOWN', numerator: -1 },
      review_agreement: { status: 'SHOWN', numerator: 6 },
    } as unknown as ModelEvaluationAgreementResponse;
    expect(texts(malformed)).toEqual(['Withheld', 'Withheld', 'Withheld']);
  });

  it('an answer is of a set only when all three ids are the ones asked for', () => {
    expect(ofSet(WITHHELD, SET)).toBe(true);
    for (const key of ['model_version_id', 'prompt_version_id', 'rule_version_id'] as const) {
      expect(ofSet({ ...WITHHELD, [key]: 'f0000000-0000-4000-8000-000000000009' }, SET)).toBe(
        false,
      );
    }
  });
});
