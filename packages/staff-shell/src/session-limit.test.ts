import type { ApiClient, ApiResult } from '@fixora/api-client';
import { describe, expect, it } from 'vitest';

import { createNoticeStore } from './notices.js';
import { guardSessionLimit } from './session-limit.js';

/** FIX-SEC-004 D16: a refusal for the staff session's age signs out once and says why. */
const refused = (code: string): ApiResult<unknown> => ({
  ok: false,
  failure: {
    kind: 'api',
    status: 401,
    code,
    message: 'x',
    retryable: false,
    details: {},
    correlationId: 'c-1',
  },
});

function harness(answers: ApiResult<unknown>[]) {
  const signOuts: number[] = [];
  const reports: Record<string, unknown>[] = [];
  const notices = createNoticeStore();
  const inner = {
    call: () => Promise.resolve(answers.shift() ?? refused('X')),
  } as unknown as ApiClient;
  const api = guardSessionLimit(
    inner,
    {
      signOut: () => {
        signOuts.push(1);
        return Promise.resolve();
      },
    },
    notices,
    { report: (fields) => reports.push({ ...fields }) },
  );
  return { api, signOuts, reports, notices };
}

describe('guardSessionLimit', () => {
  it('signs out, raises the notice and reports by name only, returning the answer unchanged', async () => {
    const { api, signOuts, reports, notices } = harness([refused('AUTH_SESSION_TOO_OLD')]);
    const answer = await api.call('getCurrentUserContext', {});
    expect(answer).toEqual(refused('AUTH_SESSION_TOO_OLD'));
    expect(signOuts).toHaveLength(1);
    expect(notices.has('staff_session_limit')).toBe(true);
    expect(reports).toEqual([
      { kind: 'error', name: 'session_limit_reached', route: '/', correlationId: 'c-1' },
    ]);
  });

  it('does nothing for any other answer, a missing factor included', async () => {
    const { api, signOuts, notices } = harness([
      refused('AUTH_MULTI_FACTOR_REQUIRED'),
      refused('AUTH_CREDENTIAL_EXPIRED'),
      { ok: true, data: {}, meta: {} } as unknown as ApiResult<unknown>,
    ]);
    for (let n = 0; n < 3; n += 1) await api.call('getCurrentUserContext', {});
    expect(signOuts).toHaveLength(0);
    expect(notices.has('staff_session_limit')).toBe(false);
  });

  it('signs out once when several calls are refused together', async () => {
    const { api, signOuts } = harness([
      refused('AUTH_SESSION_TOO_OLD'),
      refused('AUTH_SESSION_TOO_OLD'),
    ]);
    await Promise.all([
      api.call('getCurrentUserContext', {}),
      api.call('listHumanReviewQueue', {}),
    ]);
    expect(signOuts).toHaveLength(1);
  });
});
