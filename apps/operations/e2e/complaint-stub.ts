import type { ApiAnswer, ApiRequestView, MeAnswer } from './fixtures';

/**
 * A real-shaped stand-in for Trust & Risk's staff complaint and incident routes (FIX-OPSW-009 Part 2
 * D-19). It keeps state, answers with the contract's envelopes and codes, and applies the server's
 * rules where the screens depend on them: the complaint machine `OPEN -> TRIAGED -> INVESTIGATING ->
 * RESOLUTION_PENDING -> RESOLVED -> CLOSED` (one step a route, version-checked), the approved
 * category and reason lists, the known work orders, an occurred-at instant with an offset that is not
 * in the future, and idempotency. It also checks what it is sent: the bearer, the `Idempotency-Key`
 * of every POST, the closed set of body fields and the list query; anything else is recorded as a
 * violation a test asserts is empty. It proves this app against the contract; it does not prove the
 * server.
 */

export const ME_ID = '11111111-1111-4111-8111-111111111111';
const NIL = '00000000-0000-4000-8000-000000000000';

export const uuid = (n: number): string =>
  `${String(n).padStart(8, '0')}-0000-4000-8000-000000000000`;
export const complaintId = (n: number): string => uuid(800 + n);
export const incidentId = (n: number): string => uuid(850 + n);
export const workOrderId = (n: number): string => uuid(600 + n);
const serviceRequestId = (n: number): string => uuid(300 + n);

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

export const COMPLAINTS_ME = meWith([
  'risk.complaint.read',
  'risk.complaint.open',
  'risk.complaint.advance',
  'risk.incident.read',
  'risk.incident.open',
]);
/** The same person, who may also read what homeowners reported (`work-order.staff-read`). */
export const PROBLEMS_ME = meWith([
  'risk.complaint.read',
  'risk.complaint.open',
  'work-order.staff-read',
]);

/** One homeowner's statement as Service Execution's staff read answers it. */
export interface StubProblem {
  concern_id: string;
  work_order_id: string;
  service_request_id: string;
  work_order_state: 'COMPLETED' | 'CUSTOMER_REVIEW';
  work_order_version_read: number;
  statement: string;
  reported_at: string;
}

export const problemId = (n: number): string => uuid(900 + n);

export function stubProblem(n: number, overrides: Partial<StubProblem> = {}): StubProblem {
  return {
    concern_id: problemId(n),
    work_order_id: workOrderId(n),
    service_request_id: serviceRequestId(n),
    work_order_state: 'COMPLETED',
    work_order_version_read: 7,
    statement: `The tap still drips after visit ${String(n)}.`,
    reported_at: `2026-11-2${String(n)}T08:00:00.000Z`,
    ...overrides,
  };
}

export type Status =
  'OPEN' | 'TRIAGED' | 'INVESTIGATING' | 'RESOLUTION_PENDING' | 'RESOLVED' | 'CLOSED';

export interface StubComplaint {
  complaint_id: string;
  work_order_id: string;
  service_request_id: string;
  subject_kind: 'WORK_ORDER' | 'TECHNICIAN' | 'CONTRACTOR';
  category_code: string;
  policy_version: string;
  status: Status;
  version: number;
  opened_at: string;
  updated_at: string;
}

export interface StubIncident {
  incident_id: string;
  work_order_id: string;
  service_request_id: string;
  reason_code: string;
  policy_version: string;
  occurred_at: string;
  status: 'OPEN';
  version: number;
  opened_at: string;
}

export interface Recorded {
  readonly method: string;
  readonly path: string;
  readonly query: Readonly<Record<string, string>>;
  readonly key: string | undefined;
  readonly body: unknown;
}

export const err = (status: number, code: string): ApiAnswer => ({
  status,
  body: {
    error: { code, message: 'SERVER PROSE THAT MUST NOT BE SHOWN', retryable: false, details: {} },
  },
});
const ok = (data: unknown, status = 200): ApiAnswer => ({
  status,
  body: { data, meta: { request_id: NIL, correlation_id: NIL } },
});

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const CODE = /^[A-Z][A-Z0-9_]{0,63}$/;
const INSTANT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:\d{2})$/;
const SUBJECTS = ['WORK_ORDER', 'TECHNICIAN', 'CONTRACTOR'];
const BODY_FIELDS: Record<string, readonly string[]> = {
  complaint: ['category_code', 'subject_kind', 'work_order_id'],
  incident: ['occurred_at', 'reason_code', 'work_order_id'],
  step: ['expected_version'],
};
const STEPS: Record<string, { from: Status; to: Status }> = {
  triage: { from: 'OPEN', to: 'TRIAGED' },
  investigate: { from: 'TRIAGED', to: 'INVESTIGATING' },
  'propose-resolution': { from: 'INVESTIGATING', to: 'RESOLUTION_PENDING' },
  resolve: { from: 'RESOLUTION_PENDING', to: 'RESOLVED' },
  close: { from: 'RESOLVED', to: 'CLOSED' },
};

export function stubComplaint(n: number, overrides: Partial<StubComplaint> = {}): StubComplaint {
  return {
    complaint_id: complaintId(n),
    work_order_id: workOrderId(1),
    service_request_id: serviceRequestId(1),
    subject_kind: 'TECHNICIAN',
    category_code: 'LATE_OR_NO_SHOW',
    policy_version: 'v1',
    status: 'OPEN',
    version: 1,
    opened_at: `2026-11-2${String(n)}T10:00:00.000Z`,
    updated_at: `2026-11-2${String(n)}T10:00:00.000Z`,
    ...overrides,
  };
}

export function stubIncident(n: number, overrides: Partial<StubIncident> = {}): StubIncident {
  return {
    incident_id: incidentId(n),
    work_order_id: workOrderId(1),
    service_request_id: serviceRequestId(1),
    reason_code: 'WATER_DAMAGE',
    policy_version: 'v1',
    occurred_at: `2026-11-2${String(n)}T09:00:00.000Z`,
    status: 'OPEN',
    version: 1,
    opened_at: `2026-11-2${String(n)}T10:00:00.000Z`,
    ...overrides,
  };
}

export class ComplaintStub {
  complaints: StubComplaint[] = [];
  incidents: StubIncident[] = [];
  /** What homeowners reported, oldest first, answered two a page. */
  problems: StubProblem[] = [];
  /** The next answer to the read of the problems, instead of the list. */
  problemsRefused: ApiAnswer | undefined;
  /** The answer to every read or opening of a complaint, instead of the usual one. */
  complaintsRefused: ApiAnswer | undefined;
  /** Work orders Service Execution knows. */
  workOrders = new Set<string>([workOrderId(1), workOrderId(2)]);
  /** The approved category codes in force (null: no active version, OD-W6-15 placeholder). */
  categories: string[] | null = ['LATE_OR_NO_SHOW', 'UNPROFESSIONAL_CONDUCT'];
  /** The approved incident reason codes in force (null: no active version, OD-W5-14). */
  reasons: string[] | null = ['WATER_DAMAGE', 'PERSONAL_INJURY'];
  /** List answers say that more exist. */
  truncated = false;
  readonly requests: Recorded[] = [];
  readonly violations: string[] = [];
  private readonly stored = new Map<string, { fingerprint: string; answer: ApiAnswer }>();
  private counter = 0;

  requestsTo(pattern: RegExp): Recorded[] {
    return this.requests.filter((r) => pattern.test(`${r.method} ${r.path}`));
  }

  find(id: string): StubComplaint | undefined {
    return this.complaints.find((c) => c.complaint_id === id);
  }

  handler = (request: ApiRequestView): ApiAnswer | undefined => {
    const { method, path } = request;
    if (path === '/api/v1/me' || path === '/api/v1/manage/diagnostic-reviews') return undefined;
    const key = request.headers['idempotency-key'];
    this.requests.push({ method, path, query: request.query, key, body: request.body });
    if (!/^Bearer [A-Za-z0-9._-]+$/.test(request.headers.authorization ?? '')) {
      this.violations.push(`${method} ${path}: no bearer credential`);
    }
    if (path === '/api/v1/manage/customer-concerns' && method === 'GET') {
      return this.problemPage(request.query);
    }
    if (
      !path.startsWith('/api/v1/manage/complaints') &&
      !path.startsWith('/api/v1/manage/incidents')
    ) {
      this.violations.push(`${method} ${path}: not a complaint or incident route`);
      return undefined;
    }
    if (this.complaintsRefused !== undefined && path === '/api/v1/manage/complaints') {
      return this.complaintsRefused;
    }
    return method === 'GET' ? this.read(request) : this.write(request, key);
  };

  private problemPage(query: Readonly<Record<string, string>>): ApiAnswer {
    if (this.problemsRefused !== undefined) return this.problemsRefused;
    const { after, ...rest } = query;
    if (Object.keys(rest).length > 0 || (after !== undefined && !UUID.test(after))) {
      this.violations.push(`customer-concerns: query ${JSON.stringify(query)}`);
      return err(400, 'SERVICE_REQUEST_INVALID');
    }
    const from =
      after === undefined ? 0 : this.problems.findIndex((p) => p.concern_id === after) + 1;
    const page = this.problems.slice(from, from + 2);
    const more = this.problems.length > from + page.length;
    return ok({ concerns: page, next_after: more ? page.at(-1)?.concern_id : null });
  }

  // reads -------------------------------------------------------------------------------------------

  private read(request: ApiRequestView): ApiAnswer | undefined {
    const { path, query } = request;
    const list = /^\/api\/v1\/manage\/(complaints|incidents)$/.exec(path);
    if (list !== null) {
      const wo = query.work_order_id;
      if (Object.keys(query).length !== 1 || wo === undefined || !UUID.test(wo)) {
        this.violations.push(`${path}: query ${JSON.stringify(query)}`);
        return err(400, 'RISK_REQUEST_INVALID');
      }
      const newest = <T extends { opened_at: string; work_order_id: string }>(rows: T[]): T[] =>
        rows
          .filter((r) => r.work_order_id === wo)
          .sort((a, b) => b.opened_at.localeCompare(a.opened_at))
          .slice(0, 50);
      return list[1] === 'complaints'
        ? ok({ complaints: newest(this.complaints), truncated: this.truncated })
        : ok({ incidents: newest(this.incidents), truncated: this.truncated });
    }
    if (Object.keys(query).length > 0) this.violations.push(`${path}: query`);
    const c = /^\/api\/v1\/manage\/complaints\/([^/]+)$/.exec(path);
    if (c !== null) {
      const found = this.find(c[1] ?? '');
      return found === undefined ? err(404, 'COMPLAINT_NOT_FOUND') : ok(found);
    }
    const i = /^\/api\/v1\/manage\/incidents\/([^/]+)$/.exec(path);
    if (i !== null) {
      const found = this.incidents.find((x) => x.incident_id === i[1]);
      return found === undefined ? err(404, 'INCIDENT_NOT_FOUND') : ok(found);
    }
    return undefined;
  }

  // writes ------------------------------------------------------------------------------------------

  private write(request: ApiRequestView, key: string | undefined): ApiAnswer | undefined {
    if (request.path === '/api/v1/manage/complaints') {
      return this.command('complaint', request, key, () => this.openComplaint(request.body));
    }
    if (request.path === '/api/v1/manage/incidents') {
      return this.command('incident', request, key, () => this.openIncident(request.body));
    }
    const m =
      /^\/api\/v1\/manage\/complaints\/([0-9a-f-]{36})\/(triage|investigate|propose-resolution|resolve|close)$/.exec(
        request.path,
      );
    if (m === null) return undefined;
    return this.command('step', request, key, () =>
      this.step(m[1] ?? '', m[2] ?? '', request.body),
    );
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
    if (fields.join(',') !== [...(BODY_FIELDS[name] ?? [])].join(',')) {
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

  private openComplaint(rawBody: unknown): ApiAnswer {
    const body = rawBody as Record<string, unknown>;
    const wo = typeof body.work_order_id === 'string' ? body.work_order_id : '';
    const code = typeof body.category_code === 'string' ? body.category_code : '';
    if (!UUID.test(wo) || !SUBJECTS.includes(String(body.subject_kind)) || !CODE.test(code)) {
      return err(400, 'RISK_REQUEST_INVALID');
    }
    if (!this.workOrders.has(wo)) return err(404, 'COMPLAINT_WORK_ORDER_UNKNOWN');
    if (this.categories === null) return err(409, 'COMPLAINT_CATEGORIES_NOT_APPROVED');
    if (!this.categories.includes(code)) return err(422, 'COMPLAINT_CATEGORY_NOT_LISTED');
    this.counter += 1;
    const now = new Date().toISOString();
    const c = stubComplaint(50 + this.counter, {
      work_order_id: wo,
      subject_kind: body.subject_kind as StubComplaint['subject_kind'],
      category_code: code,
      opened_at: now,
      updated_at: now,
    });
    this.complaints.push(c);
    return ok(c, 201);
  }

  private openIncident(rawBody: unknown): ApiAnswer {
    const body = rawBody as Record<string, unknown>;
    const wo = typeof body.work_order_id === 'string' ? body.work_order_id : '';
    const code = typeof body.reason_code === 'string' ? body.reason_code : '';
    const at = typeof body.occurred_at === 'string' ? body.occurred_at : '';
    if (!UUID.test(wo) || !CODE.test(code) || !INSTANT.test(at)) {
      return err(400, 'RISK_REQUEST_INVALID');
    }
    if (Date.parse(at) > Date.now()) return err(422, 'INCIDENT_OCCURRED_AT_INVALID');
    if (!this.workOrders.has(wo)) return err(404, 'INCIDENT_WORK_ORDER_UNKNOWN');
    if (this.reasons === null) return err(409, 'INCIDENT_REASONS_NOT_APPROVED');
    if (!this.reasons.includes(code)) return err(422, 'INCIDENT_REASON_NOT_LISTED');
    this.counter += 1;
    const incident = stubIncident(50 + this.counter, {
      work_order_id: wo,
      reason_code: code,
      occurred_at: at,
      opened_at: new Date().toISOString(),
    });
    this.incidents.push(incident);
    return ok(incident, 201);
  }

  private step(id: string, name: string, rawBody: unknown): ApiAnswer {
    const body = rawBody as Record<string, unknown>;
    const c = this.find(id);
    if (c === undefined) return err(404, 'COMPLAINT_NOT_FOUND');
    if (body.expected_version !== c.version) return err(409, 'VERSION_CONFLICT');
    const step = STEPS[name];
    if (step?.from !== c.status) {
      return err(409, 'COMPLAINT_TRANSITION_INVALID');
    }
    c.status = step.to;
    c.version += 1;
    c.updated_at = new Date().toISOString();
    return ok(c);
  }
}
