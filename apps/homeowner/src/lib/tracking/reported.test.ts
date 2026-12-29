import type { ApiClient, ApiFailure } from '@fixora/api-client';
import { describe, expect, it } from 'vitest';

import { loadReported } from './reported';

const HOME = '77777777-7777-4777-8777-777777777777';
const CASE = '88888888-8888-4888-8888-888888888888';
const ABOUT = { propertyId: HOME, caseId: CASE };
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
const load = (over?: Readonly<Record<string, unknown>>) =>
  loadReported(client(over).api, ABOUT, 'c');

describe('loadReported', () => {
  it('answers the address and the words of the household', async () => {
    expect(await load()).toEqual({
      ok: true,
      data: { home: '12 Sample Street, Katy, TX 77406', words: 'Water under the sink' },
    });
  });

  it('asks nothing when the request names no home or no case', async () => {
    const { api, asked } = client();
    for (const about of [
      undefined,
      { ...ABOUT, caseId: undefined },
      { ...ABOUT, propertyId: undefined },
    ])
      expect(await loadReported(api, about, 'c')).toEqual({ ok: true, data: {} });
    expect(asked).toEqual([]);
  });

  it('leaves out what is refused, part by part', async () => {
    expect(await load({ getProperty: refused(403, 'AUTH_FORBIDDEN') })).toEqual({
      ok: true,
      data: { words: 'Water under the sink' },
    });
    expect(await load({ getDiagnosticCase: refused(404, 'DIAGNOSIS_CASE_NOT_FOUND') })).toEqual({
      ok: true,
      data: { home: '12 Sample Street, Katy, TX 77406' },
    });
  });

  it('fails when a part could not be read for another reason', async () => {
    const down = refused(503, 'INTERNAL_UNEXPECTED');
    for (const operation of Object.keys(ANSWERS))
      expect(await load({ [operation]: down }), operation).toBe(down);
  });

  it('repeats no answer about safety, no answer of another kind and no empty one', async () => {
    for (const [question, answer] of [
      [{ section: 'safety', answer_type: 'text' }, 'x'],
      [{ section: 'intake', answer_type: 'yes_no' }, true],
      [{ section: 'intake', answer_type: 'text' }, '  '],
      [{ section: 'intake', answer_type: 'text' }, 7],
    ] as const) {
      const got = await load({
        getIntakeQuestions: {
          ok: true,
          data: { questions: [{ question_key: 'what', ...question }] },
        },
        getDiagnosticCase: {
          ok: true,
          data: { intake_answers: [{ question_key: 'what', answer }] },
        },
      });
      expect(got, JSON.stringify(question)).toEqual({
        ok: true,
        data: { home: '12 Sample Street, Katy, TX 77406' },
      });
    }
  });
});
