import type {
  AcceptJobOfferResponse,
  ApiFailure,
  ApiResult,
  TechnicianAssignmentResponse,
  TechnicianOfferResponse,
} from '@fixora/api-client';
import { describe, expect, it } from 'vitest';

import {
  OFFER_ACTION_OPERATIONS,
  commandBody,
  loadAssignment,
  loadOffer,
  onCheckStep,
  onLoadStep,
  resolvesIntent,
  sendAccept,
  sendDecline,
  settleAccept,
  settleAcceptedRead,
  settleDecline,
  settleState,
  toAssignmentView,
  toDetail,
} from './offer-actions';

const offer = (over: Partial<TechnicianOfferResponse> = {}): TechnicianOfferResponse => ({
  id: 'o1',
  service_request_id: 'r1',
  state: 'OFFERED',
  offered_at: '2026-11-20T11:00:00Z',
  expires_at: '2026-11-20T13:52:00Z',
  trade_code: 'PLUMBING',
  postal_code: '77406',
  service_region_id: 'g1',
  availability_windows: [{ starts_at: '2026-11-22T15:00:00Z', ends_at: '2026-11-22T19:00:00Z' }],
  version: 2,
  ...over,
});
const assignment = (
  over: Partial<TechnicianAssignmentResponse> = {},
): TechnicianAssignmentResponse => ({
  id: 'a1',
  service_request_id: 'r1',
  assigned_at: '2026-11-20T11:30:00Z',
  ended_at: null,
  trade_code: 'PLUMBING',
  postal_code: '77406',
  service_region_id: 'g1',
  availability_windows: [{ starts_at: '2026-11-22T15:00:00Z', ends_at: '2026-11-22T19:00:00Z' }],
  version: 1,
  ...over,
});
const failure = (status: number, code: string): ApiResult<never> => ({
  ok: false,
  failure: {
    kind: 'api',
    status,
    code,
    message: 'x',
    retryable: false,
    details: {},
    correlationId: 'ref-1',
  } satisfies ApiFailure,
});
const down = (kind: 'network' | 'timeout'): ApiResult<never> => ({
  ok: false,
  failure: { kind, correlationId: 'ref-1' },
});

/** One scripted API: answers per call in order; records the inputs it saw. */
function scripted(...answers: ApiResult<unknown>[]) {
  const seen: { operation: string; input: Record<string, unknown> }[] = [];
  const queue = [...answers];
  return {
    seen,
    api: {
      call: (operation: string, input: Record<string, unknown>) => {
        seen.push({ operation, input });
        const next = queue.shift();
        return Promise.resolve(next ?? down('network'));
      },
    } as never,
  };
}
const session = {
  withRenewal: <T>(call: () => Promise<T>) => call(),
  // G-CMD-RETRY-PERSON-1: a binding that never goes stale (the helpers take a bound session)
  current: () => true,
} as never;
const intent = {
  idempotencyKey: '11111111-1111-4111-8111-111111111111',
  correlationId: '22222222-2222-4222-8222-222222222222',
};
const instant = { sleep: () => Promise.resolve(), backoffMs: 0 };
const ok = <T>(data: T, replayed = false): ApiResult<T> => ({
  ok: true,
  status: 200,
  data,
  replayed,
  correlationId: 'c',
});

describe('detail view model (FIX-TECH-003 D3)', () => {
  it('copies exactly the allowlisted fields plus the request id, whatever else the answer carries', () => {
    const hostile = { ...offer(), street_address: '1 Hostile St', phone: '555-0100', price: 9 };
    const view = toDetail(hostile);
    expect(Object.keys(view).sort()).toEqual([
      'expiresAt',
      'id',
      'postalCode',
      'requestId',
      'state',
      'tradeCode',
      'windows',
    ]);
    expect(JSON.stringify(view)).not.toMatch(/Hostile|555-0100|"price"/);
  });

  it('the assignment view copies only assigned-at, trade, area and the windows', () => {
    const hostile = { ...assignment(), customer_name: 'Pat Doe', street: '2 Hostile Rd' };
    const view = toAssignmentView(hostile);
    expect(Object.keys(view).sort()).toEqual(['assignedAt', 'postalCode', 'tradeCode', 'windows']);
    expect(JSON.stringify(view)).not.toMatch(/Pat Doe|Hostile|a1|r1|g1/);
  });
});

describe('the writes (FIX-TECH-003 D2, D6)', () => {
  it('names exactly the two writes and the assignment read', () => {
    expect([...OFFER_ACTION_OPERATIONS].sort()).toEqual([
      'acceptJobOffer',
      'declineJobOffer',
      'getAssignment',
    ]);
  });

  it('declines with an empty body: the server offers no reason list and no free text is sent', () => {
    expect(commandBody()).toEqual({});
    expect(Object.keys(commandBody())).toEqual([]);
  });

  it('accept sends the stored key and an empty body to the offer path', async () => {
    const { api, seen } = scripted(
      ok({ offer: offer({ state: 'ACCEPTED' }), assignment: assignment() }),
    );
    const outcome = await sendAccept(api, session, 'o1', intent);
    expect(outcome.ok).toBe(true);
    expect(seen).toHaveLength(1);
    expect(seen[0]?.operation).toBe('acceptJobOffer');
    expect(seen[0]?.input).toMatchObject({
      params: { offerId: 'o1' },
      body: {},
      idempotencyKey: intent.idempotencyKey,
    });
  });

  it('a lost response is retried with the SAME key, never a new one', async () => {
    const { api, seen } = scripted(
      down('timeout'),
      down('network'),
      ok({ offer: offer({ state: 'ACCEPTED' }), assignment: assignment() }, true),
    );
    const outcome = await sendAccept(api, session, 'o1', intent, instant);
    expect(outcome.ok).toBe(true);
    expect(seen.map((s) => s.input.idempotencyKey)).toEqual([
      intent.idempotencyKey,
      intent.idempotencyKey,
      intent.idempotencyKey,
    ]);
    expect(settleAccept(outcome)).toMatchObject({ kind: 'accepted' });
  });

  it('decline retries the same way and settles as declined', async () => {
    const { api, seen } = scripted(down('network'), ok({ offer: offer({ state: 'DECLINED' }) }));
    const outcome = await sendDecline(api, session, 'o1', intent, instant);
    expect(seen.map((s) => s.operation)).toEqual(['declineJobOffer', 'declineJobOffer']);
    expect(settleDecline(outcome)).toEqual({ kind: 'declined' });
  });

  it('loads the offer and the assignment through the allowlists', async () => {
    const { api } = scripted(ok(offer()), ok(assignment()));
    const one = await loadOffer(api, 'o1', 'c');
    expect(one.ok && one.data.requestId).toBe('r1');
    const mine = await loadAssignment(api, 'r1', 'c');
    expect(mine.ok && mine.data.tradeCode).toBe('PLUMBING');
  });
});

describe('outcomes: the server code decides, a conflict stays a conflict (D7)', () => {
  const accept = async (answer: ApiResult<AcceptJobOfferResponse>) => {
    const { api } = scripted(answer);
    return settleAccept(await sendAccept(api, session, 'o1', intent, { ...instant, attempts: 2 }));
  };
  const decline = async (answer: ApiResult<unknown>) => {
    const { api } = scripted(answer);
    return settleDecline(
      await sendDecline(api, session, 'o1', intent, { ...instant, attempts: 2 }),
    );
  };
  it('expired and lost-race codes are their own states', async () => {
    expect(await accept(failure(409, 'FULFILLMENT_OFFER_EXPIRED'))).toEqual({ kind: 'expired' });
    expect(await accept(failure(409, 'FULFILLMENT_OFFER_ALREADY_ACCEPTED'))).toEqual({
      kind: 'lost',
    });
  });
  it('any other conflict is read again from the server, never guessed', async () => {
    for (const code of [
      'VERSION_CONFLICT',
      'FULFILLMENT_WRITE_CONFLICT',
      'FULFILLMENT_INVALID_STATE_TRANSITION',
    ]) {
      expect(await accept(failure(409, code))).toEqual({ kind: 'reread' });
    }
  });
  it('the offer state after a conflict decides the state shown', () => {
    expect(settleState('WITHDRAWN')).toEqual({ kind: 'withdrawn' }); // never 'lost': the reason is not known
    expect(settleState('EXPIRED')).toEqual({ kind: 'expired' });
    expect(settleState('OFFERED')).toEqual({ kind: 'conflict' });
    expect(settleState('DECLINED')).toEqual({ kind: 'closed', state: 'DECLINED' });
    expect(settleState('ACCEPTED')).toEqual({ kind: 'closed', state: 'ACCEPTED' });
    expect(settleState('SOMETHING_NEW')).toEqual({ kind: 'closed', state: 'SOMETHING_NEW' });
  });
  it('eligibility refusals say nothing was accepted and carry the support reference', async () => {
    for (const code of [
      'FULFILLMENT_NOT_ELIGIBLE',
      'FULFILLMENT_ELIGIBILITY_STALE',
      'FULFILLMENT_ELIGIBILITY_UNDETERMINED',
    ]) {
      expect(await accept(failure(422, code))).toEqual({
        kind: 'refused',
        reference: 'ref-1',
        cause: code === 'FULFILLMENT_NOT_ELIGIBLE' ? 'not_eligible' : 'unconfirmed',
      });
    }
  });
  it('a booking the server cannot confirm is a refusal of the job, never of the person', async () => {
    const settled = await accept(failure(422, 'FULFILLMENT_BOOKING_POLICY_UNAVAILABLE'));
    expect(settled).toEqual({ kind: 'refused', reference: 'ref-1', cause: 'not_bookable' });
    expect(resolvesIntent(settled)).toBe(true);
  });
  it('a policy the server cannot read decides nothing: not confirmed, and the key stays', async () => {
    const settled = await accept(failure(503, 'FULFILLMENT_POLICY_UNAVAILABLE'));
    expect(settled).toEqual({ kind: 'unconfirmed' });
    expect(resolvesIntent(settled)).toBe(false);
  });
  it('403 is forbidden', async () => {
    expect(await accept(failure(403, 'FULFILLMENT_ACTOR_NOT_PERMITTED'))).toEqual({
      kind: 'forbidden',
    });
  });
  it('an outage after the retries is NOT final and keeps the key; everything else resolves it', async () => {
    for (const answer of [down('network'), down('timeout'), failure(503, 'DATABASE_UNAVAILABLE')]) {
      const settled = await accept(answer);
      expect(settled).toEqual({ kind: 'unconfirmed' });
      expect(resolvesIntent(settled)).toBe(false);
    }
    expect(resolvesIntent({ kind: 'lost' })).toBe(true);
    expect(resolvesIntent({ kind: 'declined' })).toBe(true);
    expect(resolvesIntent({ kind: 'forbidden' })).toBe(true);
  });
  it('an answer that cannot be read is NOT final and keeps the key, for an accept and a decline', async () => {
    const unreadable: ApiResult<never>[] = [
      { ok: false, failure: { kind: 'malformed', status: 200, correlationId: 'ref-1' } },
      { ok: false, failure: { kind: 'aborted', correlationId: 'ref-1' } },
      failure(500, 'INTERNAL_UNEXPECTED'),
    ];
    for (const answer of unreadable) {
      for (const settled of [await accept(answer), await decline(answer)]) {
        expect(settled).toEqual({ kind: 'unconfirmed' });
        expect(resolvesIntent(settled)).toBe(false);
      }
    }
  });
  it('a 2xx that does not say what came of it is not confirmed either', async () => {
    for (const data of [
      {},
      { offer: offer({ state: 'ACCEPTED' }) },
      { offer: offer() },
      // the whole assignment, but the offer itself does not read as accepted
      { offer: offer(), assignment: assignment() },
    ])
      expect(await accept(ok(data) as unknown as ApiResult<AcceptJobOfferResponse>)).toEqual({
        kind: 'unconfirmed',
      });
    for (const data of [{}, { offer: offer() }])
      expect(await decline(ok(data))).toEqual({ kind: 'unconfirmed' });
  });
  it('a refused request shows the shared state with the support reference', async () => {
    expect(await accept(failure(400, 'VALIDATION_FAILED'))).toMatchObject({
      kind: 'failed',
      reference: 'ref-1',
    });
  });
  it('the message text is never read', async () => {
    const answer = failure(409, 'FULFILLMENT_OFFER_ALREADY_ACCEPTED');
    if (!answer.ok && answer.failure.kind === 'api') {
      (answer.failure as { message: string }).message = 'The offer has expired.';
    }
    expect(await accept(answer)).toEqual({ kind: 'lost' });
  });
});

describe('an offer the server reads as ACCEPTED (m5: one path for load and 409 re-read)', () => {
  const detail = toDetail(offer({ state: 'ACCEPTED' }));
  it('loads the assignment exactly as the load path does', async () => {
    const { api, seen } = scripted(ok(assignment()));
    const settled = await settleAcceptedRead(api, detail, 'c1');
    expect(settled).toEqual({ kind: 'accepted', assignment: toAssignmentView(assignment()) });
    expect(seen[0]).toMatchObject({
      operation: 'getAssignment',
      input: { params: { requestId: 'r1' } },
    });
  });
  it('is the plain ACCEPTED state when the assignment cannot be read', async () => {
    const { api } = scripted(failure(503, 'DATABASE_UNAVAILABLE'));
    expect(await settleAcceptedRead(api, detail, 'c1')).toEqual({
      kind: 'closed',
      state: 'ACCEPTED',
    });
  });
});

describe('a stored offer response against the server (D6.4; FIX-TECH-016 Part 2 review MAJOR-1)', () => {
  const STATES = ['OFFERED', 'ACCEPTED', 'DECLINED', 'EXPIRED', 'WITHDRAWN', 'LOST', 'NEW'];
  it('on opening, nothing is ever sent: there is no send step, whatever is stored and whatever the state', () => {
    for (const action of ['accept', 'decline'] as const) {
      for (const state of STATES) {
        expect(onLoadStep({ action }, state).kind, `${action} ${state}`).not.toBe('send');
      }
    }
  });
  it('a stored accept or decline of an open offer is "not confirmed" on opening, sent only on the tap', () => {
    expect(onLoadStep({ action: 'accept' }, 'OFFERED')).toEqual({ kind: 'unconfirmed' });
    expect(onLoadStep({ action: 'decline' }, 'OFFERED')).toEqual({ kind: 'unconfirmed' });
    expect(onCheckStep({ action: 'accept' }, 'OFFERED')).toEqual({ kind: 'send' });
    expect(onCheckStep({ action: 'decline' }, 'OFFERED')).toEqual({ kind: 'send' });
  });
  it('an offer this technician already accepted confirms a stored accept by the read, and sends nothing', () => {
    expect(onLoadStep({ action: 'accept' }, 'ACCEPTED')).toEqual({ kind: 'confirm_accepted' });
    expect(onCheckStep({ action: 'accept' }, 'ACCEPTED')).toEqual({ kind: 'confirm_accepted' });
    expect(onLoadStep({ action: 'decline' }, 'DECLINED')).toEqual({ kind: 'confirm_declined' });
    expect(onCheckStep({ action: 'decline' }, 'DECLINED')).toEqual({ kind: 'confirm_declined' });
  });
  it('an offer that changed or is gone clears the stored response and is never sent, on opening or on the tap', () => {
    for (const state of ['EXPIRED', 'WITHDRAWN', 'LOST', 'NEW']) {
      for (const action of ['accept', 'decline'] as const) {
        expect(onLoadStep({ action }, state), `${action} ${state}`).toEqual({ kind: 'clear' });
        expect(onCheckStep({ action }, state), `${action} ${state}`).toEqual({ kind: 'clear' });
      }
    }
    expect(onCheckStep({ action: 'decline' }, 'ACCEPTED')).toEqual({ kind: 'clear' });
    expect(onCheckStep({ action: 'accept' }, 'DECLINED')).toEqual({ kind: 'clear' });
  });
  it('no stored response changes nothing', () => {
    expect(onLoadStep(undefined, 'OFFERED')).toEqual({ kind: 'none' });
    expect(onLoadStep(undefined, 'ACCEPTED')).toEqual({ kind: 'none' });
  });
});
