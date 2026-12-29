import type { ApiClient, ApiFailure } from '@fixora/api-client';
import { describe, expect, it } from 'vitest';

import { loadReportedHome, loadReportedWords } from './reported';

const HOME = '77777777-7777-4777-8777-777777777777';
const CASE = '88888888-8888-4888-8888-888888888888';
const refused = (status: number, code: string) => ({
  ok: false,
  failure: {
    kind: 'api',
    status,
    code,
    message: '',
    retryable: false,
    details: {},
    correlationId: 'c',
  } satisfies ApiFailure,
});
const ANSWERS: Readonly<Record<string, unknown>> = {
  getProperty: {
    ok: true,
    data: {
      address: {
        line1: '12 Sample Street',
        line2: null,
        city: 'Katy',
        region_code: 'TX',
        postal_code: '77406',
      },
    },
  },
  getDiagnosticCase: {
    ok: true,
    data: { intake_answers: [{ question_key: 'what', answer: ' Water under the sink ' }] },
  },
  getIntakeQuestions: {
    ok: true,
    data: { questions: [{ question_key: 'what', section: 'intake', answer_type: 'text' }] },
  },
};
function client(over: Readonly<Record<string, unknown>> = {}) {
  const asked: string[] = [];
  const api = {
    call: (operation: string) => {
      asked.push(operation);
      return Promise.resolve({ ...ANSWERS, ...over }[operation]);
    },
  } as unknown as Pick<ApiClient, 'call'>;
  return { api, asked };
}
type Answers = Readonly<Record<string, unknown>>;
const home = (over?: Answers) => loadReportedHome(client(over).api, HOME, 'c');
const words = (over?: Answers) => loadReportedWords(client(over).api, CASE, 'c');
const asks = (...questions: readonly Record<string, unknown>[]) => ({
  getIntakeQuestions: { ok: true, data: { questions } },
});
const answered = (...answers: readonly (readonly [string, unknown])[]) => ({
  getDiagnosticCase: {
    ok: true,
    data: { intake_answers: answers.map(([question_key, answer]) => ({ question_key, answer })) },
  },
});
const question = (question_key: string, section = 'intake', answer_type = 'text') => ({
  question_key,
  section,
  answer_type,
});

describe('what was reported and for which home', () => {
  it('answers the address and the words of the household', async () => {
    expect(await home()).toEqual({ ok: true, data: '12 Sample Street, Katy, TX 77406' });
    expect(await words()).toEqual({ ok: true, data: 'Water under the sink' });
  });

  it('asks nothing when the request names no home or no case', async () => {
    const { api, asked } = client();
    expect(await loadReportedHome(api, undefined, 'c')).toEqual({ ok: true, data: undefined });
    expect(await loadReportedWords(api, undefined, 'c')).toEqual({ ok: true, data: undefined });
    expect(asked).toEqual([]);
  });

  it('leaves out what is refused', async () => {
    const nothing = { ok: true, data: undefined };
    expect(await home({ getProperty: refused(403, 'AUTH_FORBIDDEN') })).toEqual(nothing);
    for (const operation of ['getDiagnosticCase', 'getIntakeQuestions'])
      expect(
        await words({ [operation]: refused(404, 'DIAGNOSIS_CASE_NOT_FOUND') }),
        operation,
      ).toEqual(nothing);
  });

  it('fails only the read whose part could not be read', async () => {
    const down = refused(503, 'INTERNAL_UNEXPECTED');
    expect(await home({ getProperty: down })).toBe(down);
    expect(await words({ getProperty: down })).toMatchObject({ ok: true });
    for (const operation of ['getDiagnosticCase', 'getIntakeQuestions']) {
      expect(await words({ [operation]: down }), operation).toBe(down);
      expect(await home({ [operation]: down }), operation).toMatchObject({ ok: true });
    }
  });

  it('takes the first question that was answered in writing, in the order they are asked', async () => {
    const set = asks(question('new'), question('what'), question('more'));
    expect(
      await words({ ...set, ...answered(['more', 'Also noisy'], ['what', 'A leak']) }),
    ).toEqual({ ok: true, data: 'A leak' });
    expect(await words({ ...set, ...answered(['what', '  '], ['more', 'Also noisy']) })).toEqual({
      ok: true,
      data: 'Also noisy',
    });
  });

  it('repeats no answer about safety, none of another kind, none to a question no longer asked', async () => {
    for (const over of [
      { ...asks(question('what', 'safety')), ...answered(['what', 'x']) },
      { ...asks(question('what', 'intake', 'yes_no')), ...answered(['what', true]) },
      { ...asks(question('what')), ...answered(['what', 7]) },
      { ...asks(question('what')), ...answered(['old', 'x']) },
    ])
      expect(await words(over), JSON.stringify(over)).toEqual({ ok: true, data: undefined });
  });
});
