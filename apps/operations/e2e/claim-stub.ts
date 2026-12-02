import type { ApiAnswer, ApiRequestView, MeAnswer } from './fixtures';

/**
 * A real-shaped stand-in for Trust & Risk's nine staff claim routes (FIX-OPSW-009 D-12). It keeps
 * state, answers with the contract's envelopes and codes, and applies the server's rules where the
 * screens depend on them: the one chain `OPEN -> EVIDENCE_GATHERING -> REVIEW -> DECISION ->
 * REMEDIATION -> CLOSED` (the first evidence moves `OPEN` on), withdrawal from `OPEN` or
 * `EVIDENCE_GATHERING` straight to `CLOSED`, the expected version, the fresh sign-in of decide, close
 * and withdraw (checked before the key is read: nothing is stored), the opener's separation on decide
 * and withdraw, the outcome list, and idempotency. It also checks what it is sent: the bearer, the
 * `Idempotency-Key` of every POST, the closed set of body fields and the list query; anything else is
 * recorded as a violation a test asserts is empty. It proves this app against the contract; it does
 * not prove the server.
 */

export const ME_ID = '11111111-1111-4111-8111-111111111111';
export const OTHER_ID = '44444444-4444-4444-8444-444444444444';
const NIL = '00000000-0000-4000-8000-000000000000';

export const uuid = (n: number): string =>
  `${String(n).padStart(8, '0')}-0000-4000-8000-000000000000`;
export const claimId = (n: number): string => uuid(700 + n);
export const workOrderId = (n: number): string => uuid(600 + n);
export const incidentId = (n: number): string => uuid(650 + n);
const serviceRequestId = (n: number): string => uuid(300 + n);

export const CLAIMS_ME: MeAnswer = {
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
        'risk.claim.read',
        'risk.claim.open',
        'risk.claim.progress',
        'risk.claim.decide',
      ],
    },
    meta: {},
  },
};

export const meWith = (permissions: readonly string[]): MeAnswer => ({
  status: 200,
  body: {
    data: {
      registered: true,
      user_id: ME_ID,
      account_status: 'ACTIVE',
      version: 1,
      households: [],
      permissions: ['diagnostic.review.read', ...permissions],
    },
    meta: {},
  },
});

export type Status =
  'OPEN' | 'EVIDENCE_GATHERING' | 'REVIEW' | 'DECISION' | 'REMEDIATION' | 'CLOSED';

export interface StubClaim {
  claim_id: string;
  work_order_id: string;
  service_request_id: string;
  incident_id: string | null;
  status: Status;
  outcome_code: string | null;
  outcome_policy_version: string | null;
  version: number;
  opened_at: string;
  updated_at: string;
  openedBy: string;
  evidence: { evidence_id: string; kind: string; reference_id: string; recorded_at: string }[];
  steps: { from: Status; to: Status; at: string }[];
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

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const CODE = /^[A-Z][A-Z0-9_]{0,63}$/;
const STATUSES: readonly Status[] = [
  'OPEN',
  'EVIDENCE_GATHERING',
  'REVIEW',
  'DECISION',
  'REMEDIATION',
  'CLOSED',
];
const BODY_FIELDS: Record<string, readonly string[]> = {
  open: ['incident_id', 'work_order_id'],
  evidence: ['kind', 'reference_id'],
  review: ['expected_version'],
  decision: ['expected_version', 'outcome_code'],
  remediation: ['expected_version'],
  close: ['expected_version'],
  withdrawal: ['expected_version'],
};
const POWER = new Set(['decision', 'close', 'withdrawal']);
const STEP_FROM: Record<string, Status[]> = {
  review: ['EVIDENCE_GATHERING'],
  decision: ['REVIEW'],
  remediation: ['DECISION'],
  close: ['REMEDIATION'],
  withdrawal: ['OPEN', 'EVIDENCE_GATHERING'],
};
const STEP_TO: Record<string, Status> = {
  review: 'REVIEW',
  decision: 'DECISION',
  remediation: 'REMEDIATION',
  close: 'CLOSED',
  withdrawal: 'CLOSED',
};

export function stubClaim(n: number, overrides: Partial<StubClaim> = {}): StubClaim {
  return {
    claim_id: claimId(n),
    work_order_id: workOrderId(n),
    service_request_id: serviceRequestId(n),
    incident_id: null,
    status: 'OPEN',
    outcome_code: null,
    outcome_policy_version: null,
    version: 1,
    opened_at: `2026-11-2${String(n)}T10:00:00.000Z`,
    updated_at: `2026-11-2${String(n)}T10:00:00.000Z`,
    openedBy: OTHER_ID,
    evidence: [],
    steps: [],
    ...overrides,
  };
}

export class ClaimStub {
  claims: StubClaim[] = [];
  /** Work orders Service Execution knows, with their incidents. */
  workOrders = new Map<string, string[]>();
  /** The approved outcome codes in force (null: no active version, OD-W6-16 placeholder). */
  outcomes: string[] | null = ['FIXTURE_UPHELD', 'FIXTURE_NOT_UPHELD'];
  /** The session's sign-in is within the 15 minutes of a power action. */
  recentSignIn = true;
  /** Production rules: the opener may not decide or withdraw. */
  separation = true;
  /** List answers say that more exist. */
  truncated = false;
  readonly requests: Recorded[] = [];
  readonly violations: string[] = [];
  failNext: { match: RegExp; answer: ApiAnswer } | undefined;
  private readonly stored = new Map<string, { fingerprint: string; answer: ApiAnswer }>();
  private counter = 0;

  requestsTo(pattern: RegExp): Recorded[] {
    return this.requests.filter((r) => pattern.test(`${r.method} ${r.path}`));
  }

  find(id: string): StubClaim | undefined {
    return this.claims.find((c) => c.claim_id === id);
  }

  handler = (request: ApiRequestView): ApiAnswer | undefined => {
    const { method, path } = request;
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
    if (!path.startsWith('/api/v1/manage/claims')) {
      this.violations.push(`${method} ${path}: not a claim route`);
      return undefined;
    }
    if (this.failNext?.match.test(path) === true) {
      const { answer } = this.failNext;
      this.failNext = undefined;
      return answer;
    }
    return method === 'GET' ? this.read(request) : this.write(request, key);
  };

  // reads -------------------------------------------------------------------------------------------

  private view(c: StubClaim) {
    return {
      claim_id: c.claim_id,
      work_order_id: c.work_order_id,
      service_request_id: c.service_request_id,
      incident_id: c.incident_id,
      status: c.status,
      outcome_code: c.outcome_code,
      outcome_policy_version: c.outcome_policy_version,
      version: c.version,
      opened_at: c.opened_at,
      updated_at: c.updated_at,
    };
  }

  private read(request: ApiRequestView): ApiAnswer | undefined {
    const { path, query } = request;
    if (path === '/api/v1/manage/claims') {
      const keys = Object.keys(query);
      const status = query.status as Status | undefined;
      if (keys.length !== 1 || status === undefined || !STATUSES.includes(status)) {
        this.violations.push(`${path}: query ${JSON.stringify(query)}`);
        return err(400, 'RISK_REQUEST_INVALID');
      }
      return ok({
        claims: this.claims
          .filter((c) => c.status === status)
          .sort((a, b) => a.opened_at.localeCompare(b.opened_at))
          .slice(0, 50)
          .map((c) => this.view(c)),
        truncated: this.truncated,
      });
    }
    const m = /^\/api\/v1\/manage\/claims\/([^/]+)$/.exec(path);
    if (m === null) return undefined;
    if (Object.keys(query).length > 0) this.violations.push(`${path}: query`);
    const c = this.find(m[1] ?? '');
    if (c === undefined) return err(404, 'CLAIM_NOT_FOUND');
    return ok({ claim: this.view(c), evidence: c.evidence, steps: c.steps });
  }

  // writes ------------------------------------------------------------------------------------------

  private write(request: ApiRequestView, key: string | undefined): ApiAnswer | undefined {
    if (request.path === '/api/v1/manage/claims') {
      return this.command('open', request, key, () => this.open(request.body));
    }
    const m =
      /^\/api\/v1\/manage\/claims\/([0-9a-f-]{36})\/(evidence|review|decision|remediation|close|withdrawal)$/.exec(
        request.path,
      );
    if (m === null) return undefined;
    const name = m[2] ?? '';
    const id = m[1] ?? '';
    // the pipeline checks the fresh sign-in before the key is read: nothing is stored
    if (POWER.has(name) && !this.recentSignIn) return err(401, 'AUTH_RECENT_SIGN_IN_REQUIRED');
    return this.command(name, request, key, () => this.run(name, id, request.body));
  }

  private command(
    name: string,
    request: ApiRequestView,
    key: string | undefined,
    run: () => ApiAnswer,
  ): ApiAnswer {
    const { method, path, body } = request;
    if (key === undefined || !UUID.test(key)) {
      this.violations.push(`${method} ${path}: no Idempotency-Key`);
      return err(400, 'IDEMPOTENCY_KEY_REQUIRED');
    }
    if (typeof body !== 'object' || body === null || Array.isArray(body)) {
      this.violations.push(`${method} ${path}: body is not an object`);
      return err(400, 'RISK_REQUEST_INVALID');
    }
    const fields = Object.keys(body).sort();
    const allowed = [...(BODY_FIELDS[name] ?? [])].sort();
    if (fields.join(',') !== allowed.join(',')) {
      this.violations.push(`${method} ${path}: body fields ${JSON.stringify(fields)}`);
      return err(400, 'RISK_REQUEST_INVALID');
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

  private open(rawBody: unknown): ApiAnswer {
    const body = rawBody as { work_order_id?: unknown; incident_id?: unknown };
    const wo = typeof body.work_order_id === 'string' ? body.work_order_id : '';
    const incident = body.incident_id;
    if (
      !UUID.test(wo) ||
      !(incident === null || (typeof incident === 'string' && UUID.test(incident)))
    ) {
      return err(400, 'RISK_REQUEST_INVALID');
    }
    const incidents = this.workOrders.get(wo);
    if (incidents === undefined) return err(404, 'CLAIM_WORK_ORDER_UNKNOWN');
    if (incident !== null && !incidents.includes(incident)) {
      const known = [...this.workOrders.values()].some((list) => list.includes(incident));
      return known ? err(409, 'CLAIM_INCIDENT_MISMATCH') : err(404, 'CLAIM_INCIDENT_UNKNOWN');
    }
    this.counter += 1;
    const now = new Date().toISOString();
    const c = stubClaim(50 + this.counter, {
      work_order_id: wo,
      incident_id: incident,
      opened_at: now,
      updated_at: now,
      openedBy: ME_ID,
    });
    this.claims.push(c);
    return ok(this.view(c), 201);
  }

  private move(c: StubClaim, to: Status): void {
    const at = new Date().toISOString();
    c.steps.push({ from: c.status, to, at });
    c.status = to;
    c.version += 1;
    c.updated_at = at;
  }

  private run(name: string, id: string, rawBody: unknown): ApiAnswer {
    const body = rawBody as Record<string, unknown>;
    const c = this.find(id);
    if (c === undefined) return err(404, 'CLAIM_NOT_FOUND');
    if (name === 'evidence') {
      if (c.status !== 'OPEN' && c.status !== 'EVIDENCE_GATHERING') {
        return err(409, 'CLAIM_TRANSITION_INVALID');
      }
      const kind = body.kind;
      const reference = typeof body.reference_id === 'string' ? body.reference_id : '';
      if ((kind !== 'WORK_ORDER' && kind !== 'INCIDENT') || !UUID.test(reference)) {
        return err(400, 'RISK_REQUEST_INVALID');
      }
      const known =
        kind === 'WORK_ORDER'
          ? this.workOrders.has(reference)
          : [...this.workOrders.values()].some((list) => list.includes(reference));
      if (!known) return err(422, 'CLAIM_EVIDENCE_REFERENCE_UNKNOWN', { kind });
      if (
        kind === 'INCIDENT' &&
        !(this.workOrders.get(c.work_order_id) ?? []).includes(reference)
      ) {
        return err(409, 'CLAIM_INCIDENT_MISMATCH');
      }
      if (c.evidence.some((e) => e.kind === kind && e.reference_id === reference)) {
        return err(409, 'CLAIM_EVIDENCE_ALREADY_RECORDED');
      }
      this.counter += 1;
      const evidence = {
        evidence_id: uuid(1200 + this.counter),
        kind,
        reference_id: reference,
        recorded_at: new Date().toISOString(),
      };
      c.evidence.push(evidence);
      // only the first reference moves the claim (and its version); a later one changes neither
      if (c.status === 'OPEN') this.move(c, 'EVIDENCE_GATHERING');
      return ok({ claim: this.view(c), evidence }, 201);
    }
    if (body.expected_version !== c.version) return err(409, 'VERSION_CONFLICT');
    if (!(STEP_FROM[name] ?? []).includes(c.status)) return err(409, 'CLAIM_TRANSITION_INVALID');
    if (name === 'decision') {
      if (c.openedBy === ME_ID && this.separation) {
        return err(403, 'CLAIM_DECISION_SEPARATION_REQUIRED');
      }
      if (this.outcomes === null) return err(409, 'CLAIM_OUTCOMES_NOT_APPROVED');
      const code = typeof body.outcome_code === 'string' ? body.outcome_code : '';
      if (!CODE.test(code)) return err(400, 'RISK_REQUEST_INVALID');
      if (!this.outcomes.includes(code)) return err(422, 'CLAIM_OUTCOME_NOT_LISTED');
      c.outcome_code = code;
      c.outcome_policy_version = 'v1';
    }
    if (name === 'withdrawal' && c.openedBy === ME_ID && this.separation) {
      return err(403, 'CLAIM_WITHDRAWAL_SEPARATION_REQUIRED');
    }
    this.move(c, STEP_TO[name] ?? c.status);
    return ok(this.view(c));
  }
}
