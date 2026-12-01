import type { ApiAnswer, ApiRequestView, MeAnswer } from './fixtures';
import { ADMIN_ME, ME_ID, type Recorded } from './geography-stub';

/**
 * A real-shaped stand-in for the Platform staff routes the audit history calls (FIX-MGMT-013 D-9).
 * It answers with the contract's envelopes and codes and applies the server's rules the screen
 * depends on: the list's closed query (`PLATFORM_RECORD_QUERY_INVALID` with `fields`: an unknown
 * parameter, an actor or cursor that is not a uuid, an id without its type, an inverted window), the
 * newest-first keyset page, an area as a resource type alone; the reveal's permission
 * (`AUTH_FORBIDDEN` without `audit-event.reveal`), the power-action rule
 * (`AUTH_RECENT_SIGN_IN_REQUIRED` while `recentSignIn` is false), the reason
 * (`PLATFORM_RECORD_REASON_REQUIRED`), an unknown row (`PLATFORM_RECORD_NOT_FOUND`), and one audit row
 * per list read and per reveal, which names the reason and the fields shown but never their text. It
 * checks the bearer, no key on either call and the closed body; anything else is a violation a test
 * asserts is empty. Rule R-1: stubs only.
 */

const NIL = '00000000-0000-4000-8000-000000000000';

export const OTHER_ADMIN = '11111111-1111-4111-8111-11111111111b';
export const SUBJECT = '80000000-0000-4000-8000-000000000001';
export const ROLE_ROW = '90000000-0000-4000-8000-000000000001';
export const POLICY_ROW = '90000000-0000-4000-8000-000000000002';
export const BARE_ROW = '90000000-0000-4000-8000-000000000003';
export const SYSTEM_ROW = '90000000-0000-4000-8000-000000000004';
/** Free text a stored reason and summaries hold: shown only after a reveal. */
export const SECRET_REASON = 'Customer phoned from +1 512 555 0100 about the suspension';
export const SECRET_SUMMARY = 'jane.doe@example.test';

const READ_KEYS = ['policy-version.read', 'audit-event.read'];

const data = (ADMIN_ME.body as { data: Record<string, unknown> }).data;

const meWith = (permissions: readonly string[]): MeAnswer => ({
  status: 200,
  body: { data: { ...data, user_id: ME_ID, permissions }, meta: {} },
});

/** An administrator: reads the history and reveals entries. */
export const AUDIT_ME = meWith([...READ_KEYS, 'audit-event.reveal']);
/** Reads the history, holds no reveal. */
export const AUDIT_READER_ME = meWith(READ_KEYS);
/** Admitted to the shell without `audit-event.read`. */
export const NO_AUDIT_ME = meWith(['policy-version.read']);

interface StubRow {
  audit_id: string;
  actor_type: string;
  actor_id: string;
  action: string;
  resource_type: string | null;
  resource_id: string | null;
  occurred_at: string;
  reason: string | null;
  before_summary: unknown;
  after_summary: unknown;
  /** Stored identifiers the read's field rules withhold (a non-uuid id). */
  withheld?: string[];
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const TYPE = /^[a-z][a-z0-9_-]{0,63}$/;
const CONTROL = /\p{Cc}/u;
const QUERY = new Set([
  'resource_type',
  'resource_id',
  'actor_id',
  'action',
  'occurred_from',
  'occurred_before',
  'after',
]);

const err = (status: number, code: string, details: Record<string, unknown> = {}): ApiAnswer => ({
  status,
  body: {
    error: { code, message: 'SERVER PROSE THAT MUST NOT BE SHOWN', retryable: false, details },
  },
});
const ok = (payload: unknown, status = 200): ApiAnswer => ({
  status,
  body: { data: payload, meta: { request_id: NIL, correlation_id: NIL } },
});

const at = (minute: number): string => new Date(Date.UTC(2026, 10, 30, 9, minute, 0)).toISOString();

function seed(): StubRow[] {
  const rows: StubRow[] = [
    {
      audit_id: ROLE_ROW,
      actor_type: 'user',
      actor_id: OTHER_ADMIN,
      action: 'identity.user.suspend',
      resource_type: 'user',
      resource_id: SUBJECT,
      occurred_at: at(50),
      reason: SECRET_REASON,
      before_summary: { status: 'ACTIVE', contact: SECRET_SUMMARY },
      after_summary: { status: 'SUSPENDED' },
    },
    {
      audit_id: POLICY_ROW,
      actor_type: 'user',
      actor_id: ME_ID,
      action: 'policy-version.activate',
      resource_type: 'policy_version',
      resource_id: '91000000-0000-4000-8000-000000000001',
      occurred_at: at(40),
      reason: 'Quarterly review',
      before_summary: null,
      after_summary: { state: 'ACTIVE' },
    },
    {
      audit_id: BARE_ROW,
      actor_type: 'user',
      actor_id: OTHER_ADMIN,
      action: 'market.update',
      resource_type: 'market',
      resource_id: '92000000-0000-4000-8000-000000000001',
      occurred_at: at(30),
      reason: null,
      before_summary: null,
      after_summary: null,
    },
    {
      audit_id: SYSTEM_ROW,
      actor_type: 'system',
      actor_id: NIL,
      action: 'risk.queue.sweep',
      resource_type: 'risk_queue',
      resource_id: null,
      occurred_at: at(20),
      reason: null,
      before_summary: null,
      after_summary: null,
      withheld: ['resource_id'],
    },
  ];
  // older bulk entries, so the list pages
  for (let n = 0; n < 6; n += 1) {
    rows.push({
      audit_id: `93000000-0000-4000-8000-${String(n + 1).padStart(12, '0')}`,
      actor_type: 'user',
      actor_id: ME_ID,
      action: 'trade.update',
      resource_type: 'trade',
      resource_id: `94000000-0000-4000-8000-${String(n + 1).padStart(12, '0')}`,
      occurred_at: at(10 - n),
      reason: null,
      before_summary: null,
      after_summary: null,
    });
  }
  return rows;
}

export class AuditStub {
  readonly rows: StubRow[] = seed();
  readonly requests: Recorded[] = [];
  readonly violations: string[] = [];
  /** The query of every list read, as the server received it. */
  readonly queries: Readonly<Record<string, string>>[] = [];
  /** The audit rows the server writes for each read and reveal (OD-W8-08 A). */
  readonly written: { action: string; reason?: string; after: unknown }[] = [];
  /** False: the reveal is refused without a recent sign-in. */
  recentSignIn = true;
  /** The permissions the server holds for the signed-in person (the reveal's own check). */
  permissions: readonly string[] = [...READ_KEYS, 'audit-event.reveal'];
  /** The page size of the list (the server's is 50). */
  pageSize = 50;
  private revealCount = 0;

  requestsTo(pattern: RegExp): Recorded[] {
    return this.requests.filter((r) => pattern.test(`${r.method} ${r.path}`));
  }

  private view(row: StubRow) {
    return {
      audit_id: row.audit_id,
      actor_type: row.actor_type,
      actor_id: row.actor_type === 'system' ? null : row.actor_id,
      action: row.action,
      resource_type: row.resource_type,
      resource_id: row.resource_id,
      request_id: null,
      correlation_id: null,
      occurred_at: row.occurred_at,
      reason_recorded: row.reason !== null,
      before_recorded: row.before_summary !== null,
      after_recorded: row.after_summary !== null,
      withheld: row.withheld ?? [],
    };
  }

  handler = (request: ApiRequestView): ApiAnswer | undefined => {
    const { method, path, query } = request;
    if (path === '/api/v1/me' || path === '/api/v1/manage/policies') return undefined;
    const key = request.headers['idempotency-key'];
    this.requests.push({ method, path, key, body: request.body });
    if (!/^Bearer [A-Za-z0-9._-]+$/.test(request.headers.authorization ?? '')) {
      this.violations.push(`${method} ${path}: no bearer credential`);
    }
    if (key !== undefined) this.violations.push(`${method} ${path}: a key on a read`);
    if (method === 'GET' && path === '/api/v1/manage/audit') {
      this.queries.push({ ...query });
      return this.list(query);
    }
    const reveal = /^\/api\/v1\/manage\/audit\/([^/]+)\/reveal$/.exec(path);
    if (method === 'POST' && reveal !== null) return this.reveal(reveal[1] ?? '', request.body);
    this.violations.push(`${method} ${path}: not a route of this screen`);
    return err(404, 'API_ROUTE_NOT_FOUND');
  };

  private list(query: Readonly<Record<string, string>>): ApiAnswer {
    const bad: string[] = [];
    for (const name of Object.keys(query)) if (!QUERY.has(name)) bad.push('query');
    const type = query.resource_type;
    const id = query.resource_id;
    const actor = query.actor_id;
    const after = query.after;
    if (type !== undefined && !TYPE.test(type)) bad.push('resource_type');
    if (id !== undefined && (!UUID.test(id) || type === undefined)) {
      bad.push('resource_type', 'resource_id');
    }
    if (actor !== undefined && !UUID.test(actor)) bad.push('actor_id');
    if (after !== undefined && !UUID.test(after)) bad.push('after');
    const from = query.occurred_from;
    const before = query.occurred_before;
    for (const [name, value] of [
      ['occurred_from', from],
      ['occurred_before', before],
    ] as const) {
      if (value !== undefined && !Number.isFinite(Date.parse(value))) bad.push(name);
    }
    if (from !== undefined && before !== undefined && !(Date.parse(from) < Date.parse(before))) {
      bad.push('occurred_from', 'occurred_before');
    }
    if (bad.length > 0) {
      this.violations.push(`GET /api/v1/manage/audit: refused query ${bad.join(',')}`);
      return err(400, 'PLATFORM_RECORD_QUERY_INVALID', { fields: [...new Set(bad)].sort() });
    }
    let rows = [...this.rows].sort((a, b) =>
      a.occurred_at === b.occurred_at
        ? b.audit_id.localeCompare(a.audit_id)
        : b.occurred_at.localeCompare(a.occurred_at),
    );
    if (type !== undefined) rows = rows.filter((r) => r.resource_type === type);
    if (id !== undefined) rows = rows.filter((r) => r.resource_id === id);
    if (actor !== undefined) rows = rows.filter((r) => r.actor_id === actor);
    if (from !== undefined)
      rows = rows.filter((r) => Date.parse(r.occurred_at) >= Date.parse(from));
    if (before !== undefined) {
      rows = rows.filter((r) => Date.parse(r.occurred_at) < Date.parse(before));
    }
    if (after !== undefined) {
      const index = rows.findIndex((r) => r.audit_id === after);
      rows = index < 0 ? [] : rows.slice(index + 1);
    }
    const page = rows.slice(0, this.pageSize);
    const more = rows.length > this.pageSize;
    this.written.push({ action: 'audit-event.list', after: { returned: page.length, more } });
    return ok({
      audit_events: page.map((row) => this.view(row)),
      next_after: more ? (page.at(-1)?.audit_id ?? null) : null,
    });
  }

  private reveal(auditId: string, body: unknown): ApiAnswer {
    if (!this.permissions.includes('audit-event.reveal')) return err(403, 'AUTH_FORBIDDEN');
    if (!this.recentSignIn) return err(401, 'AUTH_RECENT_SIGN_IN_REQUIRED');
    // the server's order: a malformed id, then the body, then an id that names no row
    if (!UUID.test(auditId)) return err(404, 'PLATFORM_RECORD_NOT_FOUND');
    const fields: string[] = [];
    if (typeof body !== 'object' || body === null || Array.isArray(body)) fields.push('reason');
    const record = (body ?? {}) as Record<string, unknown>;
    for (const name of Object.keys(record)) if (name !== 'reason') fields.push(name);
    const reason = record.reason;
    if (
      typeof reason !== 'string' ||
      reason.trim() === '' ||
      reason.length > 500 ||
      CONTROL.test(reason)
    ) {
      fields.push('reason');
    }
    if (fields.length > 0 || typeof reason !== 'string') {
      this.violations.push(`POST reveal: refused body ${fields.join(',')}`);
      return err(422, 'PLATFORM_RECORD_REASON_REQUIRED', { fields: [...new Set(fields)].sort() });
    }
    const row = this.rows.find((r) => r.audit_id === auditId.toLowerCase());
    if (row === undefined) return err(404, 'PLATFORM_RECORD_NOT_FOUND');
    const shown: string[] = [];
    if (row.reason !== null) shown.push('reason');
    if (row.before_summary !== null) shown.push('before_summary');
    if (row.after_summary !== null) shown.push('after_summary');
    this.written.push({ action: 'audit-event.reveal', reason, after: { revealed: shown } });
    // the reveal's own row is listed like any other (area "audit_event"), without the text shown
    this.rows.push({
      audit_id: `95000000-0000-4000-8000-${String(++this.revealCount).padStart(12, '0')}`,
      actor_type: 'user',
      actor_id: ME_ID,
      action: 'audit-event.reveal',
      resource_type: 'audit_event',
      resource_id: row.audit_id,
      occurred_at: new Date().toISOString(),
      reason,
      before_summary: null,
      after_summary: { revealed: shown },
    });
    return ok({
      audit_id: row.audit_id,
      reason: row.reason,
      before_summary: row.before_summary,
      after_summary: row.after_summary,
    });
  }
}
