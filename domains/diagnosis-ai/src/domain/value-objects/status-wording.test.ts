import { describe, expect, test } from 'vitest';

import {
  STATUS_STEPS,
  assertReleaseStatusWording,
  assertStatusWording,
  placeholderStatusWording,
} from './status-wording.js';

/**
 * FIX-HO-006, amendment A-32: the governed status wording. The placeholder invents no content and
 * no time: every text says it is not for release, and a release composition refuses it.
 */
describe('the placeholder status wording', () => {
  const set = placeholderStatusWording();

  test('is valid, frozen, marked not for release and holds one entry for each step', () => {
    expect(() => {
      assertStatusWording(set, 't');
    }).not.toThrow();
    expect(set.release_status).toBe('NOT_FOR_RELEASE');
    expect(Object.isFrozen(set)).toBe(true);
    expect(Object.isFrozen(set.steps)).toBe(true);
    expect(set.steps.map((e) => e.step)).toEqual([...STATUS_STEPS]);
  });

  test('every text says it is a placeholder that is not for release', () => {
    const texts = [...set.steps.flatMap((e) => [e.title, e.text]), set.stuck_notice];
    expect(texts.length).toBeGreaterThan(20);
    for (const text of texts) expect(text).toMatch(/^PLACEHOLDER \(not for release\):/);
  });

  test('promises no time and no figure, and has no turnaround (OD-W2-05)', () => {
    expect(set.turnaround_notice).toBeNull();
    for (const text of [...set.steps.flatMap((e) => [e.title, e.text]), set.stuck_notice]) {
      // the decision ids in the closing sentence are references, not figures
      const sentence = text.replace(/\(OD-[A-Z0-9, -]*\)/, '');
      expect(sentence).not.toMatch(/\d/);
      expect(sentence).not.toMatch(/\b(minute|hour|day|week|second)s?\b/i);
    }
  });

  test('claims no analysis, review or result outside its own step', () => {
    const claims = (word: RegExp): string[] =>
      set.steps.filter((e) => word.test(e.text.split(':')[1] ?? '')).map((e) => e.step);
    expect(claims(/analys/)).toEqual(['ANALYSING']);
    expect(claims(/review/)).toEqual(['WAITING_FOR_PERSON', 'WITH_A_PERSON']);
    expect(claims(/result/)).toEqual(['PREPARING_RESULT', 'READY']);
  });
});

describe('assertStatusWording', () => {
  const refuses = (mutate: (set: Record<string, unknown>) => void): void => {
    const set: Record<string, unknown> = { ...placeholderStatusWording() };
    mutate(set);
    expect(() => {
      assertStatusWording(set, 't');
    }).toThrow(TypeError);
  };

  test('refuses what is not a set', () => {
    expect(() => {
      assertStatusWording(null, 't');
    }).toThrow(TypeError);
  });

  test('refuses a missing step, a wrong release status, a blank text and a bad turnaround', () => {
    refuses((s) => (s.steps = placeholderStatusWording().steps.slice(1)));
    refuses((s) => (s.release_status = 'DRAFT'));
    refuses((s) => (s.stuck_notice = ''));
    refuses((s) => (s.turnaround_notice = 5));
    refuses((s) => (s.version = -1));
  });

  test('accepts a turnaround text', () => {
    const set = { ...placeholderStatusWording(), turnaround_notice: 'a governed sentence' };
    expect(() => {
      assertStatusWording(set, 't');
    }).not.toThrow();
  });
});

describe('assertReleaseStatusWording', () => {
  test('refuses an absent set and a not-for-release set, accepts a governed one', () => {
    expect(() => {
      assertReleaseStatusWording(undefined);
    }).toThrow(/status wording/);
    expect(() => {
      assertReleaseStatusWording(placeholderStatusWording());
    }).toThrow(/not for release/);
    expect(() => {
      assertReleaseStatusWording({
        ...placeholderStatusWording(),
        release_status: 'GOVERNED',
      });
    }).not.toThrow();
  });
});
