import { describe, expect, test } from 'vitest';

import {
  assertReleaseResultWording,
  assertResultWording,
  placeholderResultWording,
  recommendationTextFor,
  resultPresentation,
} from './result-wording.js';

/**
 * FIX-HO-007, amendment A-45 and the owner decision of 2026-12-26: the draft result
 * wording reads as the finished product, claims nothing about what was assessed and holds no figure
 * but the emergency number, and a release composition refuses it.
 */
const set = placeholderResultWording();
const TEXTS = [
  set.preliminary_label,
  set.summary_notice,
  set.confidence_notice,
  set.limitations_notice,
  set.safety_instruction,
  set.next_step_notice,
  set.booking_notice,
  set.reviewed_notice,
];

describe('the placeholder result wording', () => {
  test('promises no answer from support, whose line is not open (RG-20)', () => {
    for (const text of TEXTS) expect(text).not.toMatch(/support/i);
  });

  test('is valid, frozen and marked not for release', () => {
    expect(() => {
      assertResultWording(set, 't');
    }).not.toThrow();
    expect(set.release_status).toBe('NOT_FOR_RELEASE');
    expect(Object.isFrozen(set)).toBe(true);
    expect(set.recommendation_texts).toEqual([]);
  });

  test('the safety and the limits sentences carry the one mark, and no text describes itself', () => {
    expect(TEXTS).toHaveLength(8);
    expect(TEXTS.filter((text) => text.endsWith(' (Placeholder)'))).toEqual([
      set.limitations_notice,
      set.safety_instruction,
    ]);
    for (const text of TEXTS) {
      expect(text.replace(/ \(Placeholder\)$/, '')).not.toMatch(
        /placeholder|for release|counsel|supplied by|\bOD-/i,
      );
    }
  });

  test('holds no figure, no time and no claim that anything was checked or is safe', () => {
    for (const text of TEXTS) {
      const sentence = text.replace('call 911', 'call');
      expect(sentence).not.toMatch(/\d|\$/);
      expect(sentence).not.toMatch(/\b(minute|hour|day|week|second)s?\b/i);
      // round 4, decision 3: no wording implies the safety answers were assessed
      expect(sentence).not.toMatch(/checked|assessed|verified|all clear|no risk|is safe|are safe/i);
      // OD-W2-04: no do-it-yourself outcome
      expect(sentence).not.toMatch(/do it yourself|diy|repair it yourself/i);
    }
  });
});

describe('assertResultWording', () => {
  const refuses = (mutate: (copy: Record<string, unknown>) => void): void => {
    const copy: Record<string, unknown> = { ...placeholderResultWording() };
    mutate(copy);
    expect(() => {
      assertResultWording(copy, 't');
    }).toThrow(TypeError);
  };

  test('refuses what is not a set, a blank text, a bad release status and a bad text list', () => {
    expect(() => {
      assertResultWording(null, 't');
    }).toThrow(TypeError);
    refuses((c) => (c.safety_instruction = ''));
    refuses((c) => delete c.booking_notice);
    refuses((c) => (c.release_status = 'DRAFT'));
    refuses((c) => (c.version = -1));
    refuses((c) => (c.recommendation_texts = 'x'));
    refuses((c) => (c.recommendation_texts = [{ recommendation_code: 'A', text: '' }]));
    refuses(
      (c) =>
        (c.recommendation_texts = [
          { recommendation_code: 'A', text: 'one' },
          { recommendation_code: 'A', text: 'two' },
        ]),
    );
  });
});

describe('the release gate', () => {
  test('refuses no set, the placeholder, and a set that is not marked governed', () => {
    expect(() => {
      assertReleaseResultWording(undefined);
    }).toThrow(/no governed result wording/);
    expect(() => {
      assertReleaseResultWording(placeholderResultWording());
    }).toThrow(/not for release/);
  });

  test('accepts a governed set', () => {
    expect(() => {
      assertReleaseResultWording({ ...placeholderResultWording(), release_status: 'GOVERNED' });
    }).not.toThrow();
  });
});

describe('recommendationTextFor', () => {
  test('uses the governed text of a code and the generic summary for any other', () => {
    const withText = {
      ...placeholderResultWording(),
      recommendation_texts: [{ recommendation_code: 'CODE_A', text: 'text of A' }],
    };
    expect(recommendationTextFor(withText, 'CODE_A')).toBe('text of A');
    expect(recommendationTextFor(withText, 'CODE_B')).toBe(withText.summary_notice);
  });
});

describe('resultPresentation', () => {
  test('names a reviewer notice only when a person reviewed, and carries no other source detail', () => {
    expect(resultPresentation(set, ['HUMAN_REVIEWED']).reviewed_notice).toBe(set.reviewed_notice);
    expect(resultPresentation(set, ['AI_INFERRED', 'HUMAN_REVIEWED']).reviewed_notice).toBe(
      set.reviewed_notice,
    );
    expect(resultPresentation(set, ['AI_INFERRED']).reviewed_notice).toBeNull();
    expect(resultPresentation(set, []).reviewed_notice).toBeNull();
    expect(Object.keys(resultPresentation(set, [])).sort()).toEqual(
      [
        'booking_notice',
        'confidence_notice',
        'limitations_notice',
        'next_step_notice',
        'preliminary_label',
        'release_status',
        'reviewed_notice',
        'safety_instruction',
        'wording_set_id',
        'wording_version',
      ].sort(),
    );
  });
});
