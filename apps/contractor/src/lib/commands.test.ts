import type { ApiResult, Intent } from '@fixora/api-client';
import { createSessionController } from '@fixora/auth-client';
import { describe, expect, it } from 'vitest';

import {
  type LastSubmission,
  type SentBefore,
  lastSent,
  repeatOf,
  submitCommand,
  unsettledSent,
} from './commands';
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

describe('one key per submission, for every form (`repeatOf`)', () => {
  /** A server that keeps keys as the real one does, before it looks at anything else. */
  function keyed() {
    const kept = new Map<string, string>();
    const keys: string[] = [];
    let lose = 0;
    return {
      keys,
      loseNext: () => {
        lose += 1;
      },
      send: (intent: Intent, body: string): Promise<ApiResult<string>> => {
        keys.push(intent.idempotencyKey);
        const known = kept.get(intent.idempotencyKey);
        if (known !== undefined && known !== body) {
          return Promise.resolve(failure(409, 'IDEMPOTENCY_KEY_REUSED'));
        }
        kept.set(intent.idempotencyKey, body);
        if (lose > 0) {
          lose -= 1;
          return Promise.resolve(failure(500, 'INTERNAL_UNEXPECTED'));
        }
        return Promise.resolve({
          ok: true,
          status: 200,
          data: body,
          replayed: known !== undefined,
          correlationId: C,
        });
      },
    };
  }

  /** The presses of one mounted form, as `useCommand` runs them (the hook without React). */
  async function form(server: ReturnType<typeof keyed>) {
    const session = await signedIn();
    let last: LastSubmission | undefined;
    return async (what: object) => {
      const sent = JSON.stringify(what);
      const outcome = await submitCommand({
        session,
        send: (intent) => server.send(intent, sent),
        ...repeatOf(last, sent),
        sleep: noSleep,
      });
      last = { sent, outcome };
      return outcome;
    };
  }

  it('sends the very same thing again with its key: it is carried out once', async () => {
    const server = keyed();
    const press = await form(server);
    server.loseNext();
    expect(await press({ name: 'A' })).toMatchObject({ ok: false, unclear: true });
    expect(await press({ name: 'A' })).toMatchObject({ ok: true, replayed: true });
    expect(new Set(server.keys).size).toBe(1);
  });

  it('sends anything else with a new key: another body, version or address', async () => {
    const server = keyed();
    const press = await form(server);
    server.loseNext();
    await press({ id: 1, body: { version: 4, name: 'A' } });
    server.loseNext();
    expect(await press({ id: 1, body: { version: 4, name: 'B' } })).toMatchObject({ ok: false });
    server.loseNext();
    expect(await press({ id: 1, body: { version: 5, name: 'B' } })).toMatchObject({ ok: false });
    expect(await press({ id: 2, body: { version: 5, name: 'B' } })).toMatchObject({
      ok: true,
      replayed: false,
    });
    expect(new Set(server.keys).size).toBe(4);
  });

  it('keeps no key after a success or an aborted run', () => {
    const intent = { idempotencyKey: C, correlationId: C };
    expect(
      repeatOf({ sent: 'a', outcome: { ok: true, data: 1, replayed: false, intent } }, 'a'),
    ).toEqual({});
    const aborted = {
      ok: false,
      state: 'aborted',
      failure: { kind: 'aborted', correlationId: C },
      intent,
    } as const;
    expect(repeatOf({ sent: 'a', outcome: aborted }, 'a')).toEqual({});
    expect(repeatOf(undefined, 'a')).toEqual({});
  });

  describe('a submission that adds a record (`unsettledSent`)', () => {
    async function adding(server: ReturnType<typeof keyed>, before: SentBefore = unsettledSent()) {
      const session = await signedIn();
      return async (sent: string) => {
        const outcome = await submitCommand({
          session,
          send: (intent) => server.send(intent, sent),
          ...before.repeat(sent),
          sleep: noSleep,
        });
        before.ended(sent, outcome);
        return outcome;
      };
    }

    it('one without a clear answer keeps its key after another one was sent', async () => {
      const server = keyed();
      const press = await adding(server);
      server.loseNext();
      await press('A');
      server.loseNext();
      await press('B');
      expect(await press('C')).toMatchObject({ ok: true, replayed: false });
      expect(await press('A')).toMatchObject({ ok: true, replayed: true });
      expect(await press('B')).toMatchObject({ ok: true, replayed: true });
      expect(new Set(server.keys).size).toBe(3);
    });

    it('once it was answered, the same thing again is another record', async () => {
      const server = keyed();
      const press = await adding(server);
      server.loseNext();
      await press('A');
      await press('A');
      expect(await press('A')).toMatchObject({ ok: true, replayed: false });
      expect(new Set(server.keys).size).toBe(2);
    });

    it('a form that replaces something keeps the last one only', async () => {
      const server = keyed();
      const press = await adding(server, lastSent());
      server.loseNext();
      await press('A');
      await press('B');
      expect(await press('A')).toMatchObject({ ok: true, replayed: false });
    });

    it('keeps no key of an aborted run', () => {
      const before = unsettledSent();
      before.ended('A', {
        ok: false,
        state: 'aborted',
        failure: { kind: 'aborted', correlationId: C },
        intent: { idempotencyKey: C, correlationId: C },
        unclear: true,
      });
      expect(before.repeat('A')).toEqual({});
    });
  });
});
