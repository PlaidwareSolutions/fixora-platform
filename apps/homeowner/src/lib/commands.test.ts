import type { ApiResult, Intent } from '@fixora/api-client';
import { createSessionController } from '@fixora/auth-client';
import { describe, expect, it } from 'vitest';

import { submitCommand } from './commands';
import { scriptedProvider } from './test-services';

const C = '22222222-2222-4222-8222-222222222222';
const failure = (status: number, code: string, details: Record<string, unknown> = {}) =>
  ({
    ok: false,
    failure: {
      kind: 'api',
      status,
      code,
      message: '',
      retryable: false,
      details,
      correlationId: C,
    },
  }) as const satisfies ApiResult<never>;
const noSleep = () => Promise.resolve();

async function signedIn() {
  const session = createSessionController({ provider: scriptedProvider() });
  await session.restore();
  return session;
}

describe('submitCommand', () => {
  it('on VERSION_CONFLICT refetches once, reports the conflict with current_version and sends once (AC-10)', async () => {
    let sent = 0;
    let refetched = 0;
    const outcome = await submitCommand({
      session: await signedIn(),
      send: () => {
        sent += 1;
        return Promise.resolve(failure(409, 'VERSION_CONFLICT', { current_version: 7 }));
      },
      refetch: () => {
        refetched += 1;
      },
      sleep: noSleep,
    });
    expect(outcome).toMatchObject({ ok: false, state: 'conflict', currentVersion: 7 });
    expect(sent).toBe(1); // nothing overwrites: the same write is not repeated
    expect(refetched).toBe(1);
  });

  it('says the conflict only once the new read is settled', async () => {
    const session = await signedIn();
    let settle = (): void => undefined;
    let said = false;
    const run = submitCommand({
      session,
      send: () => Promise.resolve(failure(409, 'VERSION_CONFLICT', { current_version: 7 })),
      refetch: () =>
        new Promise<void>((resolve) => {
          settle = resolve;
        }),
    }).then(() => {
      said = true;
    });
    await new Promise((resolve) => setTimeout(resolve, 5));
    expect(said).toBe(false);
    settle();
    await run;
    expect(said).toBe(true);
  });

  it('does not refetch on other failures or on success', async () => {
    let refetched = 0;
    const refetch = () => {
      refetched += 1;
    };
    await submitCommand({
      session: await signedIn(),
      send: () => Promise.resolve(failure(403, 'AUTH_FORBIDDEN')),
      refetch,
      sleep: noSleep,
    });
    await submitCommand({
      session: await signedIn(),
      send: () =>
        Promise.resolve({ ok: true, status: 200, data: {}, replayed: false, correlationId: C }),
      refetch,
      sleep: noSleep,
    });
    expect(refetched).toBe(0);
  });

  it('renews an expired credential once and resends with the same idempotency key (review 2)', async () => {
    const keys: string[] = [];
    let restores = 0;
    const session = createSessionController({
      provider: scriptedProvider({
        restore: () => {
          restores += 1;
          return Promise.resolve('signed_in');
        },
      }),
    });
    await session.restore();
    restores = 0;
    const answers: ApiResult<object>[] = [
      failure(401, 'AUTH_CREDENTIAL_EXPIRED'),
      { ok: true, status: 201, data: {}, replayed: false, correlationId: C },
    ];
    const outcome = await submitCommand({
      session,
      send: (intent: Intent) => {
        keys.push(intent.idempotencyKey);
        return Promise.resolve(answers.shift() ?? failure(500, 'X'));
      },
      sleep: noSleep,
    });
    expect(outcome.ok).toBe(true);
    expect(restores).toBe(1);
    expect(keys).toHaveLength(2);
    expect(new Set(keys).size).toBe(1);
    expect(session.getState().status).toBe('signed_in');
  });

  it('marks the session expired when the renewal does not help, after one resend only', async () => {
    let sent = 0;
    const session = await signedIn();
    const outcome = await submitCommand({
      session,
      send: () => {
        sent += 1;
        return Promise.resolve(failure(401, 'AUTH_CREDENTIAL_EXPIRED'));
      },
      sleep: noSleep,
    });
    expect(outcome).toMatchObject({ ok: false, state: 'session_expired' });
    expect(sent).toBe(2);
    expect(session.getState().status).toBe('session_expired');
  });
});

describe('submitCommand is bound to the person it was started for (G-CMD-RETRY-PERSON-1)', () => {
  const unavailable = () => failure(503, 'SERVICE_UNAVAILABLE');

  it('a 503, then a sign-out during the wait: ONE send, aborted, nothing more', async () => {
    const session = await signedIn();
    let sent = 0;
    const outcome = await submitCommand({
      session,
      send: () => {
        sent += 1;
        return Promise.resolve(unavailable());
      },
      sleep: () => session.signOut(),
    });
    expect(sent).toBe(1);
    expect(outcome).toMatchObject({ ok: false, state: 'aborted' });
  });

  it("a 503, then another call's renewal finds another person during the wait: ONE send, aborted", async () => {
    let person = 'person-a';
    const session = createSessionController({
      provider: scriptedProvider({ subject: () => person }),
    });
    await session.restore();
    let sent = 0;
    const outcome = await submitCommand({
      session,
      send: () => {
        sent += 1;
        return Promise.resolve(unavailable());
      },
      sleep: async () => {
        person = 'person-b';
        await session.withRenewal(
          () => Promise.resolve(failure(401, 'AUTH_CREDENTIAL_EXPIRED')),
          (answer) => !answer.ok,
        );
      },
    });
    expect(session.getState()).toMatchObject({ status: 'signed_in', epoch: 1 });
    expect(sent).toBe(1);
    expect(outcome).toMatchObject({ ok: false, state: 'aborted' });
  });

  it('a 503 with the same person throughout is retried as before, with the same key', async () => {
    const keys: string[] = [];
    const outcome = await submitCommand({
      session: await signedIn(),
      send: (intent: Intent) => {
        keys.push(intent.idempotencyKey);
        return Promise.resolve(unavailable());
      },
      sleep: noSleep,
    });
    expect(keys).toHaveLength(3);
    expect(new Set(keys).size).toBe(1);
    expect(outcome).toMatchObject({ ok: false, state: 'unavailable' });
  });
});
