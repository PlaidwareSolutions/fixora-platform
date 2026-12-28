import type { ApiResult } from '@fixora/api-client';
import { type SignInProvider, createSessionController } from '@fixora/auth-client';
import { describe, expect, it } from 'vitest';

import { ownerAllows } from './owner';
import { isExpiredAnswer } from './use-load';

/**
 * G-OWNER-BIND-1 on the REAL session controller: a send whose first attempt answers "session
 * expired" is renewed by `withRenewal`; the gate's session reads the owner again after that renewal
 * and lets the retry go out only when the server still names the stored entry's owner.
 */
const A = '44444444-4444-4444-8444-444444444444';
const B = '45555555-4444-4444-8444-444444444444';

const expired: ApiResult<never> = {
  ok: false,
  failure: {
    kind: 'api',
    status: 401,
    code: 'AUTH_SESSION_EXPIRED',
    message: 'x',
    retryable: false,
    details: {},
    correlationId: 'exp',
  },
};

function world(after: string | null, providerAfter?: string) {
  /** Who the server names: A until the renewal, then `after` ('' = no person, null = an outage). */
  let current: string | null = A;
  let restores = 0;
  /**
   * Who the provider names: the same person throughout (as the deployed adapters do), unless
   * `providerAfter` says the renewal signed in someone the provider names differently.
   */
  let subject = 'provider-subject';
  const provider = {
    name: 'test',
    methods: ['email_code'],
    oauthProviders: [],
    contentSecurityOrigins: { connect: [], script: [], frame: [] },
    restore: () => {
      // the first restore is the page load (A); the next is the renewal inside withRenewal
      restores += 1;
      if (restores > 1) {
        current = after;
        if (providerAfter !== undefined) subject = providerAfter;
      }
      return Promise.resolve('signed_in');
    },
    signIn: () => Promise.resolve({ kind: 'signed_in' }),
    signOut: () => Promise.resolve(),
    credential: () => Promise.resolve('token'),
    subject: () => subject,
  } as unknown as SignInProvider;
  const session = createSessionController({ provider });
  const sends: number[] = [];
  const reads: (string | null)[] = [];
  const api = {
    call: (operation: string) => {
      if (operation !== 'getOrganizationMemberships') throw new Error(operation);
      reads.push(current);
      return Promise.resolve(
        current === null
          ? {
              ok: false,
              failure: {
                kind: 'api',
                status: 500,
                code: 'INTERNAL_UNEXPECTED',
                message: 'x',
                retryable: true,
                details: {},
                correlationId: 'ref-500',
              },
            }
          : {
              ok: true,
              status: 200,
              replayed: false,
              correlationId: 'c',
              data: { user_id: current, memberships: [] },
            },
      );
    },
  } as never;
  /** The send helper's shape: one command call through `withRenewal`, expired on its first attempt. */
  const send = (gateSession: { withRenewal: typeof session.withRenewal }) =>
    gateSession.withRenewal((): Promise<ApiResult<unknown>> => {
      sends.push(sends.length + 1);
      return Promise.resolve(
        sends.length === 1
          ? expired
          : { ok: true, status: 200, replayed: false, correlationId: 'c', data: {} },
      );
    }, isExpiredAnswer);
  const refused: string[] = [];
  const refuse = {
    other: (id: string) => refused.push(`other:${id}`),
    failed: (f: { correlationId: string }) => refused.push(`failed:${f.correlationId}`),
  };
  return { session, api, send, sends, reads, refused, refuse };
}

async function gateOf(w: ReturnType<typeof world>) {
  await w.session.restore(); // signed in as A (the restore before the renewal names A)
  const gate = await ownerAllows(w.api, w.session, A, 'c', w.refuse);
  if (gate === undefined) throw new Error('the gate refused the owner');
  return gate;
}

describe('G-OWNER-BIND-1: no retry under another person after a renewal', () => {
  it('the PROVIDER names another person after the renewal (FIX-AUTH-CLIENT-RENEWAL-SUBJECT): the session controller drops the retry itself, the screens start afresh, the gate is not reached', async () => {
    const w = world(B, 'provider-subject-b');
    const gate = await gateOf(w);
    const readsBefore = w.reads.length;
    const answer = await w.send(gate.session);
    expect(answer.ok).toBe(false);
    expect(w.sends).toEqual([1]);
    expect(w.session.getState()).toEqual({ status: 'signed_in', epoch: 1 });
    expect(w.reads.length).toBe(readsBefore); // no owner re-read: nothing was about to be resent
    // G-CMD-RETRY-PERSON-1 (plan D-10): the binding is stale, so the screen uses nothing of the
    // answer; no refusal runs (the epoch has moved: the screen is being remounted)
    expect(gate.current()).toBe(false);
    expect(gate.stopped()).toBe(true);
    expect(w.refused).toEqual([]);
  });

  it('the send ended on another page: the retry is not sent, neither after a renewal nor as a next try', async () => {
    const w = world(A);
    await w.session.restore();
    const gate = await ownerAllows(w.api, w.session, A, 'c', w.refuse, () => w.sends.length > 0);
    if (gate === undefined) throw new Error('the gate refused the owner');
    expect(gate.session.current()).toBe(true);
    const answer = await w.send(gate.session);
    expect(answer.ok).toBe(false);
    expect(w.sends).toEqual([1]);
    expect(gate.session.current()).toBe(false);
    // the person is still the same: no refusal runs, and the page reads its state again
    expect(gate.current()).toBe(true);
    expect(gate.stopped()).toBe(false);
    expect(w.refused).toEqual([]);
  });

  it('the same person after the renewal: the retry goes out once', async () => {
    const w = world(A);
    const gate = await gateOf(w);
    const answer = await w.send(gate.session);
    expect(answer.ok).toBe(true);
    expect(w.sends).toEqual([1, 2]);
    expect(gate.stopped()).toBe(false);
    expect(w.refused).toEqual([]);
  });

  it('another person after the renewal: the retry is dropped (one send), the other refusal runs', async () => {
    const w = world(B);
    const gate = await gateOf(w);
    const answer = await w.send(gate.session);
    expect(answer.ok).toBe(false);
    expect(w.sends).toEqual([1]);
    expect(w.session.getState().status).toBe('signed_in'); // the dropped retry is not an expiry
    expect(gate.stopped()).toBe(true);
    expect(w.refused).toEqual([`other:${B}`]);
    // every later attempt of this send is dropped too, without a request
    await w.send(gate.session);
    expect(w.sends).toEqual([1]);
  });

  it('the owner read fails after the renewal: dropped, the failed refusal runs', async () => {
    const w = world(null);
    const gate = await gateOf(w);
    await w.send(gate.session);
    expect(w.sends).toEqual([1]);
    expect(gate.stopped()).toBe(true);
    expect(w.refused).toEqual(['failed:ref-500']);
  });

  it('the server names nobody after the renewal: dropped, the failed refusal runs', async () => {
    const w = world('');
    const gate = await gateOf(w);
    await w.send(gate.session);
    expect(w.sends).toEqual([1]);
    expect(gate.stopped()).toBe(true);
    // the re-check carries its own correlation id, not the gate's
    expect(w.refused).toHaveLength(1);
    expect(w.refused[0]).toMatch(/^failed:[0-9a-f-]{36}$/);
  });

  it('no renewal: the owner is not read again and nothing is dropped', async () => {
    const w = world(B);
    const gate = await gateOf(w);
    const answer = await gate.session.withRenewal(
      (): Promise<ApiResult<unknown>> =>
        Promise.resolve({ ok: true, status: 200, replayed: false, correlationId: 'c', data: {} }),
      isExpiredAnswer,
    );
    expect(answer.ok).toBe(true);
    expect(w.reads).toEqual([A]);
    expect(gate.stopped()).toBe(false);
  });
});
