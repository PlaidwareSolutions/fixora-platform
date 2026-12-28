import { describe, expect, test } from 'vitest';

import {
  type IntakeQuestionSet,
  assertIntakeQuestionSet,
  assertReleaseIntakeQuestions,
  placeholderIntakeQuestionSet,
} from './intake-questions.js';

/**
 * FIX-HO-004 D1 to D3, amendment A-17 and the owner decision of 2026-12-26: the
 * draft question set reads as the finished product, and a release composition refuses it.
 */
describe('the placeholder intake question set', () => {
  const set = placeholderIntakeQuestionSet();
  const texts = [...set.questions.map((q) => q.prompt), ...set.outcome_notices.map((n) => n.text)];

  test('is valid, frozen, and marked not for release', () => {
    expect(() => {
      assertIntakeQuestionSet(set, 't');
    }).not.toThrow();
    expect(set.release_status).toBe('NOT_FOR_RELEASE');
    expect(Object.isFrozen(set)).toBe(true);
    expect(Object.isFrozen(set.questions)).toBe(true);
    expect(Object.isFrozen(set.outcome_notices)).toBe(true);
  });

  test('each section and each notice ends with the one mark, and no text describes itself', () => {
    for (const section of ['intake', 'safety']) {
      const prompts = set.questions.filter((q) => q.section === section).map((q) => q.prompt);
      expect(prompts.map((p) => p.endsWith(' (Placeholder)'))).toEqual(
        prompts.map((_, index) => index === prompts.length - 1),
      );
    }
    for (const n of set.outcome_notices) expect(n.text).toMatch(/ \(Placeholder\)$/);
    for (const text of texts) {
      expect(text.replace(/ \(Placeholder\)$/, '')).not.toMatch(
        /placeholder|for release|counsel|supplied by|\bOD-/i,
      );
    }
  });

  test('no safety text reads as if an answer had an effect, because none has (G-HO-004-1)', () => {
    const safety = set.questions.filter((q) => q.section === 'safety').map((q) => q.prompt);
    // sentences to read and understand, not hazard questions
    for (const prompt of safety) expect(prompt).toMatch(/Have you read and understood this\?/);
    expect(safety.join(' ')).toMatch(/Nobody is alerted by them/);
    // the first page of all: what to do in danger and that nobody is alerted, before the question,
    // and no invitation to report a hazard there
    const intake = set.questions.filter((q) => q.section === 'intake').map((q) => q.prompt);
    expect(intake[0]).toMatch(/^If there is danger right now.*Nobody is alerted by what you write/);
    for (const prompt of intake) {
      expect(prompt).not.toMatch(
        /\b(hear|smell|odou?r|leak|smoke|sparks?|fire|carbon monoxide)\b/i,
      );
      expect(prompt).not.toMatch(/\bgas\b(?! company)/i);
    }
    // the general emergency advice, on the first page, the safety page and with every outcome
    for (const text of [
      intake[0] ?? '',
      safety[0] ?? '',
      ...set.outcome_notices.map((n) => n.text),
    ]) {
      expect(text).toMatch(/leave the home/);
      expect(text).toMatch(/call 911 or the gas company/);
    }
    for (const text of texts) {
      expect(text).not.toMatch(/we (have|will|are) (alert|call|send|notif|tell)/i);
      expect(text).not.toMatch(/you are safe|all clear|no risk|(?<!that your )home is safe/i);
    }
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

  test('the allow and review notices are true at every step they are shown at', () => {
    // both stay on the page after the case was sent, reviewed, answered or cancelled
    for (const notice of set.outcome_notices) {
      expect(notice.text).not.toMatch(/you can go on|needs to review|has been sent/i);
    }
  });

  test('no notice suggests that the answers were checked: only their number is (round 4 decision 3)', () => {
    for (const notice of set.outcome_notices) {
      expect(notice.text).not.toMatch(/safety check|your answers|we checked/i);
    }
  });

  test('exactly the statements to confirm carry the key the app asks to read again', () => {
    const marked = set.questions.filter((q) => /(?:^|_)understood_/.test(q.question_key));
    expect(marked).toEqual(
      set.questions.filter((q) => q.prompt.includes('Have you read and understood')),
    );
    expect(marked.map((q) => [q.section, q.answer_type, q.required])).toEqual([
      ['safety', 'yes_no', true],
      ['safety', 'yes_no', true],
    ]);
  });

  test('a changed statement has its own key: no answer to an earlier text counts for it', () => {
    const keys = set.questions.map((q) => q.question_key);
    for (const old of ['intake_2', 'intake_3', 'safety_1', 'safety_2']) {
      expect(keys).not.toContain(`placeholder_${old}`);
    }
    expect(set.version).toBeGreaterThan(1);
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

  const withQuestion = (q: Record<string, unknown>) => ({
    ...good(),
    questions: [
      {
        question_key: 'gas_smell',
        section: 'safety',
        prompt: 'Test?',
        answer_type: 'yes_no',
        required: true,
        ...q,
      },
    ],
  });
  test('what a question means agrees with its key, section and type (G-HO-004-1)', () => {
    const accepts = (q: Record<string, unknown>) => {
      try {
        assertIntakeQuestionSet(withQuestion(q), 't');
        return true;
      } catch {
        return false;
      }
    };
    expect(accepts({ meaning: 'YES_IS_DANGER' })).toBe(true);
    expect(accepts({ question_key: 'understood_x', meaning: 'STATEMENT' })).toBe(true);
    expect(accepts({ section: 'intake', meaning: 'NOT_SAFETY' })).toBe(true);
    for (const [what, q] of Object.entries({
      'a danger question among the questions about the problem': {
        section: 'intake',
        meaning: 'YES_IS_DANGER',
      },
      'a danger question with the key of a statement': {
        question_key: 'understood_gas',
        meaning: 'YES_IS_DANGER',
      },
      'the key of a statement and nothing said': { question_key: 'understood_gas' },
      'a statement without its key': { meaning: 'STATEMENT' },
      'a safety question said to be none': { meaning: 'NOT_SAFETY' },
      'a question whose no is the danger': { meaning: 'NO_IS_DANGER' },
      'a safety question with a text answer': { answer_type: 'text' },
      'a text question that says a yes is a danger': {
        section: 'intake',
        answer_type: 'text',
        meaning: 'YES_IS_DANGER',
      },
    })) {
      expect(accepts(q), what).toBe(false);
    }
    // a similar word does not make a statement
    for (const question_key of ['misunderstood_x', 'understood', 'gas_understoodx']) {
      expect(accepts({ question_key, meaning: 'YES_IS_DANGER' }), question_key).toBe(true);
    }
  });

  test('a release takes no yes or no question that does not say what it means', () => {
    for (const section of ['intake', 'safety']) {
      const silent = {
        ...withQuestion({ section }),
        release_status: 'GOVERNED',
      } as unknown as IntakeQuestionSet;
      expect(() => {
        assertIntakeQuestionSet(silent, 't');
      }).not.toThrow();
      expect(() => {
        assertReleaseIntakeQuestions(silent);
      }).toThrow(/does not say what it means/);
    }
  });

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
