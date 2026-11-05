import { describe, expect, test } from 'vitest';

import {
  type IntakeQuestionSet,
  assertIntakeQuestionSet,
  assertReleaseIntakeQuestions,
  placeholderIntakeQuestionSet,
} from './intake-questions.js';

/**
 * FIX-HO-004 D1 to D3, amendment A-17: the governed question set. The placeholder invents no
 * content: every prompt and notice says it is not for release, and a release composition refuses it.
 */
describe('the placeholder intake question set', () => {
  const set = placeholderIntakeQuestionSet();

  test('is valid, frozen, and marked not for release', () => {
    expect(() => {
      assertIntakeQuestionSet(set, 't');
    }).not.toThrow();
    expect(set.release_status).toBe('NOT_FOR_RELEASE');
    expect(Object.isFrozen(set)).toBe(true);
    expect(Object.isFrozen(set.questions)).toBe(true);
    expect(Object.isFrozen(set.outcome_notices)).toBe(true);
  });

  test('every prompt and every notice says it is a placeholder that is not for release', () => {
    for (const q of set.questions) expect(q.prompt).toMatch(/^PLACEHOLDER \(not for release\):/);
    for (const n of set.outcome_notices)
      expect(n.text).toMatch(/^PLACEHOLDER \(not for release\):/);
  });

  test('has intake and safety questions, one notice per outcome, a required description', () => {
    expect(new Set(set.questions.map((q) => q.section))).toEqual(new Set(['intake', 'safety']));
    expect(set.outcome_notices.map((n) => n.outcome).sort()).toEqual(['allow', 'deny', 'review']);
    expect(set.questions[0]).toMatchObject({
      question_key: 'placeholder_issue_description',
      answer_type: 'text',
      required: true,
    });
  });

  test('every key is a token the answer command accepts', () => {
    for (const q of set.questions) expect(q.question_key).toMatch(/^[a-z][a-z0-9._-]{0,63}$/);
  });
});

describe('assertIntakeQuestionSet', () => {
  const good = (): Record<string, unknown> => ({ ...placeholderIntakeQuestionSet() });
  const refuses = (mutate: (set: Record<string, unknown>) => void): void => {
    const set = good();
    mutate(set);
    expect(() => {
      assertIntakeQuestionSet(set, 't');
    }).toThrow(TypeError);
  };

  test('refuses malformed sets', () => {
    refuses((s) => (s.questions = []));
    refuses((s) => (s.release_status = 'MAYBE'));
    refuses((s) => (s.version = -1));
    refuses((s) => (s.outcome_notices = []));
    refuses(
      (s) =>
        (s.outcome_notices = [
          { outcome: 'allow', text: 'x' },
          { outcome: 'allow', text: 'x' },
          { outcome: 'deny', text: 'x' },
        ]),
    );
    refuses((s) => (s.questions = [(s.questions as unknown[])[0], (s.questions as unknown[])[0]]));
    refuses((s) => (s.questions = [{ question_key: 'Bad Key' }]));
  });

  test('the message never names a prompt', () => {
    try {
      assertIntakeQuestionSet({ ...good(), questions: [{ prompt: 'SECRET PROMPT' }] }, 't');
    } catch (error) {
      expect(String(error)).not.toContain('SECRET PROMPT');
    }
  });
});

describe('the release gate (D2)', () => {
  test('refuses an absent set and the placeholder', () => {
    expect(() => {
      assertReleaseIntakeQuestions(undefined);
    }).toThrow(/not for release/);
    expect(() => {
      assertReleaseIntakeQuestions(placeholderIntakeQuestionSet());
    }).toThrow(/not for release/);
  });

  test('accepts a governed set', () => {
    const governed: IntakeQuestionSet = {
      ...placeholderIntakeQuestionSet(),
      question_set_id: 'counsel-approved-test',
      version: 1,
      release_status: 'GOVERNED',
    };
    expect(() => {
      assertReleaseIntakeQuestions(governed);
    }).not.toThrow();
  });
});
