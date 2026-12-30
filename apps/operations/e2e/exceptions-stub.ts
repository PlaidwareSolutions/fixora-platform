import type { ApiAnswer, ApiRequestView, MeAnswer } from './fixtures';

/**
 * A real-shaped stand-in for the five service-exception reads (FIX-OPSW-011 Part 2): Service
 * Execution's needs-person records, refused completions, unconfirmed rejection paths and work orders
 * whose assignment ended, and Platform's job failures. Each answers one keyset page from `after` with
 * the contract's envelope. It records every call; any write, an unknown query field or a call to
 * another route is a violation a test asserts is empty. It proves this app against the contract; it
 * does not prove the server.
 */

export const ADMIN_ID = '33333333-3333-4333-8333-333333333333';
const NIL = '00000000-0000-4000-8000-000000000000';
const AT = '2026-12-01T10:00:00.000Z';
export const uuid = (n: number): string =>
  `0000${String(n).padStart(4, '0')}-0000-4000-8000-000000000000`;
export const CASE_ID = uuid(801);

export const meWith = (permissions: readonly string[]): MeAnswer => ({
  status: 200,
  body: {
    data: {
      registered: true,
      user_id: ADMIN_ID,
      account_status: 'ACTIVE',
      version: 1,
      households: [],
      permissions: ['diagnostic.review.read', ...permissions],
    },
    meta: {},
  },
});

const ok = (data: unknown): ApiAnswer => ({
  status: 200,
  body: { data, meta: { request_id: NIL, correlation_id: NIL } },
});
export const err = (status: number, code: string): ApiAnswer => ({
  status,
  body: {
    error: { code, message: 'SERVER PROSE THAT MUST NOT BE SHOWN', retryable: false, details: {} },
  },
});

interface Recorded {
  readonly method: string;
  readonly path: string;
  readonly query: Readonly<Record<string, string>>;
}

const needsPerson = (n: number) => ({
  record_id: uuid(900 + n),
  kind: n % 2 === 0 ? 'CREATION_NEEDS_PERSON' : 'VISIT_NOT_REACHED',
  error_code: n % 2 === 0 ? 'SERVICE_OPEN_WORK_ORDER_EXISTS' : 'VISIT_NOT_REACHED',
  service_request_id: uuid(300 + n),
  work_order_id: n % 2 === 0 ? null : uuid(500 + n),
  work_order_state: n % 2 === 0 ? null : 'SCHEDULED',
  source_event_id: uuid(950 + n),
  recorded_at: AT,
});

export class ExceptionsStub {
  readonly requests: Recorded[] = [];
  readonly violations: string[] = [];
  /** Needs-person records, answered two per page. */
  needsPersonCount = 3;
  /** The close reasons the ended-assignment page states (null: none composed). */
  closeReasons: string[] | null = null;
  failNext: { match: RegExp; answer: ApiAnswer } | undefined;

  requestsTo(pattern: RegExp): Recorded[] {
    return this.requests.filter((r) => pattern.test(`${r.method} ${r.path}`));
  }

  handler = (request: ApiRequestView): ApiAnswer | undefined => {
    const { method, path, query } = request;
    if (path === '/api/v1/me' || path === '/api/v1/manage/diagnostic-reviews') return undefined;
    this.requests.push({ method, path, query });
    if (!/^Bearer [A-Za-z0-9._-]+$/.test(request.headers.authorization ?? '')) {
      this.violations.push(`${method} ${path}: no bearer credential`);
    }
    if (method !== 'GET') {
      this.violations.push(`${method} ${path}: a write`);
      return err(405, 'NOT_ALLOWED');
    }
    if (this.failNext?.match.test(path) === true) {
      const { answer } = this.failNext;
      this.failNext = undefined;
      return answer;
    }
    const allowed = path === '/api/v1/manage/job-failures' ? ['after', 'status'] : ['after'];
    const unknown = Object.keys(query).filter((k) => !allowed.includes(k));
    if (unknown.length > 0) this.violations.push(`${path}: query ${unknown.join(',')}`);
    switch (path) {
      case '/api/v1/manage/needs-person-records':
        return this.needsPerson(query.after);
      case '/api/v1/manage/refused-completions':
        return ok({
          refused_completions: [
            {
              record_id: uuid(960),
              work_order_id: uuid(560),
              service_request_id: uuid(360),
              work_order_version: 4,
              work_order_state: 'IN_PROGRESS',
              refusal_code: 'SERVICE_COMPLETION_CONDITIONS_UNCONFIGURED',
              basis: 'NO_ACTIVE_VERSION',
              policy_decision_id: null,
              attempted_at: AT,
              recorded_at: AT,
            },
          ],
          next_after: null,
        });
      case '/api/v1/manage/unconfirmed-rejection-paths':
        return ok({
          rejection_paths: [
            {
              work_order_id: uuid(570),
              service_request_id: uuid(370),
              scope_change_id: uuid(970),
              choice: 'CANCEL',
              chosen_at: AT,
              work_order_version: 7,
              liveness: 'AWAITING_PERSON',
            },
          ],
          next_after: null,
        });
      case '/api/v1/manage/ended-assignment-work-orders':
        return ok({ work_orders: [], reason_codes: this.closeReasons, next_after: null });
      case '/api/v1/manage/job-failures':
        if (query.status !== 'open') this.violations.push(`${path}: status ${query.status ?? ''}`);
        return ok({
          job_failures: [
            {
              job_failure_id: uuid(980),
              job_type: 'outbox-dispatch',
              job_id: uuid(981),
              entity_type: null,
              entity_id: null,
              last_error_code: 'OUTBOX_DISPATCH_FAILED',
              attempt_count: 5,
              first_failed_at: AT,
              last_failed_at: AT,
              status: 'open',
              resolved_at: null,
              correlation_id: null,
              ops_case_id: CASE_ID,
              withheld: ['entity_type', 'entity_id'],
            },
          ],
          next_after: null,
        });
      default:
        this.violations.push(`${method} ${path}: not a service-exception read`);
        return err(404, 'NOT_FOUND');
    }
  };

  private needsPerson(after: string | undefined): ApiAnswer {
    const all = Array.from({ length: this.needsPersonCount }, (_, i) => needsPerson(i + 1));
    const start = after === undefined ? 0 : all.findIndex((r) => r.record_id === after) + 1;
    const page = all.slice(start, start + 2);
    const more = start + 2 < all.length;
    return ok({ records: page, next_after: more ? (page.at(-1)?.record_id ?? null) : null });
  }
}
