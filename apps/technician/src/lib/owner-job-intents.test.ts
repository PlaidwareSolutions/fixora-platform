import { type ApiResult, classifyFailure } from '@fixora/api-client';
import { type SignInProvider, createSessionController } from '@fixora/auth-client';
import { describe, expect, it } from 'vitest';

import type { FindingIntent } from './finding-intents';
import { sendAccept, sendFinding } from './findings';
import { type JobSendScreen, jobSendRefusal, ownerAllows } from './owner';
import type { PartIntent } from './part-intents';
import { sendPart } from './parts';
import { sendScopeIntent } from './scope';
import { sendScopeChangeIntent } from './scope-change';
import type { ScopeChangeIntent } from './scope-change-intents';
import type { ScopeIntent } from './scope-intents';

/** The device keeps the send throughout. */
const kept = {
  still: () => true,
  gone: () => {
    throw new Error('the send is still kept');
  },
};

/**
 * G-OWNER-BIND-2: the four job-intent screens (findings, scope, scope change, parts) send a stored
 * key only through the owner gate. Driven here with each screen's REAL send helper on the REAL
 * session controller, through `ownerAllows` and the shared `jobSendRefusal` the screens build.
 */
const A = '44444444-4444-4444-8444-444444444444';
const B = '45555555-4444-4444-8444-444444444444';
const REQUEST = '99999999-9999-4999-8999-999999999999';
const WORK_ORDER = '66666666-6666-4666-8666-666666666666';
const KEY = '7b7b7b7b-2222-4222-8222-222222222222';

const base = {
  subjectId: REQUEST,
  ownerId: A,
  workOrderId: WORK_ORDER,
  idempotencyKey: KEY,
  correlationId: 'corr-stored',
  createdAt: 0,
};
const finding: FindingIntent = {
  ...base,
  action: 'record',
  body: {
    expected_version: 3,
    description: 'Corroded valve',
    observed_at: '2030-01-05T15:00:00.000Z',
    supersedes_finding_id: null,
  },
};
const accept: FindingIntent = { ...base, action: 'accept', body: { expected_version: 3 } };
const confirm: ScopeIntent = {
  ...base,
  action: 'confirm',
  body: { expected_version: 3, work_description: 'Replace the valve', price: null },
} as unknown as ScopeIntent;
const start: ScopeIntent = { ...base, action: 'start', body: { expected_version: 4 } };
const change: ScopeChangeIntent = {
  ...base,
  action: 'request',
  body: { expected_version: 3, work_description: 'Also the trap', price: null },
} as unknown as ScopeChangeIntent;
const path: ScopeChangeIntent = {
  ...base,
  action: 'path',
  body: { expected_version: 4, choice: 'RESUME' },
};
const part: PartIntent = {
  ...base,
  action: 'record',
  body: {
    expected_version: 5,
    description: 'Inducer motor',
    quantity: 1,
    installed_at: '2030-01-05T15:00:00.000Z',
    manufacturer: null,
    model_number: null,
    serial_number: null,
    supersedes_installed_part_id: null,
    equipment_id: null,
  },
};

type Send = (
  api: never,
  session: Parameters<typeof sendFinding>[1],
) => Promise<{ readonly ok: boolean }>;
const SENDS: readonly (readonly [string, string, Send])[] = [
  ['findings: record', 'recordTechnicianFinding', (api, s) => sendFinding(api, s, finding)],
  ['findings: accept', 'acceptWorkOrder', (api, s) => sendAccept(api, s, accept)],
  ['scope: confirm', 'confirmScopeV2', (api, s) => sendScopeIntent(api, s, confirm)],
  ['scope: start', 'startWork', (api, s) => sendScopeIntent(api, s, start)],
  [
    'scope change: request',
    'requestScopeChangeV2',
    (api, s) => sendScopeChangeIntent(api, s, change),
  ],
  [
    'scope change: path',
    'recordRejectionPathChoice',
    (api, s) => sendScopeChangeIntent(api, s, path),
  ],
  ['parts: record', 'recordInstalledPart', (api, s) => sendPart(api, s, part)],
];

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
const OUTAGE = {
  kind: 'api',
  status: 500,
  code: 'INTERNAL_UNEXPECTED',
  message: 'x',
  retryable: true,
  details: {},
  correlationId: 'ref-500',
} as const;

interface Sent {
  readonly operation: string;
  readonly key: unknown;
}

/**
 * A device signed in as A. `after` is who the server names once the session is renewed (null: an
 * outage). `expireFirst`: the first command answers "session expired", so the controller renews.
 */
function world(after: string | null, expireFirst: boolean) {
  let current: string | null = A;
  let restores = 0;
  const provider = {
    name: 'test',
    methods: ['email_code'],
    oauthProviders: [],
    contentSecurityOrigins: { connect: [], script: [], frame: [] },
    restore: () => {
      // the first restore is the page load (A); the next is the renewal inside withRenewal
      restores += 1;
      if (restores > 1) current = after;
      return Promise.resolve('signed_in');
    },
    signIn: () => Promise.resolve({ kind: 'signed_in' }),
    signOut: () => Promise.resolve(),
    credential: () => Promise.resolve('token'),
    // the provider names the same person throughout (as the deployed adapters do); only the
    // server's answer changes, which is the case the owner gate exists for
    subject: () => 'provider-subject',
  } as unknown as SignInProvider;
  const session = createSessionController({ provider });
  const sent: Sent[] = [];
  const reads: (string | null)[] = [];
  const api = {
    call: (operation: string, args: { idempotencyKey?: unknown }) => {
      if (operation === 'getOrganizationMemberships') {
        reads.push(current);
        return Promise.resolve(
          current === null
            ? { ok: false, failure: OUTAGE }
            : {
                ok: true,
                status: 200,
                replayed: false,
                correlationId: 'c',
                data: { user_id: current, memberships: [] },
              },
        );
      }
      sent.push({ operation, key: args.idempotencyKey });
      return Promise.resolve(
        expireFirst && sent.length === 1
          ? expired
          : { ok: true, status: 200, replayed: false, correlationId: 'c', data: {} },
      );
    },
  } as never;
  const shown: unknown[] = [];
  const log: string[] = [];
  const screen: JobSendScreen = {
    clearOutcome: () => log.push('clear'),
    forget: () => log.push('forget'),
    show: (next) => {
      log.push(`show:${next.phase}`);
      shown.push(next);
    },
    reload: () => log.push('reload'),
  };
  return { session, api, sent, reads, shown, log, refusal: jobSendRefusal(screen) };
}

const naming = (userId: string | null) => ({
  call: () =>
    Promise.resolve(
      userId === null
        ? { ok: false, failure: OUTAGE }
        : {
            ok: true,
            status: 200,
            replayed: false,
            correlationId: 'c',
            data: { user_id: userId, memberships: [] },
          },
    ),
});
const plain = {
  withRenewal: <T>(call: () => Promise<T>) => call(),
  // a binding that never goes stale (G-CMD-RETRY-PERSON-1: the gate takes a bound session)
  current: () => true,
};

describe('G-OWNER-BIND-2: the job-intent refusal at the gate (before any send)', () => {
  it('another person: nothing allowed; the outcome is dropped, the screen loads and reads again', async () => {
    const w = world(A, false);
    const gate = await ownerAllows(naming(B) as never, plain, A, 'c', w.refusal, kept);
    expect(gate).toBeUndefined();
    expect(w.log).toEqual(['forget', 'show:loading', 'reload']);
  });

  it('no answer before the send: nothing allowed; the outcome is dropped, the words kept, the ordinary error with its reference, no re-read', async () => {
    const w = world(A, false);
    const gate = await ownerAllows(naming(null) as never, plain, A, 'c', w.refusal, kept);
    expect(gate).toBeUndefined();
    expect(w.log).toEqual(['clear', 'show:error']);
    expect(w.shown).toEqual([
      { phase: 'error', state: classifyFailure(OUTAGE), reference: 'ref-500' },
    ]);
  });

  it('the same person: a gate, nothing shown, nothing re-read', async () => {
    const w = world(A, false);
    const gate = await ownerAllows(naming(A) as never, plain, A, 'c', w.refusal, kept);
    expect(gate).toBeDefined();
    expect(w.log).toEqual([]);
  });
});

describe('G-OWNER-BIND-2 second review MAJ-1: a renewal inside the owner read before the send', () => {
  /** A device signed in as A whose owner read answers "expired", is renewed, then `again`. */
  function expiring(again: ApiResult<unknown>) {
    let restores = 0;
    const provider = {
      name: 'test',
      methods: ['email_code'],
      oauthProviders: [],
      contentSecurityOrigins: { connect: [], script: [], frame: [] },
      restore: () => {
        restores += 1;
        return Promise.resolve('signed_in');
      },
      signIn: () => Promise.resolve({ kind: 'signed_in' }),
      signOut: () => Promise.resolve(),
      credential: () => Promise.resolve('token'),
      // the provider names the same person throughout (as the deployed adapters do); only the
      // server's answer changes, which is the case the owner gate exists for
      subject: () => 'provider-subject',
    } as unknown as SignInProvider;
    const session = createSessionController({ provider });
    let reads = 0;
    const commands: string[] = [];
    const api = {
      call: (operation: string) => {
        if (operation !== 'getOrganizationMemberships') {
          commands.push(operation);
          return Promise.resolve({
            ok: true,
            status: 200,
            replayed: false,
            correlationId: 'c',
            data: {},
          });
        }
        reads += 1;
        return Promise.resolve(reads === 1 ? expired : again);
      },
    } as never;
    const log: string[] = [];
    const refusal = jobSendRefusal({
      clearOutcome: () => log.push('clear'),
      forget: () => log.push('forget'),
      show: (next) => log.push(`show:${next.phase}`),
      reload: () => log.push('reload'),
    });
    return { session, api, log, refusal, commands, reads: () => reads, restores: () => restores };
  }

  it('expired, renewed, then the re-read fails: nothing allowed, the earlier words dropped, the ordinary error', async () => {
    const w = expiring({ ok: false, failure: OUTAGE });
    await w.session.restore();
    const gate = await ownerAllows(w.api, w.session, A, 'c', w.refusal, kept);
    expect(gate).toBeUndefined();
    expect(w.reads()).toBe(2);
    expect(w.restores()).toBe(2); // the page load, then the renewal
    expect(w.log).toEqual(['forget', 'show:error']);
    expect(w.commands).toEqual([]);
  });

  it('expired, renewed, then the re-read names the same person: allowed, nothing dropped', async () => {
    const w = expiring({
      ok: true,
      status: 200,
      replayed: false,
      correlationId: 'c',
      data: { user_id: A, memberships: [] },
    });
    await w.session.restore();
    const gate = await ownerAllows(w.api, w.session, A, 'c', w.refusal, kept);
    expect(gate).toBeDefined();
    expect(w.log).toEqual([]);
  });

  it('a refusal without failedAfterRenewal (the five earlier screens) still gets failed', async () => {
    const w = expiring({ ok: false, failure: OUTAGE });
    await w.session.restore();
    const seen: string[] = [];
    const gate = await ownerAllows(
      w.api,
      w.session,
      A,
      'c',
      {
        other: () => seen.push('other'),
        failed: (f) => seen.push(`failed:${f.correlationId}`),
      },
      kept,
    );
    expect(gate).toBeUndefined();
    expect(seen).toEqual(['failed:ref-500']);
  });
});

describe.each(SENDS)('G-OWNER-BIND-2 on the real session controller: %s', (_, operation, send) => {
  async function gated(w: ReturnType<typeof world>) {
    await w.session.restore(); // signed in as A
    const gate = await ownerAllows(w.api, w.session, A, 'c', w.refusal, kept);
    if (gate === undefined) throw new Error('the gate refused the owner');
    return gate;
  }

  it('no renewal: one send, the owner is not read again', async () => {
    const w = world(B, false);
    const gate = await gated(w);
    await send(w.api, gate.session);
    expect(w.sent).toEqual([{ operation, key: KEY }]);
    expect(w.reads).toEqual([A]);
    expect(gate.stopped()).toBe(false);
    expect(w.log).toEqual([]);
  });

  it('the renewal is the same person: the retry goes out once, with the same key', async () => {
    const w = world(A, true);
    const gate = await gated(w);
    const answer = await send(w.api, gate.session);
    expect(answer.ok).toBe(true);
    expect(w.sent).toEqual([
      { operation, key: KEY },
      { operation, key: KEY },
    ]);
    expect(gate.stopped()).toBe(false);
    expect(w.log).toEqual([]);
  });

  it('the renewal signs in another person: ONE send, the retry dropped, the session left signed in, the other refusal', async () => {
    const w = world(B, true);
    const gate = await gated(w);
    const answer = await send(w.api, gate.session);
    expect(answer.ok).toBe(false);
    expect(w.sent).toEqual([{ operation, key: KEY }]);
    expect(w.session.getState().status).toBe('signed_in');
    expect(gate.stopped()).toBe(true);
    expect(w.log).toEqual(['forget', 'show:loading', 'reload']);
    // a later attempt of the same send is dropped too, without a request
    await send(w.api, gate.session);
    expect(w.sent).toHaveLength(1);
  });

  it('the owner read fails after the renewal: ONE send, the words dropped (review M-1), the ordinary error, no re-read', async () => {
    const w = world(null, true);
    const gate = await gated(w);
    await send(w.api, gate.session);
    expect(w.sent).toEqual([{ operation, key: KEY }]);
    expect(gate.stopped()).toBe(true);
    expect(w.log).toEqual(['forget', 'show:error']);
  });
});
