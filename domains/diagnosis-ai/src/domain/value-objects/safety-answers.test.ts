import { describe, expect, test } from 'vitest';

import { questionSetWithHazards } from '../../application/commands/safety-answers.test-support.js';
import { placeholderIntakeQuestionSet } from './intake-questions.js';
import {
  isStatementKey,
  readSafetyAnswers,
  safetyAnswerRule,
  safetyAttention,
} from './safety-answers.js';

/** G-HO-004-1: which answers need a person. No answer stops anything (OD-W2-04). */
const set = { ...questionSetWithHazards(), confirmationKeys: ['people_in_frame_agreed'] };
const calm = {
  placeholder_understood_emergency: true,
  placeholder_understood_not_watched: true,
  test_hazard_one: false,
  test_hazard_two: false,
};
const stored = (answers: Record<string, unknown>) =>
  Object.entries(answers).map(([questionKey, answer]) => ({ questionKey, answer }));
const attention = (answers: Record<string, unknown>) => safetyAttention(set, stored(answers));

describe('the safety answers that need a person', () => {
  test('every question answered no and every statement answered needs nobody', () => {
    expect(attention(calm)).toBeNull();
    expect(attention({ ...calm, placeholder_happened_before: true })).toBeNull();
  });

  test('a yes to a safety question needs a person, whatever else was answered', () => {
    expect(attention({ ...calm, test_hazard_two: true })).toBe('YES');
    expect(attention({ test_hazard_one: true })).toBe('YES');
  });

  test('a statement is confirmed or not: neither answer is a danger', () => {
    expect(attention({ ...calm, placeholder_understood_emergency: false })).toBeNull();
    expect(isStatementKey('understood_x')).toBe(true);
    // a hazard question is never taken for a statement by a similar word
    for (const key of ['misunderstood_x', 'understood', 'gas_understoodx']) {
      expect(isStatementKey(key), key).toBe(false);
    }
  });

  test('no answer, and an answer that is not yes or no, need a person', () => {
    for (const key of ['test_hazard_one', 'placeholder_understood_emergency']) {
      const missing = Object.fromEntries(Object.entries(calm).filter(([k]) => k !== key));
      expect(attention(missing), key).toBe('UNCLEAR');
    }
    expect(attention({})).toBe('UNCLEAR');
    for (const unreadable of ['yes', 'true', 1, [], {}, '']) {
      expect(attention({ ...calm, test_hazard_one: unreadable })).toBe('UNCLEAR');
    }
  });

  test('a key the set does not know is read as a question, so an earlier set hides no yes', () => {
    expect(attention({ ...calm, placeholder_safety_1: true })).toBe('YES');
    expect(attention({ ...calm, placeholder_safety_1: 'text' })).toBe('UNCLEAR');
    expect(attention({ ...calm, placeholder_safety_1: false })).toBeNull();
    // also one that is named like a statement: nobody can tell what it said
    expect(attention({ ...calm, old_understood_x: true })).toBe('YES');
  });

  test('a confirmation asked outside the set is not a danger, now or in an earlier release', () => {
    const elsewhere = {
      people_in_frame_agreed: true,
      people_in_frame_confirmed: true,
      placeholder_intake_2: true,
      placeholder_intake_3: 'text',
    };
    expect(attention({ ...calm, ...elsewhere })).toBeNull();
    expect(readSafetyAnswers(set, stored({ ...calm, ...elsewhere }))).toHaveLength(4);
    expect(attention({ ...calm, ...elsewhere, test_hazard_one: true })).toBe('YES');
    // a safety question of the set is one, whatever its key was used for before
    const again = {
      ...set,
      questions: set.questions.map((q) =>
        q.question_key === 'test_hazard_one' ? { ...q, question_key: 'placeholder_intake_2' } : q,
      ),
    };
    expect(safetyAttention(again, stored({ ...calm, placeholder_intake_2: true }))).toBe('YES');
    expect(safetyAnswerRule(again).calmKeys).not.toContain('placeholder_intake_2');
  });

  test('the reviewer reads every safety question, what needs a person first', () => {
    const read = readSafetyAnswers(
      set,
      stored({ ...calm, test_hazard_two: true, test_hazard_one: 'text', old_key: true }),
    );
    expect(read.map((a) => [a.questionKey, a.kind, a.answer, a.attention])).toEqual([
      ['test_hazard_two', 'question', 'yes', 'YES'],
      ['old_key', 'unknown', 'yes', 'YES'],
      ['test_hazard_one', 'question', 'unreadable', 'UNCLEAR'],
      ['placeholder_understood_emergency', 'statement', 'yes', null],
      ['placeholder_understood_not_watched', 'statement', 'yes', null],
    ]);
    expect(read[1]?.prompt).toBeNull();
    expect(read[0]?.prompt).toBe('Test question two?');
  });

  test('the set in force today asks only statements, so its answers are no danger', () => {
    const today = { ...placeholderIntakeQuestionSet(), confirmationKeys: [] };
    const safety = today.questions.filter((q) => q.section === 'safety');
    expect(safety.every((q) => isStatementKey(q.question_key))).toBe(true);
    expect(
      safetyAttention(today, stored({ ...calm, test_hazard_one: true })),
      'a question of another set',
    ).toBe('YES');
  });
});
