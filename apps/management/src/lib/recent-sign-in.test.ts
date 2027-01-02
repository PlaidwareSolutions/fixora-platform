import { createApiClient } from '@fixora/api-client';
import { describe, expect, it } from 'vitest';

import { createNoticeStore } from '@fixora/staff-shell';
import { confirmRecentSignIn } from './recent-sign-in';
import { scriptedProvider, testServices } from './test-services';

/**
 * FIX-MGMT-001 D10: the recent sign-in verdict through the real `@fixora/api-client` and the real
 * session controller, over a recording `fetch` that answers with the API's envelopes.
 */
const KEY = '11111111-1111-4111-8111-111111111111';

function api(responses: Response[]) {
  const seen: string[] = [];
  const client = createApiClient({
    baseUrl: 'https://api.example.test',
    client: { app: 'management-web', version: 't', buildId: 't' },
    credential: () => 'credential.for.test',
    fetch: (url: string | URL | Request) => {
      seen.push(typeof url === 'string' ? url : url instanceof URL ? url.href : url.url);
      const next = responses.shift();
      if (next === undefined) throw new Error('no scripted response');
      return Promise.resolve(next);
    },
  });
  return { client, seen };
}

const json = (status: number, body: unknown): Response =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const problem = (status: number, code: string): Response =>
  json(status, { error: { code, message: 'text', retryable: false, details: {} } });

async function signedIn(
  restore: () => Promise<'signed_in' | 'signed_out'> = () => Promise.resolve('signed_in'),
) {
  const parts = testServices(scriptedProvider({ restore }));
  await parts.session.restore();
  return parts;
}

describe('confirmRecentSignIn (FIX-MGMT-001 D10)', () => {
  it('a 200 is "recent": nothing is raised and the session stays', async () => {
    const { session } = await signedIn();
    const notices = createNoticeStore();
    const { client, seen } = api([
      json(200, { data: { recent: true }, meta: { request_id: KEY, correlation_id: KEY } }),
    ]);
    expect(await confirmRecentSignIn({ api: client, session, notices })).toEqual({
      kind: 'recent',
    });
    expect(seen).toEqual(['https://api.example.test/api/v1/me/recent-sign-in']);
    expect(notices.has('recent_sign_in_required')).toBe(false);
    expect(session.getState().status).toBe('signed_in');
  });

  it('AUTH_RECENT_SIGN_IN_REQUIRED is a step-up: the notice is raised and the session ended in place', async () => {
    const { session } = await signedIn();
    const notices = createNoticeStore();
    const { client, seen } = api([problem(401, 'AUTH_RECENT_SIGN_IN_REQUIRED')]);
    expect(await confirmRecentSignIn({ api: client, session, notices })).toEqual({
      kind: 'step_up',
    });
    expect(notices.has('recent_sign_in_required')).toBe(true);
    expect(session.getState()).toMatchObject({ status: 'session_expired', confirmOnly: true });
    // no renewal and no resend: renewing the same session does not make the sign-in recent
    expect(seen).toHaveLength(1);
  });

  it('an expired credential that one renewal does not cure is a step-up too', async () => {
    let restores = 0;
    const { session } = await signedIn(() => {
      restores += 1;
      return Promise.resolve(restores === 1 ? 'signed_in' : 'signed_out');
    });
    const notices = createNoticeStore();
    const { client } = api([problem(401, 'AUTH_CREDENTIAL_EXPIRED')]);
    expect(await confirmRecentSignIn({ api: client, session, notices })).toEqual({
      kind: 'step_up',
    });
    expect(notices.has('recent_sign_in_required')).toBe(true);
    // the session is really over, and nothing says otherwise
    expect(session.getState()).toEqual({ status: 'session_expired' });
  });

  it.each([
    [503, 'AUTH_AUTHORIZER_UNAVAILABLE', 'unavailable'],
    [403, 'AUTH_FORBIDDEN', 'forbidden'],
    // the shared mapping reads these as an ended session (FIX-OPSW-001 M-3); signing in again over
    // the same session cures neither, so no step-up is asked
    [401, 'AUTH_MULTI_FACTOR_REQUIRED', 'session_expired'],
    [401, 'AUTH_SESSION_TOO_OLD', 'session_expired'],
  ] as const)(
    '%s %s is a failure with its state, never "recent" and no step-up',
    async (status, code, state) => {
      const { session } = await signedIn();
      const notices = createNoticeStore();
      const { client } = api([problem(status, code)]);
      const outcome = await confirmRecentSignIn({ api: client, session, notices });
      expect(outcome).toMatchObject({ kind: 'failed', state });
      expect(notices.has('recent_sign_in_required')).toBe(false);
      expect(session.getState().status).toBe('signed_in');
    },
  );
});
