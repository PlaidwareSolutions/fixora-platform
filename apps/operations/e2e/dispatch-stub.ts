import type { ApiAnswer, ApiRequestView, MeAnswer } from './fixtures';

/**
 * A real-shaped stand-in for the Marketplace Fulfillment and Service Execution staff routes the
 * dispatch screens call (FIX-OPSW-006 D-13). It keeps state, answers with the contract's envelopes
 * and codes, and applies the server's rules where the screens depend on them: which requests the open
 * exceptions list (F1), the state rule of each command (F4), the takeover's version, fresh sign-in
 * and visit-under-way refusal (F6), the self-assignment and eligibility refusals (F7), and
 * idempotency. It also checks what it is sent: the bearer, the `Idempotency-Key` of every POST, an
 * empty query on the list and the closed set of body fields; anything else is recorded as a violation
 * a test asserts is empty. It proves this app against the contract; it does not prove the server.
 */

export const ME_ID = '11111111-1111-4111-8111-111111111111';
const NIL = '00000000-0000-4000-8000-000000000000';

export const DISPATCHER_ME: MeAnswer = {
  status: 200,
  body: {
    data: {
      registered: true,
      user_id: ME_ID,
      account_status: 'ACTIVE',
      version: 1,
      households: [],
      permissions: [
        'diagnostic.review.read',
        'dispatch.exception.read',
        'dispatch.match',
        'dispatch.escalate',
        'dispatch.assign',
        'work-order.staff-read',
      ],
    },
    meta: {},
  },
};

/** A dispatcher who also holds the case keys (FIX-OPSW-006 Part 2). */
export const meWith = (extra: readonly string[]): MeAnswer => {
  const data = (DISPATCHER_ME.body as { data: { permissions: string[] } }).data;
  return {
    status: 200,
    body: { data: { ...data, permissions: [...data.permissions, ...extra] }, meta: {} },
  };
};

const uuid = (n: number): string => `${String(n).padStart(8, '0')}-0000-4000-8000-000000000000`;
export const requestId = (n: number): string => uuid(300 + n);
export const technicianId = (n: number): string => uuid(500 + n);
const candidateId = (n: number): string => uuid(400 + n);
const assignmentId = (n: number): string => uuid(900 + n);
const offerId = (n: number): string => uuid(1000 + n);
const visitId = (n: number): string => uuid(1100 + n);
export const workOrderId = (n: number): string => uuid(600 + n);
export const caseId = (n: number): string => uuid(800 + n);

type State =
  | 'CREATED'
  | 'MATCHING'
  | 'OFFERING'
  | 'MANUAL_DISPATCH'
  | 'ASSIGNED'
  | 'SCHEDULED'
  | 'CANCELLED'
  | 'UNFULFILLED';

export interface StubCandidate {
  id: string;
  technician_id: string;
  eligibility_result: 'ELIGIBLE' | 'OVERRIDDEN';
  rank: number | null;
  withdrawn: boolean;
  offered: boolean;
}

export interface StubRequest {
  id: string;
  state: State;
  state_changed_at: string;
  trade_code: string;
  postal_code: string | null;
  reason: string | null;
  version: number;
  /** A matching job failed past its limit on this CREATED request (listed). */
  jobFailed: boolean;
  /** Its technician was suspended or blocked (an ASSIGNED or SCHEDULED request is then listed). */
  flagged: boolean;
  /** The server's clock is past the customer's last time. */
  timesOver: boolean;
  /** An offer is open (an OFFERING request is then not listed). */
  liveOffer: boolean;
  candidates: StubCandidate[];
  assignment: { id: string; technician_id: string; candidate_id: string } | null;
  /** A visit of the assignment is en route or arrived. */
  visitUnderWay: boolean;
  /** Visits a takeover would cancel. */
  visits: string[];
  /** The technicians whose latest assignment a takeover ended. */
  takenOff: string[];
  /** The tries to reach the customer since the request came to a person. */
  contacts: { channel: string; outcome: string; recorded_at: string }[];
  /** What the customer said last: in a recorded talk, or themselves in the app. */
  wish: 'NOT_SAID' | 'ASKED_TO_CLOSE' | 'WANTS_TO_GO_ON';
  /** The last question in the app since the request came to a person. */
  question: { asked_at: string; answered_at: string | null; open: boolean } | null;
  /** What Service Execution says about its work. */
  work: 'NOT_STARTED' | 'STARTED' | 'COMPLETED';
}

export interface Recorded {
  readonly method: string;
  readonly path: string;
  readonly query: Readonly<Record<string, string>>;
  readonly key: string | undefined;
  readonly body: unknown;
  readonly authorization: string | undefined;
}

const err = (status: number, code: string, details: Record<string, unknown> = {}): ApiAnswer => ({
  status,
  body: {
    error: { code, message: 'SERVER PROSE THAT MUST NOT BE SHOWN', retryable: false, details },
  },
});
const ok = (data: unknown, status = 200): ApiAnswer => ({
  status,
  body: { data, meta: { request_id: NIL, correlation_id: NIL } },
});

const CODE = /^[A-Z][A-Z0-9_]{0,63}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const BODY_FIELDS: Record<string, readonly string[]> = {
  'start-matching': [],
  'generate-candidates': [],
  offer: [],
  escalate: ['reason_code'],
  assign: ['assignee_technician_id'],
  'take-over': ['expected_version', 'reason_code'],
  'homeowner-contacts': ['channel', 'outcome'],
  'homeowner-question': [],
  'close-before-work': ['expected_version', 'reason_code'],
  'open-case': ['case_kind', 'subject_id', 'subject_type'],
};

export function serviceRequest(n: number, overrides: Partial<StubRequest> = {}): StubRequest {
  return {
    id: requestId(n),
    state: 'MANUAL_DISPATCH',
    state_changed_at: `2026-11-1${String(n)}T10:00:00.000Z`,
    trade_code: 'FIXTURE_TRADE',
    postal_code: '00000',
    reason: 'NO_ELIGIBLE_CANDIDATE',
    version: 5,
    jobFailed: false,
    flagged: false,
    timesOver: false,
    liveOffer: false,
    candidates: [],
    assignment: null,
    visitUnderWay: false,
    visits: [],
    takenOff: [],
    contacts: [],
    wish: (overrides.contacts?.findLast((c) => c.outcome !== 'NOT_REACHED')?.outcome ??
      'NOT_SAID') as StubRequest['wish'],
    question: null,
    work: 'NOT_STARTED',
    ...overrides,
  };
}

export function stubCandidate(n: number, overrides: Partial<StubCandidate> = {}): StubCandidate {
  return {
    id: candidateId(n),
    technician_id: technicianId(n),
    eligibility_result: 'ELIGIBLE',
    rank: n,
    withdrawn: false,
    offered: false,
    ...overrides,
  };
}

export class DispatchStub {
  serviceRequests: StubRequest[] = [];
  /** The technicians a generate admits, in rank order. */
  pool: string[] = [];
  /** Who works in the trade and area of every request, in the server's order. */
  areaTechnicians: {
    technician_id: string;
    company_name: string;
    eligible_now: 'YES' | 'NO' | 'UNKNOWN';
    reason_codes: string[];
  }[] = [];
  /** Technicians the eligibility check refuses (assign). */
  ineligible = new Set<string>();
  /** The signed-in staff member's own technician row (assigning it is refused). */
  selfTechnicianId: string | undefined;
  /** Work orders per request id. */
  workOrders = new Map<string, { id: string; state: string; version: number }[]>();
  /** False for an account without `work-order.staff-read` (an operations agent, G-OPSW-006-6). */
  workOrdersAllowed = true;
  /** The working dispatch case per service request id (FIX-OPSW-006 Part 2). */
  cases = new Map<string, string>();
  readonly requests: Recorded[] = [];
  readonly violations: string[] = [];
  /** The signed-in staff member has a tie to the job (the contact and the close refuse them). */
  tied = false;
  /** The words of the question in the app may be used (false: as in Production today). */
  wordsApproved = true;
  /** The session's sign-in is within the 15 minutes of a power action. */
  recentSignIn = true;
  /** Hold every answer of the single-request read this long (a slow read). */
  readDelayMs = 0;
  /** Delays of the next single-request reads, in order, before `readDelayMs` applies (review N-B). */
  readDelays: number[] = [];
  failNext: { match: RegExp; answer: ApiAnswer; times?: number } | undefined;
  private readonly stored = new Map<string, { fingerprint: string; answer: ApiAnswer }>();
  /** Without an active matching policy a request with no live offer goes to a person instead. */
  policyActive = true;
  private counter = 0;

  /** The customer presses "yes, keep looking" on their own page. */
  customerSaysYes(id: string): void {
    const r = this.find(id);
    if (r?.question?.open !== true) throw new Error('no open question');
    r.question = { ...r.question, answered_at: new Date().toISOString(), open: false };
    r.wish = 'WANTS_TO_GO_ON';
    r.version += 1;
  }

  requestsTo(pattern: RegExp): Recorded[] {
    return this.requests.filter((r) => pattern.test(`${r.method} ${r.path}`));
  }

  find(id: string): StubRequest | undefined {
    return this.serviceRequests.find((r) => r.id === id);
  }

  handler = (request: ApiRequestView): ApiAnswer | undefined => {
    const { method, path } = request;
    // the shell's own reads are not this stub's
    if (path === '/api/v1/me' || path === '/api/v1/manage/diagnostic-reviews') return undefined;
    const key = request.headers['idempotency-key'];
    this.requests.push({
      method,
      path,
      query: request.query,
      key,
      body: request.body,
      authorization: request.headers.authorization,
    });
    if (!/^Bearer [A-Za-z0-9._-]+$/.test(request.headers.authorization ?? '')) {
      this.violations.push(`${method} ${path}: no bearer credential`);
    }
    if (this.failNext?.match.test(path) === true) {
      const { answer, times = 1 } = this.failNext;
      this.failNext = times > 1 ? { ...this.failNext, times: times - 1 } : undefined;
      return answer;
    }
    return method === 'GET' ? this.read(request) : this.write(request, key);
  };

  // reads -------------------------------------------------------------------------------------------

  private listed(r: StubRequest): boolean {
    return (
      r.state === 'MANUAL_DISPATCH' ||
      (r.state === 'OFFERING' && !r.liveOffer) ||
      (r.state === 'CREATED' && r.jobFailed) ||
      ((r.state === 'ASSIGNED' || r.state === 'SCHEDULED') && r.flagged)
    );
  }

  private slow(data: unknown): ApiAnswer {
    const answer = ok(data);
    // the answer is computed now, as the server would, and only held back
    const delay = this.readDelays.shift() ?? this.readDelayMs;
    return delay > 0 ? { ...answer, delayMs: delay } : answer;
  }

  private view(r: StubRequest) {
    return {
      id: r.id,
      state: r.state,
      state_changed_at: r.state_changed_at,
      trade_code: r.trade_code,
      postal_code: r.postal_code,
      version: r.version,
    };
  }

  /** DispatchRequestResponse: a list entry and the single read alike. */
  private dispatchView(r: StubRequest) {
    return {
      service_request_id: r.id,
      state: r.state,
      state_changed_at: r.state_changed_at,
      trade_code: r.trade_code,
      postal_code: r.postal_code,
      reason: r.reason,
      ...(r.timesOver && ['ASSIGNED', 'SCHEDULED', 'MANUAL_DISPATCH'].includes(r.state)
        ? { times_passed: true }
        : {}),
      version: r.version,
    };
  }

  private read(request: ApiRequestView): ApiAnswer | undefined {
    const { path, query } = request;
    if (path === '/api/v1/manage/dispatch-exceptions') {
      if (Object.keys(query).length > 0) this.violations.push(`${path}: query`);
      return ok({
        exceptions: this.serviceRequests
          .filter((r) => this.listed(r))
          .sort((a, b) => a.state_changed_at.localeCompare(b.state_changed_at))
          .slice(0, 50)
          .map((r) => this.dispatchView(r)),
      });
    }
    const one = /^\/api\/v1\/manage\/service-requests\/([0-9a-f-]{36})$/.exec(path);
    if (one !== null) {
      if (Object.keys(query).length > 0) this.violations.push(`${path}: query`);
      const r = this.find(one[1] ?? '');
      return r === undefined
        ? err(404, 'FULFILLMENT_SERVICE_REQUEST_NOT_FOUND')
        : this.slow({
            ...this.dispatchView(r),
            homeowner_contacts: [...r.contacts],
            homeowner_wish: r.wish,
            ...(r.question === null
              ? {}
              : {
                  homeowner_question: {
                    ...r.question,
                    open: r.question.open && r.state === 'MANUAL_DISPATCH',
                  },
                }),
          });
    }
    const choices = /^\/api\/v1\/manage\/service-requests\/([0-9a-f-]{36})\/technicians$/.exec(
      path,
    );
    if (choices !== null) {
      if (Object.keys(query).some((name) => name !== 'after')) {
        this.violations.push(`${path}: query`);
      }
      if (this.find(choices[1] ?? '')?.state !== 'MANUAL_DISPATCH') {
        return err(404, 'FULFILLMENT_SERVICE_REQUEST_NOT_FOUND');
      }
      const all = this.areaTechnicians.filter((t) => t.technician_id !== this.selfTechnicianId);
      const from =
        query.after === undefined ? 0 : all.findIndex((t) => t.technician_id === query.after) + 1;
      if (query.after !== undefined && from === 0) return err(400, 'FULFILLMENT_REQUEST_INVALID');
      const page = all.slice(from, from + 20);
      return ok({
        technicians: page,
        next_after: from + 20 < all.length ? page.at(-1)?.technician_id : null,
        limit_reached: false,
      });
    }
    const m =
      /^\/api\/v1\/manage\/service-requests\/([0-9a-f-]{36})\/(candidates|work-orders)$/.exec(path);
    if (m !== null) {
      const id = m[1] ?? '';
      if (m[2] === 'work-orders') {
        if (!this.workOrdersAllowed) return err(403, 'AUTH_FORBIDDEN');
        return ok({
          work_orders: (this.workOrders.get(id) ?? []).map((w) => ({
            ...w,
            service_request_id: id,
            state_changed_at: '2026-11-21T10:00:00.000Z',
          })),
        });
      }
      const r = this.find(id);
      if (r === undefined) return err(404, 'FULFILLMENT_SERVICE_REQUEST_NOT_FOUND');
      return ok({
        candidates: r.candidates.map((c) => ({
          id: c.id,
          technician_id: c.technician_id,
          eligibility_result: c.eligibility_result,
          rank: c.rank,
          withdrawn: c.withdrawn,
          assignment_ended_by_takeover: r.takenOff.includes(c.technician_id),
        })),
      });
    }
    return undefined;
  }

  // writes ------------------------------------------------------------------------------------------

  private write(request: ApiRequestView, key: string | undefined): ApiAnswer | undefined {
    if (request.path === '/api/v1/manage/ops/cases') {
      return this.command('open-case', request, key, () => this.openCase(request.body));
    }
    const m =
      /^\/api\/v1\/manage\/service-requests\/([0-9a-f-]{36})\/(start-matching|generate-candidates|offer|escalate|assign|take-over|homeowner-contacts|homeowner-question|close-before-work)$/.exec(
        request.path,
      );
    if (m === null) return undefined;
    const name = m[2] ?? '';
    const id = m[1] ?? '';
    // the pipeline checks the fresh sign-in before the key is read: nothing is stored
    if ((name === 'take-over' || name === 'close-before-work') && !this.recentSignIn) {
      return err(401, 'AUTH_RECENT_SIGN_IN_REQUIRED');
    }
    return this.command(name, request, key, () => this.run(name, id, request.body));
  }

  /** CreateOpsCase: one working DISPATCH case per service request (OD-W8-14 A). */
  private openCase(body: unknown): ApiAnswer {
    const sent = body as { case_kind?: unknown; subject_type?: unknown; subject_id?: unknown };
    if (sent.case_kind !== 'DISPATCH') return err(400, 'OPERATIONS_CASE_KIND_UNKNOWN');
    if (sent.subject_type !== 'SERVICE_REQUEST') {
      return err(400, 'OPERATIONS_SUBJECT_TYPE_NOT_ALLOWED');
    }
    const subject = typeof sent.subject_id === 'string' ? sent.subject_id : '';
    if (!UUID.test(subject)) return err(400, 'OPERATIONS_REQUEST_INVALID');
    const working = this.cases.get(subject);
    if (working !== undefined) return err(409, 'OPERATIONS_CASE_DUPLICATE', { case_id: working });
    const id = caseId(this.cases.size + 1);
    this.cases.set(subject, id);
    return ok(
      {
        case: {
          id,
          case_kind: 'DISPATCH',
          subject_type: 'SERVICE_REQUEST',
          subject_id: subject,
          queue_key: 'dispatch',
          state: 'OPEN',
          opened_at: '2026-12-01T09:00:00.000Z',
          version: 1,
        },
      },
      201,
    );
  }

  private command(
    name: string,
    request: ApiRequestView,
    key: string | undefined,
    run: () => ApiAnswer,
  ): ApiAnswer {
    const { method, path, body } = request;
    if (key === undefined || !/^[0-9a-f-]{36}$/.test(key)) {
      this.violations.push(`${method} ${path}: no Idempotency-Key`);
      return err(400, 'IDEMPOTENCY_KEY_REQUIRED');
    }
    if (typeof body !== 'object' || body === null || Array.isArray(body)) {
      this.violations.push(`${method} ${path}: body is not an object`);
      return err(400, 'FULFILLMENT_REQUEST_INVALID');
    }
    const fields = Object.keys(body).sort();
    const allowed = [...(BODY_FIELDS[name] ?? [])].sort();
    if (fields.join(',') !== allowed.join(',')) {
      this.violations.push(`${method} ${path}: body fields ${JSON.stringify(fields)}`);
      return err(400, 'FULFILLMENT_REQUEST_INVALID');
    }
    const fingerprint = `${path}|${JSON.stringify(body)}`;
    const earlier = this.stored.get(key);
    if (earlier !== undefined) {
      if (earlier.fingerprint !== fingerprint) return err(409, 'IDEMPOTENCY_KEY_REUSED');
      return { ...earlier.answer, headers: { 'idempotency-replayed': 'true' } };
    }
    const answer = run();
    if (answer.status < 300) this.stored.set(key, { fingerprint, answer });
    return answer;
  }

  private move(r: StubRequest, state: State, reason: string | null = r.reason): void {
    // each time it comes to a person the tries start again
    if (state === 'MANUAL_DISPATCH') {
      r.contacts = [];
      r.wish = 'NOT_SAID';
      r.question = null;
    }
    r.state = state;
    r.reason = reason;
    r.version += 1;
    r.state_changed_at = new Date().toISOString();
  }

  private matching(r: StubRequest, reason: string | null, admitted: number, offer?: unknown) {
    return ok({
      request: this.view(r),
      routed_to: r.state === 'MANUAL_DISPATCH' ? 'MANUAL_DISPATCH' : 'OFFERING',
      reason,
      admitted,
      ...(offer === undefined ? {} : { offer }),
    });
  }

  private run(name: string, id: string, rawBody: unknown): ApiAnswer {
    const body = rawBody as Record<string, unknown>;
    const r = this.find(id);
    if (r === undefined) return err(404, 'FULFILLMENT_SERVICE_REQUEST_NOT_FOUND');
    const transition = (from: State[]): ApiAnswer | undefined =>
      from.includes(r.state)
        ? undefined
        : err(409, 'FULFILLMENT_INVALID_STATE_TRANSITION', { from: r.state });
    switch (name) {
      case 'start-matching': {
        const refused = transition(['CREATED']);
        if (refused !== undefined) return refused;
        r.jobFailed = false;
        this.move(r, 'MATCHING', null);
        return ok({ request: this.view(r) });
      }
      case 'generate-candidates': {
        const refused = transition(['MATCHING']);
        if (refused !== undefined) return refused;
        if (this.pool.length === 0) {
          this.move(r, 'MANUAL_DISPATCH', 'NO_ELIGIBLE_CANDIDATE');
          return this.matching(r, 'NO_ELIGIBLE_CANDIDATE', 0);
        }
        r.candidates = this.pool.map((technician, i) => ({
          id: candidateId(10 + i),
          technician_id: technician,
          eligibility_result: 'ELIGIBLE',
          rank: i + 1,
          withdrawn: false,
          offered: false,
        }));
        this.move(r, 'OFFERING', null);
        return this.matching(r, null, r.candidates.length);
      }
      case 'offer': {
        if (r.state !== 'OFFERING') {
          return err(409, 'FULFILLMENT_PRECONDITION_NOT_MET', {
            precondition: 'REQUEST_NOT_OFFERING',
          });
        }
        // as the server: a live offer is never taken back by this command, with or without a policy
        if (r.liveOffer) return err(409, 'FULFILLMENT_OPEN_OFFER_EXISTS');
        if (!this.policyActive) {
          this.move(r, 'MANUAL_DISPATCH', 'NO_ACTIVE_POLICY');
          return this.matching(r, 'NO_ACTIVE_POLICY', 0);
        }
        const next = r.candidates.find((c) => !c.offered && !c.withdrawn);
        if (next === undefined) {
          this.move(r, 'MANUAL_DISPATCH', 'FIXTURE_OFFER_LIMIT');
          return this.matching(r, 'FIXTURE_OFFER_LIMIT', 0);
        }
        next.offered = true;
        r.liveOffer = true;
        this.counter += 1;
        return this.matching(r, null, 0, {
          id: offerId(this.counter),
          match_candidate_id: next.id,
          service_request_id: r.id,
          state: 'OFFERED',
          offered_at: new Date().toISOString(),
          expires_at: new Date(Date.now() + 3_600_000).toISOString(),
          version: 1,
        });
      }
      case 'escalate': {
        if (typeof body.reason_code !== 'string' || !CODE.test(body.reason_code)) {
          return err(400, 'FULFILLMENT_REQUEST_INVALID', { fields: ['reasonCode'] });
        }
        const refused = transition(['MATCHING', 'OFFERING']);
        if (refused !== undefined) return refused;
        r.liveOffer = false;
        this.move(r, 'MANUAL_DISPATCH', body.reason_code);
        return ok({ request: this.view(r) });
      }
      case 'assign': {
        const assignee = String(body.assignee_technician_id);
        if (assignee === this.selfTechnicianId) return err(403, 'FULFILLMENT_ACTOR_NOT_PERMITTED');
        if (r.state !== 'MANUAL_DISPATCH') {
          return err(409, 'FULFILLMENT_PRECONDITION_NOT_MET', {
            precondition: 'REQUEST_NOT_MANUAL_DISPATCH',
          });
        }
        if (this.ineligible.has(assignee)) {
          return err(422, 'FULFILLMENT_NOT_ELIGIBLE', { reason_codes: ['FIXTURE_NOT_ELIGIBLE'] });
        }
        let candidate = r.candidates.find((c) => c.technician_id === assignee && !c.withdrawn);
        if (candidate === undefined) {
          candidate = stubCandidate(20 + r.candidates.length, {
            technician_id: assignee,
            rank: null,
          });
          r.candidates.push(candidate);
        }
        this.counter += 1;
        r.assignment = {
          id: assignmentId(this.counter),
          technician_id: assignee,
          candidate_id: candidate.id,
        };
        r.takenOff = r.takenOff.filter((technician) => technician !== assignee);
        r.flagged = false;
        r.visits = [visitId(this.counter)];
        this.move(r, 'ASSIGNED', 'MANUAL_DISPATCH');
        return ok({
          assignment: {
            id: r.assignment.id,
            match_candidate_id: candidate.id,
            service_request_id: r.id,
            assigned_at: r.state_changed_at,
            ended_at: null,
            end_reason: null,
            version: 1,
          },
          request: { id: r.id, state: r.state, version: r.version },
        });
      }
      case 'take-over': {
        if (body.expected_version !== r.version) {
          return err(409, 'VERSION_CONFLICT', { current_version: r.version });
        }
        if (typeof body.reason_code !== 'string' || !CODE.test(body.reason_code)) {
          return err(400, 'FULFILLMENT_REQUEST_INVALID', { fields: ['reason_code'] });
        }
        const refused = transition(['ASSIGNED', 'SCHEDULED']);
        if (refused !== undefined) return refused;
        if (r.visitUnderWay) {
          return err(409, 'FULFILLMENT_PRECONDITION_NOT_MET', { precondition: 'VISIT_UNDER_WAY' });
        }
        const ended = r.assignment;
        const cancelled = r.visits;
        r.assignment = null;
        if (ended !== null) r.takenOff = [...r.takenOff, ended.technician_id];
        r.visits = [];
        r.flagged = false;
        r.liveOffer = false;
        // the chosen reason is recorded elsewhere; the request reads that staff took it over
        this.move(r, 'MANUAL_DISPATCH', 'STAFF_TAKEOVER');
        return ok({
          request: this.view(r),
          ended_assignment: {
            id: ended?.id ?? assignmentId(0),
            match_candidate_id: ended?.candidate_id ?? candidateId(0),
            service_request_id: r.id,
            assigned_at: '2026-11-20T10:00:00.000Z',
            ended_at: r.state_changed_at,
            end_reason: 'STAFF_TAKEOVER',
            version: 2,
          },
          cancelled_appointment_ids: cancelled,
        });
      }
      case 'homeowner-contacts': {
        const { channel, outcome } = body;
        if (
          !['PHONE', 'TEXT_MESSAGE', 'EMAIL'].includes(String(channel)) ||
          !['NOT_REACHED', 'ASKED_TO_CLOSE', 'WANTS_TO_GO_ON'].includes(String(outcome))
        ) {
          return err(400, 'FULFILLMENT_REQUEST_INVALID');
        }
        if (r.state !== 'MANUAL_DISPATCH') {
          return err(409, 'FULFILLMENT_PRECONDITION_NOT_MET', {
            precondition: 'REQUEST_NOT_MANUAL_DISPATCH',
          });
        }
        if (this.tied) return err(403, 'FULFILLMENT_ACTOR_NOT_PERMITTED');
        r.contacts.push({
          channel: String(channel),
          outcome: String(outcome),
          recorded_at: new Date().toISOString(),
        });
        if (outcome !== 'NOT_REACHED') {
          r.wish = outcome as StubRequest['wish'];
          if (r.question !== null) r.question.open = false;
        }
        r.version += 1;
        return ok({ request: this.view(r), homeowner_contacts: [...r.contacts] });
      }
      case 'homeowner-question': {
        const refuse = (precondition: string) =>
          err(409, 'FULFILLMENT_PRECONDITION_NOT_MET', { precondition });
        if (!this.wordsApproved) return refuse('QUESTION_WORDING_NOT_SET');
        if (r.state !== 'MANUAL_DISPATCH') return refuse('REQUEST_NOT_MANUAL_DISPATCH');
        if (this.tied) return err(403, 'FULFILLMENT_ACTOR_NOT_PERMITTED');
        if (r.question?.open === true) return refuse('QUESTION_OPEN');
        r.question = { asked_at: new Date().toISOString(), answered_at: null, open: true };
        r.version += 1;
        return ok({ request: this.view(r), homeowner_question: r.question });
      }
      case 'close-before-work': {
        // the screen may send no other reason: the other one has no approved rule
        if (body.reason_code !== 'HOMEOWNER_ASKED') {
          this.violations.push(`close-before-work: ${String(body.reason_code)}`);
          return err(409, 'FULFILLMENT_PRECONDITION_NOT_MET', {
            precondition: 'CONTACT_RULE_NOT_SET',
          });
        }
        if (body.expected_version !== r.version) {
          return err(409, 'VERSION_CONFLICT', { current_version: r.version });
        }
        const refused = transition(['MANUAL_DISPATCH']);
        if (refused !== undefined) return refused;
        if (this.tied) return err(403, 'FULFILLMENT_ACTOR_NOT_PERMITTED');
        if (r.wish !== 'ASKED_TO_CLOSE') {
          return err(409, 'FULFILLMENT_PRECONDITION_NOT_MET', {
            precondition: 'HOMEOWNER_DID_NOT_ASK',
          });
        }
        if (r.question?.open === true) {
          return err(409, 'FULFILLMENT_PRECONDITION_NOT_MET', { precondition: 'QUESTION_OPEN' });
        }
        if (r.work !== 'NOT_STARTED') {
          return err(409, 'FULFILLMENT_PRECONDITION_NOT_MET', {
            precondition: r.work === 'STARTED' ? 'WORK_STARTED' : 'WORK_COMPLETED',
          });
        }
        this.move(r, 'CANCELLED');
        return ok({ request: this.view(r), homeowner_contacts: [...r.contacts] });
      }
      default:
        return err(404, 'NOT_FOUND');
    }
  }
}
