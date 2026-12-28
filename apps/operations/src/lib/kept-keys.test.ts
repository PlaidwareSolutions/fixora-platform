import { createApiClient } from '@fixora/api-client';
import { createDraftStore } from '@fixora/staff-shell';
import { describe, expect, it } from 'vitest';

import { openClaim } from './claims/claim-api';
import { claim, detail } from './claims/fixtures';
import { openComplaint } from './complaints/complaint-api';
import { complaint } from './complaints/fixtures';
import { openReviewCase } from './credentials/case-link';
import { placeBlock } from './credentials/credential-api';
import { openDispatchCase } from './dispatch/case-link';
import { assignTechnician, escalate, offerJob } from './dispatch/dispatch-api';
import { openIncident } from './incidents/incident-api';
import { scriptedProvider, testServices } from './test-services';

/**
 * What the screens are told when the answer of a command was lost and what it did was undone before
 * the person pressed again, against a server that keeps answers as Fixora's does: a key and a body it
 * has answered with a success are answered with that success again (`idempotency-replayed`), and
 * nothing runs. Each fault below was real: the replay said that something was placed, assigned or
 * open which was not.
 */
const ID = '55555555-5555-4555-8555-555555555555';
const A = '00000a01-0000-4000-8000-000000000000';
const B = '00000a02-0000-4000-8000-000000000000';

interface Answer {
  readonly status: number;
  readonly body: unknown;
}
const ok = (data: unknown, status = 201): Answer => ({
  status,
  body: { data, meta: { request_id: ID, correlation_id: ID } },
});
const no = (code: string, details: Record<string, unknown> = {}): Answer => ({
  status: 409,
  body: { error: { code, message: 'SERVER PROSE', retryable: false, details } },
});

/** `run` is the command, called only for a key the server has not answered; `read` answers a GET. */
async function replaying(run: () => Answer, read: () => Answer = () => no('NOT_READ')) {
  const parts = testServices(scriptedProvider());
  await parts.session.restore();
  const kept = new Map<string, Answer>();
  /** `lost`: the command runs and its answer is lost, and so is every try after it. `once`: only its own. */
  const net: { mode: 'up' | 'lost' | 'once'; after?: () => void } = { mode: 'up' };
  const keys: string[] = [];
  let down = false;
  const respond = (answer: Answer, headers: Record<string, string> = {}): Response =>
    new Response(JSON.stringify(answer.body), {
      status: answer.status,
      headers: { 'content-type': 'application/json', ...headers },
    });
  const api = createApiClient({
    baseUrl: 'https://api.example.test',
    client: { app: 'operations-web', version: 't', buildId: 't' },
    credential: () => 'credential.for.test',
    fetch: (_url, init) => {
      if ((init?.method ?? 'GET') === 'GET') return Promise.resolve(respond(read()));
      if (down) return Promise.reject(new TypeError('network'));
      const headers = init?.headers as Record<string, string>;
      const key = headers['idempotency-key'] ?? '';
      keys.push(key);
      const earlier = kept.get(key);
      if (earlier !== undefined) {
        return Promise.resolve(respond(earlier, { 'idempotency-replayed': 'true' }));
      }
      const answer = run();
      if (answer.status < 300) kept.set(key, answer);
      if (net.mode === 'up') return Promise.resolve(respond(answer));
      if (net.mode === 'lost') down = true;
      net.mode = 'up';
      net.after?.();
      return Promise.reject(new TypeError('network'));
    },
  });
  return {
    deps: {
      api,
      session: parts.session,
      drafts: createDraftStore(() => 1),
      sleep: () => Promise.resolve(),
    },
    keys,
    net,
    up: () => {
      down = false;
    },
  };
}

/** A command that the server refuses while what it made is in force. */
function oneInForce(refusal: () => Answer, made: (id: string) => unknown, status = 201) {
  const state: { active: string | undefined; made: number } = { active: undefined, made: 0 };
  return {
    state,
    run: (): Answer => {
      if (state.active !== undefined) return refusal();
      state.made += 1;
      state.active = state.made === 1 ? A : B;
      return ok(made(state.active), status);
    },
  };
}

const block = (id: string) => ({ eligibility_block_id: id, status: 'ACTIVE' });
const assigned = (id: string) => ({ assignment: { id }, request: { id: A, state: 'ASSIGNED' } });
const offered = (id: string) => ({
  routed_to: 'OFFERING',
  reason: null,
  admitted: 0,
  offer: { id },
});

type Deps = Awaited<ReturnType<typeof replaying>>['deps'];
const REPEATABLE = [
  {
    name: 'a staff block',
    send: (deps: Deps) => placeBlock(deps, 's', 'technician', A, 'reason'),
    refusal: () => no('ELIGIBILITY_BLOCK_ALREADY_ACTIVE'),
    made: block,
    status: 201,
    says: 'block_already_active',
    settled: true,
  },
  {
    name: 'an assignment',
    send: (deps: Deps) => assignTechnician(deps, 's', A, B),
    refusal: () => no('FULFILLMENT_INVALID_STATE_TRANSITION'),
    made: assigned,
    status: 200,
    says: 'state_changed',
    settled: false,
  },
] as const;

describe.each(REPEATABLE)(
  '$name whose answer was lost',
  ({ send, refusal, made, status, says, settled }) => {
    it('undone since: the next press does it again and is answered for what it did itself', async () => {
      const server = oneInForce(refusal, made, status);
      const { deps, net, up, keys } = await replaying(server.run);
      net.mode = 'lost';
      expect((await send(deps)).ok).toBe(false);
      up();
      server.state.active = undefined;
      expect(await send(deps)).toEqual({ ok: true, data: made(B), replayed: false });
      expect(server.state.active).toBe(B);
      expect(new Set(keys).size).toBe(2);
    });

    it('still in force: the next press changes nothing, and the server says why', async () => {
      const server = oneInForce(refusal, made, status);
      const { deps, net, up } = await replaying(server.run);
      net.mode = 'lost';
      await send(deps);
      up();
      const again = await send(deps);
      expect(again.ok ? 'ok' : again.refusal).toMatchObject({ id: says, effect: 'refetch' });
      // a block that is active already answers what became of the first try; a moved state does not
      expect(again.ok ? 'ok' : again.refusal.earlierUnknown).toBe(settled ? undefined : true);
      expect(server.state.made).toBe(1);
    });

    it('undone while the same press tries again: it is never sent under another key, and says that it is a replay', async () => {
      const server = oneInForce(refusal, made, status);
      const { deps, net, keys } = await replaying(server.run);
      net.mode = 'once';
      net.after = () => {
        server.state.active = undefined;
      };
      expect(await send(deps)).toEqual({ ok: true, data: made(A), replayed: true });
      expect(new Set(keys).size).toBe(1);
      expect(server.state).toEqual({ active: undefined, made: 1 });
    });

    it('answered before, then asked for a fresh sign-in: the next press has a key of its own', async () => {
      const server = oneInForce(refusal, made, status);
      let signedIn = true;
      const { deps, net, keys } = await replaying(() =>
        signedIn
          ? server.run()
          : {
              status: 401,
              body: {
                error: {
                  code: 'AUTH_RECENT_SIGN_IN_REQUIRED',
                  message: '',
                  retryable: false,
                  details: {},
                },
              },
            },
      );
      signedIn = false;
      await send(deps);
      await send(deps);
      // nothing was lost, so the retry after the sign-in is the same request (D-10)
      expect(new Set(keys).size).toBe(1);
      signedIn = true;
      net.mode = 'up';
      expect(await send(deps)).toEqual({ ok: true, data: made(A), replayed: false });
    });
  },
);

type Tried = Promise<{ ok: boolean; refusal?: { earlierUnknown?: unknown } }>;
it.each<[string, (d: Deps) => Tried, (d: Deps) => Tried, (d: Deps) => Tried]>([
  [
    'a staff block',
    (d) => placeBlock(d, 's', 'technician', A, 'r'),
    (d) => placeBlock(d, 's', 'technician', A, 'reworded'),
    (d) => placeBlock(d, 's', 'technician', B, 'r'),
  ],
  [
    'an escalation',
    (d) => escalate(d, 's', A, 'FIXTURE'),
    (d) => escalate(d, 's', A, 'REWORDED'),
    (d) => assignTechnician(d, 's', A, B),
  ],
  [
    'an assignment',
    (d) => assignTechnician(d, 's', A, A),
    (d) => assignTechnician(d, 's', A, A),
    (d) => assignTechnician(d, 's', A, B),
  ],
])(
  '%s: the hint of an unclear try stays when the reason is reworded, and is never about another',
  async (_name, first, reworded, other) => {
    let refused = false;
    const { deps, net, up } = await replaying(() => (refused ? no('ANY') : ok({})));
    net.mode = 'lost';
    await first(deps);
    up();
    refused = true;
    expect((await reworded(deps)).refusal?.earlierUnknown).toBe(true);
    expect((await other(deps)).refusal?.earlierUnknown).toBeUndefined();
    expect((await first(deps)).refusal?.earlierUnknown).toBe(true);
  },
);

/**
 * As the server runs it: while an offer is live a second one is refused, with or without a matching
 * policy; without a live offer and without a policy the request goes to a person.
 */
describe('an offer whose answer was lost', () => {
  function matching() {
    const state = { policy: true, manual: false, live: undefined as string | undefined, made: 0 };
    return {
      state,
      run: (): Answer => {
        if (state.manual) return no('FULFILLMENT_PRECONDITION_NOT_MET');
        if (state.live !== undefined) return no('FULFILLMENT_OPEN_OFFER_EXISTS');
        if (!state.policy) {
          state.manual = true;
          return ok(
            { routed_to: 'MANUAL_DISPATCH', reason: 'NO_ACTIVE_POLICY', admitted: 0, offer: null },
            200,
          );
        }
        state.made += 1;
        state.live = state.made === 1 ? A : B;
        return ok(offered(state.live), 200);
      },
    };
  }

  it('no policy meanwhile: the next press is the same request, and it is told as carried out before', async () => {
    const server = matching();
    const { deps, net, up, keys } = await replaying(server.run);
    net.mode = 'lost';
    expect((await offerJob(deps, 's', A)).ok).toBe(false);
    up();
    server.state.policy = false;
    expect(await offerJob(deps, 's', A)).toEqual({ ok: true, data: offered(A), replayed: true });
    expect(server.state).toMatchObject({ live: A, manual: false, made: 1 });
    expect(new Set(keys).size).toBe(1);
    // it was answered, so only a press after it is a new request, refused while the offer is live
    expect(await offerJob(deps, 's', A)).toMatchObject({
      ok: false,
      refusal: { id: 'open_offer' },
    });
    expect(new Set(keys).size).toBe(2);
  });

  it('declined meanwhile: the next press is told as carried out before, and the one after it offers again', async () => {
    const server = matching();
    const { deps, net, up } = await replaying(server.run);
    net.mode = 'lost';
    await offerJob(deps, 's', A);
    up();
    server.state.live = undefined;
    expect(await offerJob(deps, 's', A)).toMatchObject({ ok: true, replayed: true });
    expect(server.state.made).toBe(1);
    expect(await offerJob(deps, 's', A)).toEqual({ ok: true, data: offered(B), replayed: false });
  });
});

describe.each([
  { name: 'the credential case', send: (deps: Deps) => openReviewCase(deps, 's', 'TECHNICIAN', A) },
  { name: 'the dispatch case', send: (deps: Deps) => openDispatchCase(deps, 's', A) },
])('$name whose answer was lost', ({ send }) => {
  const server = () =>
    oneInForce(
      () => no('OPERATIONS_CASE_DUPLICATE', { case_id: A }),
      (id) => ({ case: { id } }),
    );

  it('closed since: the next press opens a case and links it, never the closed one', async () => {
    const cases = server();
    const { deps, net, up } = await replaying(cases.run);
    net.mode = 'lost';
    await send(deps);
    up();
    cases.state.active = undefined;
    expect(await send(deps)).toEqual({
      ok: true,
      data: { how: 'opened', caseId: B },
      replayed: false,
    });
  });

  it('still open: the next press links it and opens none', async () => {
    const cases = server();
    const { deps, net, up } = await replaying(cases.run);
    net.mode = 'lost';
    await send(deps);
    up();
    expect(await send(deps)).toMatchObject({ ok: true, data: { how: 'existing', caseId: A } });
    expect(cases.state.made).toBe(1);
  });

  it('refused for another reason: the earlier try is named, and not that the page is read', async () => {
    let allowed = true;
    const cases = server();
    const { deps, net, up } = await replaying(() =>
      allowed ? cases.run() : no('OPERATIONS_CASE_SUBJECT_UNKNOWN'),
    );
    net.mode = 'lost';
    await send(deps);
    up();
    allowed = false;
    const refused = await send(deps);
    expect(refused.ok ? 'ok' : refused.refusal.earlierUnknown).toBe('case');
    allowed = true;
    // the case it names settles the outcome
    expect(await send(deps)).toMatchObject({ ok: true, data: { how: 'existing', caseId: A } });
    allowed = false;
    const later = await send(deps);
    expect(later.ok ? 'ok' : later.refusal.earlierUnknown).toBeUndefined();
  });

  it('answered by a replay in the same press: the link says so', async () => {
    const cases = server();
    const { deps, net } = await replaying(cases.run);
    net.mode = 'once';
    expect(await send(deps)).toMatchObject({ ok: true, data: { how: 'earlier', caseId: A } });
  });
});

describe('a record the server would open twice', () => {
  const claims = async (status: 'OPEN' | 'CLOSED', readable = true) => {
    let opened = 0;
    const server = await replaying(
      () => {
        opened += 1;
        return ok(claim({ claim_id: opened === 1 ? A : B }));
      },
      () => (readable ? ok(detail({ claim_id: A, status }), 200) : no('CLAIM_NOT_FOUND')),
    );
    return { ...server, opened: () => opened };
  };

  it('a claim opened by this press is new, and nothing is read for it', async () => {
    const { deps } = await claims('CLOSED');
    const answer = await openClaim(deps, A, '');
    expect(answer.ok && answer.data.now).toBe('new');
  });

  it.each(['OPEN', 'CLOSED'] as const)(
    'a claim whose answer was lost: a second is not opened, and it is %s as it is read now',
    async (status) => {
      const { deps, net, up, opened } = await claims(status);
      net.mode = 'lost';
      await openClaim(deps, A, '');
      up();
      const again = await openClaim(deps, A, '');
      expect(again.ok && [again.data.record.claim_id, again.data.now]).toEqual([A, status]);
      expect(opened()).toBe(1);
      // it was answered, so a further press is a new request and opens one
      const further = await openClaim(deps, A, '');
      expect(further.ok && [further.data.record.claim_id, further.data.now]).toEqual([B, 'new']);
      expect(opened()).toBe(2);
    },
  );

  it('a claim whose state cannot be read is not said to be open', async () => {
    const { deps, net, up } = await claims('OPEN', false);
    net.mode = 'lost';
    await openClaim(deps, A, '');
    up();
    const again = await openClaim(deps, A, '');
    expect(again.ok && again.data.now).toBe('unread');
  });

  it('a complaint closed since is read as closed, and a second is not opened', async () => {
    let opened = 0;
    const { deps, net, up } = await replaying(
      () => {
        opened += 1;
        return ok(complaint({ complaint_id: A }));
      },
      () => ok(complaint({ complaint_id: A, status: 'CLOSED' }), 200),
    );
    net.mode = 'lost';
    await openComplaint(deps, A, 'WORK_ORDER', 'FIXTURE');
    up();
    const again = await openComplaint(deps, A, 'WORK_ORDER', 'FIXTURE');
    expect(again.ok && again.data.now).toBe('CLOSED');
    expect(opened).toBe(1);
  });

  it('an incident has one state, so its replay is true and it is not opened twice', async () => {
    let opened = 0;
    const { deps, net, up } = await replaying(() => {
      opened += 1;
      return ok({ incident_id: A, status: 'OPEN' });
    });
    net.mode = 'lost';
    await openIncident(deps, A, 'FIXTURE', '2026-12-01T09:00:00.000Z');
    up();
    const again = await openIncident(deps, A, 'FIXTURE', '2026-12-01T09:00:00.000Z');
    expect(again).toMatchObject({ ok: true, replayed: true, data: { incident_id: A } });
    expect(opened).toBe(1);
  });
});
