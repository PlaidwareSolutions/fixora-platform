import { describe, expect, it } from 'vitest';

import {
  type Question,
  changesOf,
  currentValue,
  fromWire,
  missingRequired,
  savedValues,
  toWire,
} from './answers';

const text = (key: string, required = false): Question => ({
  question_key: key,
  section: 'intake',
  prompt: 'p',
  answer_type: 'text',
  required,
});
const yesNo = (key: string, required = false): Question => ({
  question_key: key,
  section: 'safety',
  prompt: 'p',
  answer_type: 'yes_no',
  required,
});

describe('answer values', () => {
  it('maps form values to wire values and back', () => {
    expect(toWire(text('a'), 'hello')).toBe('hello');
    expect(toWire(text('a'), '   ')).toBeUndefined();
    expect(toWire(yesNo('b'), 'yes')).toBe(true);
    expect(toWire(yesNo('b'), 'no')).toBe(false);
    expect(toWire(yesNo('b'), '')).toBeUndefined();
    expect(fromWire(yesNo('b'), true)).toBe('yes');
    expect(fromWire(yesNo('b'), false)).toBe('no');
    expect(fromWire(yesNo('b'), 'maybe')).toBe('');
    expect(fromWire(text('a'), { odd: 1 })).toBe('');
  });

  it('keeps no reading of an answer beyond whether it is empty', () => {
    // the same required check for any content: a "yes" to a safety question is just a value
    const questions = [yesNo('s', true)];
    expect(missingRequired(questions, 'safety', { s: 'yes' }, {})).toEqual([]);
    expect(missingRequired(questions, 'safety', { s: 'no' }, {})).toEqual([]);
    expect(missingRequired(questions, 'safety', {}, {})).toEqual(['s']);
  });

  it('a statement answered No is not confirmed yet; a No to any other question is an answer', () => {
    const questions = [yesNo('x_understood_this', true), yesNo('gas_smell', true)];
    const no = { x_understood_this: 'no', gas_smell: 'no' };
    expect(missingRequired(questions, 'safety', no, {})).toEqual(['x_understood_this']);
    // a No saved earlier brings the person back to it
    expect(missingRequired(questions, 'safety', {}, no)).toEqual(['x_understood_this']);
    expect(missingRequired(questions, 'safety', { x_understood_this: 'yes' }, no)).toEqual([]);
    // an optional one is never held
    expect(missingRequired([yesNo('x_understood_this')], 'safety', no, {})).toEqual([]);
  });

  it('prefers what was typed over what the server holds, and sends only real changes', () => {
    const questions = [text('a'), text('b')];
    const saved = savedValues(questions, [{ question_key: 'a', answer: 'old' }]);
    expect(saved).toEqual({ a: 'old', b: '' });
    expect(currentValue(text('a'), { a: 'new' }, saved)).toBe('new');
    expect(changesOf(questions, 'intake', { a: 'old' }, saved)).toEqual([]);
    const changes = changesOf(questions, 'intake', { a: 'new', b: 'x' }, saved);
    expect(changes.map((c) => [c.question.question_key, c.wire])).toEqual([
      ['a', 'new'],
      ['b', 'x'],
    ]);
  });

  it('a section sends only its own questions', () => {
    const questions = [text('a'), yesNo('b')];
    expect(
      changesOf(questions, 'safety', { a: 'x', b: 'yes' }, {}).map((c) => c.question.question_key),
    ).toEqual(['b']);
  });

  it('clearing a saved optional text answer sends an empty answer (the API empties, never deletes)', () => {
    const questions = [text('a'), text('b'), yesNo('c')];
    const saved = { a: 'old', b: '', c: 'yes' };
    const changes = changesOf(questions, 'intake', { a: '   ', b: '  ' }, saved);
    expect(changes.map((c) => [c.question.question_key, c.wire])).toEqual([['a', '']]);
    // a yes/no answer cannot be cleared; an untouched blank sends nothing
    expect(changesOf(questions, 'safety', { c: '' }, saved)).toEqual([]);
  });
});
