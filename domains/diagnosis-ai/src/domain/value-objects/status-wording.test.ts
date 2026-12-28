import { describe, expect, test } from 'vitest';

import {
  STATUS_STEPS,
  assertReleaseStatusWording,
  assertStatusWording,
  placeholderStatusWording,
} from './status-wording.js';

/**
 * FIX-HO-006, amendment A-32 and the owner decision of 2026-12-26: the draft status
 * wording reads as the finished product, holds no time, and a release composition refuses it.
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

  test('each step carries the one mark, in its sentence, and no text describes itself', () => {
    const texts = [...set.steps.flatMap((e) => [e.title, e.text]), set.stuck_notice];
    expect(texts.length).toBeGreaterThan(20);
    for (const entry of set.steps) {
      expect(entry.text).toMatch(/ \(Placeholder\)$/);
      expect(entry.title).not.toContain('(Placeholder)');
    }
    // shown on the same card as the step's sentence
    expect(set.stuck_notice).not.toContain('(Placeholder)');
    for (const text of texts) {
      expect(text.replace(/ \(Placeholder\)$/, '')).not.toMatch(
        /placeholder|for release|counsel|supplied by|\bOD-/i,
      );
    }
  });

  test('promises no time and no figure, and has no turnaround (OD-W2-05)', () => {
    expect(set.turnaround_notice).toBeNull();
    for (const text of [...set.steps.flatMap((e) => [e.title, e.text]), set.stuck_notice]) {
      expect(text).not.toMatch(/\d/);
      expect(text).not.toMatch(/\b(minute|hour|day|week|second)s?\b/i);
    }
  });

  test('promises no answer from support, whose line is not open (RG-20)', () => {
    for (const text of [...set.steps.flatMap((e) => [e.title, e.text]), set.stuck_notice]) {
      expect(text).not.toMatch(/support|contact|call us|ask us/i);
    }
  });

  test('claims no analysis, review or result outside its own step', () => {
    const claims = (word: RegExp): string[] =>
      set.steps.filter((e) => word.test(`${e.title} ${e.text}`)).map((e) => e.step);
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
