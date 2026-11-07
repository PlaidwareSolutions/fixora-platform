import type { ApiResult } from '@fixora/api-client';
import { describe, expect, it } from 'vitest';

import { changePasskey, passkeysSupported } from './passkeys';
import { type HistoryLike, takeResetToken } from './token-page';

const TOKEN = 'abcDEF123456_token-value~xyz';

function recordingHistory() {
  const urls: (string | URL | null | undefined)[] = [];
  const history: HistoryLike = {
    replaceState: (_data, _unused, url) => {
      urls.push(url);
    },
  };
  return { urls, history };
}

describe('takeResetToken (AC-05, AC-08)', () => {
  it('returns the token and replaces the address with the bare path in the same call', () => {
    const { urls, history } = recordingHistory();
    const token = takeResetToken(
      { pathname: '/reset-password', search: `?token=${TOKEN}&stytch_token_type=reset_password` },
      history,
    );
    expect(token).toBe(TOKEN);
    expect(urls).toEqual(['/reset-password']);
    expect(String(urls[0])).not.toContain(TOKEN);
  });

  it('removes a query that carries no token, or something that is not a token, and returns none', () => {
    for (const search of ['', '?x=1', '?token=', '?token=a b', '?token=<script>', '?token=short']) {
      const { urls, history } = recordingHistory();
      expect(takeResetToken({ pathname: '/reset-password', search }, history)).toBeUndefined();
      expect(urls).toEqual(['/reset-password']);
    }
  });
});

describe('passkeysSupported (D8)', () => {
  it('is true only where the browser has the credential API', () => {
    expect(passkeysSupported(undefined)).toBe(false);
    expect(passkeysSupported({})).toBe(false);
    expect(passkeysSupported({ PublicKeyCredential: function PublicKeyCredential() {} })).toBe(
      true,
    );
  });
});

describe('changePasskey (AC-06, D7)', () => {
  const failure = (code: string, status = 401): ApiResult<never> => ({
    ok: false,
    failure: {
      kind: 'api',
      status,
      code,
      message: 'm',
      retryable: false,
      details: {},
      correlationId: '11111111-1111-4111-8111-111111111111',
    },
  });
  const passthrough = { withRenewal: <T>(call: () => Promise<T>) => call() };
  const okAnswer = {
    ok: true,
    status: 200,
    replayed: false,
    correlationId: '11111111-1111-4111-8111-111111111111',
    data: { confirmed: true },
  } as unknown as ApiResult<unknown>;
  const gate = (answer: ApiResult<unknown>) => ({
    call: () => Promise.resolve(answer),
  });

  it('asks the server first and runs the provider call only when the sign-in is recent', async () => {
    const order: string[] = [];
    const result = await changePasskey({
      api: {
        call: () => {
          order.push('gate');
          return Promise.resolve(okAnswer);
        },
      } as never,
      session: passthrough,
      change: () => {
        order.push('change');
        return Promise.resolve({ kind: 'registered' });
      },
    });
    expect(result).toEqual({ kind: 'done' });
    expect(order).toEqual(['gate', 'change']);
  });

  it('asks the person to sign in again, and does not touch the provider, when the sign-in is stale', async () => {
    let changed = false;
    const result = await changePasskey({
      api: gate(failure('AUTH_RECENT_SIGN_IN_REQUIRED')) as never,
      session: passthrough,
      change: () => {
        changed = true;
        return Promise.resolve({ kind: 'registered' });
      },
    });
    expect(result).toEqual({ kind: 'step_up' });
    expect(changed).toBe(false);
  });

  it('treats an ended session the same way, and reports any other refusal as a state', async () => {
    const ended = await changePasskey({
      api: gate(failure('AUTH_CREDENTIAL_EXPIRED')) as never,
      session: passthrough,
      change: () => Promise.resolve({ kind: 'registered' }),
    });
    expect(ended).toEqual({ kind: 'step_up' });
    const down = await changePasskey({
      api: gate(failure('AUTH_PROVIDER_UNAVAILABLE', 503)) as never,
      session: passthrough,
      change: () => Promise.resolve({ kind: 'registered' }),
    });
    expect(down).toMatchObject({ kind: 'failed', state: 'provider_unavailable' });
  });

  it('maps a cancelled prompt and a provider refusal', async () => {
    const ok = gate(okAnswer);
    expect(
      await changePasskey({
        api: ok as never,
        session: passthrough,
        change: () => Promise.resolve({ kind: 'failed', reason: 'cancelled' }),
      }),
    ).toEqual({ kind: 'cancelled' });
    expect(
      await changePasskey({
        api: ok as never,
        session: passthrough,
        change: () => Promise.resolve({ kind: 'failed', reason: 'unavailable' }),
      }),
    ).toMatchObject({ kind: 'failed', state: 'provider_unavailable' });
  });
});
