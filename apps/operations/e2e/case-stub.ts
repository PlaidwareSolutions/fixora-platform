import type { ApiAnswer, ApiRequestView, MeAnswer, StubStreamConnection } from './fixtures';

/**
 * A real-shaped stand-in for the Operations case routes and the staff read the case workspace calls
 * (FIX-OPSW-010). It keeps one case's state and answers with the contract's envelopes and codes, and
 * applies the case machine's rows the screen depends on (`case-machine.ts`): assign or reassign,
 * escalate, note, resolve only when taken, close only RESOLVED; every command checks the version and
 * is idempotent by key. It checks what it is sent: the bearer, the `Idempotency-Key`, the closed body
 * fields of each command, the staff read's query; anything else is recorded as a violation a test
 * asserts is empty. It proves this app against the contract; it does not prove the server.
 */

export const AGENT_ID = '11111111-1111-4111-8111-111111111111';
export const OTHER_ID = '22222222-2222-4222-8222-222222222222';
export const ADMIN_ID = '33333333-3333-4333-8333-333333333333';
const NIL = '00000000-0000-4000-8000-000000000000';

export const CASE_ID = '00000801-0000-4000-8000-000000000000';
export const QUEUE_ID = '00000700-0000-4000-8000-000000000000';
export const SUBJECT_ID = '00000301-0000-4000-8000-000000000000';

const AGENT_PERMISSIONS = [
  'diagnostic.review.read',
  'ops-queue.read',
  'ops-case.read',
  'ops-case.assign',
  'ops-case.escalate',
  'ops-case.note.add',
  'ops-case.resolve',
  'ops-case.close',
  'user.read',
  'ops-manual-action.propose',
  'ops-manual-action.authorize',
  'ops-manual-action.execute',
  'dispatch.assign',
  'credential.reject',
];

const meOf = (userId: string, permissions: readonly string[]): MeAnswer => ({
  status: 200,
  body: {
    data: {
      registered: true,
      user_id: userId,
      account_status: 'ACTIVE',
      version: 1,
      households: [],
      permissions,
    },
    meta: {},
  },
});

export const CASE_AGENT_ME: MeAnswer = meOf(AGENT_ID, AGENT_PERMISSIONS);

/** An administrator: the agent's keys and the audit read (OD-W8-08 A). */
export const CASE_ADMIN_ME: MeAnswer = meOf(ADMIN_ID, [...AGENT_PERMISSIONS, 'audit-event.read']);

const ESCALATION_REASONS = [
  'SAFETY_CONCERN',
  'CUSTOMER_COMPLAINT',
  'PAYMENT_ISSUE',
  'TECHNICAL_FAULT',
  'POLICY_QUESTION',
  'DEADLINE_AT_RISK',
  'NEEDS_ADMINISTRATOR',
];
const WORKING = [
  'OPEN',
  'ASSIGNED',
  'IN_PROGRESS',
  'WAITING_EXTERNAL',
  'WAITING_CUSTOMER',
  'ESCALATED',
];

const err = (status: number, code: string): ApiAnswer => ({
  status,
  body: {
    error: { code, message: 'SERVER PROSE THAT MUST NOT BE SHOWN', retryable: false, details: {} },
  },
});
const ok = (data: unknown): ApiAnswer => ({
  status: 200,
  body: { data, meta: { request_id: NIL, correlation_id: NIL } },
});

interface Recorded {
  readonly method: string;
  readonly path: string;
  readonly query: Readonly<Record<string, string>>;
  readonly key: string | undefined;
  readonly body: unknown;
}

interface Assignment {
  id: string;
  assignee_user_id: string;
  assigned_by_user_id: string;
  assigned_at: string;
  ended_at: string | null;
}

const BODY_FIELDS: Readonly<Record<string, readonly string[]>> = {
  assignment: ['assignee_user_id', 'expected_version'],
  escalations: ['expected_version', 'reason_code'],
  notes: ['body_text', 'expected_version'],
  resolution: ['expected_version'],
  closure: ['expected_version'],
  'manual-actions': ['action_kind', 'expected_version', 'reason_code', 'target_id', 'target_type'],
  authorization: ['expected_version'],
  execution: ['expected_version'],
};

export interface StubAction {
  id: string;
  action_kind: string;
  target_type: string;
  target_id: string;
  reason_code: string;
  recorded_input: Record<string, unknown>;
  state: string;
  proposed_by_user_id: string;
  proposed_at: string;
  authorized_by_user_id: string | null;
  authorized_at: string | null;
  execution_started_at: string | null;
  outcome_code: string | null;
  finished_at: string | null;
  version: number;
}

const staffUser = (id: string, role: string) => ({
  user_id: id,
  status: 'ACTIVE',
  status_changed_at: '2026-11-01T00:00:00.000Z',
  created_at: '2026-11-01T00:00:00.000Z',
  erased: false,
  version: 1,
  role_assignments: [
    {
      role_assignment_id: NIL,
      role_key: role,
      role_kind: 'staff',
      scope: { type: 'platform' },
      assigned_at: '2026-11-01T00:00:00.000Z',
    },
  ],
});

export interface StubTimelineEntry {
  entry_id: string;
  event_id: string;
  event_type: string;
  event_version: number;
  producer: string;
  subject_type: string;
  subject_id: string;
  occurred_at: string;
}

export interface StubAuditRow {
  audit_id: string;
  actor_type: 'user' | 'system' | 'anonymous' | null;
  actor_id: string | null;
  action: string | null;
  resource_type: string | null;
  resource_id: string | null;
  request_id: string | null;
  correlation_id: string | null;
  occurred_at: string;
  reason_recorded: boolean;
  before_recorded: boolean;
  after_recorded: boolean;
  withheld: string[];
}

/** An audit row of the stub (FIX-OPSW-012), about `resourceType` and `resourceId`. */
export const auditRow = (
  n: number,
  resourceType: string,
  resourceId: string,
  action: string,
  over: Partial<StubAuditRow> = {},
): StubAuditRow => ({
  audit_id: `00000${String(400 + n).padStart(3, '0')}-0000-4000-8000-000000000000`,
  actor_type: 'user',
  actor_id: ADMIN_ID,
  action,
  resource_type: resourceType,
  resource_id: resourceId,
  request_id: NIL,
  correlation_id: NIL,
  occurred_at: `2026-12-01T07:${String(n % 60).padStart(2, '0')}:00.000Z`,
  reason_recorded: false,
  before_recorded: true,
  after_recorded: true,
  withheld: [],
  ...over,
});

/** A timeline entry about the stub case's subject. */
export const timelineEntry = (
  n: number,
  eventType: string,
  producer: string,
): StubTimelineEntry => ({
  entry_id: `00000${String(500 + n).padStart(3, '0')}-0000-4000-8000-000000000000`,
  event_id: `00000${String(600 + n).padStart(3, '0')}-0000-4000-8000-000000000000`,
  event_type: eventType,
  event_version: 1,
  producer,
  subject_type: 'SERVICE_REQUEST',
  subject_id: SUBJECT_ID,
  occurred_at: `2026-12-01T08:${String(n % 60).padStart(2, '0')}:00.000Z`,
});

export const CASE_SUBJECT_ID = '00000301-0000-4000-8000-000000000000';

/** The kinds that record an input (FIX-OPS-006 D-2), with the one field each takes. */
const INPUT_OF: Readonly<Record<string, string>> = {
  DISPATCH_ASSIGN: 'assignee_technician_id',
  CREDENTIAL_VERIFY: 'credential_version',
  CREDENTIAL_REJECT: 'credential_version',
};

export class CaseStub {
  /** What the case is about; a credential case is about a technician. */
  caseKind = 'DISPATCH';
  subjectType = 'SERVICE_REQUEST';
  state = 'OPEN';
  version = 1;
  assignments: Assignment[] = [];
  escalations: {
    id: string;
    escalated_by_user_id: string;
    reason_code: string;
    escalated_at: string;
  }[] = [];
  notes: { id: string; author_user_id: string; body_text: string; written_at: string }[] = [];
  actions: StubAction[] = [];
  /** How the owning domain answers an execution, applied at the next read; `null`: not known yet. */
  executionOutcome: { state: 'SUCCEEDED' | 'REJECTED' | 'FAILED'; code: string } | null = {
    state: 'SUCCEEDED',
    code: 'APPLIED',
  };
  /** The proposer may not authorize (a second-person kind, OD-W8-04 B). */
  secondPersonRequired = false;
  /** The power action's sign-in is older than 15 minutes (OD-W8-24 A). */
  signInStale = false;
  /** The projection's entries for the case's subject, oldest first (FIX-OPSW-004). */
  timeline: StubTimelineEntry[] = [];
  /** The page size the stub answers with; the screen asks for 50 (the server's limit). */
  timelinePageSize = 50;
  /** The server's measure of the case's age (FIX-OPSW-013); a test moves it between reads. */
  ageSeconds = 12_610;
  measuredAt = '2026-12-01T12:30:10.000Z';
  /** The platform audit rows, newest first (FIX-OPSW-012); the read answers those of one resource. */
  audit: StubAuditRow[] = [];
  auditPageSize = 50;
  /** The caller holds `audit-event.read` (an administrator); otherwise the audit read is refused. */
  auditAllowed = true;
  readonly requests: Recorded[] = [];
  readonly violations: string[] = [];
  failNext: { match: RegExp; answer: ApiAnswer } | undefined;
  /** Another person changes the case the moment before the next command lands (a lost race). */
  changedByOtherFirst = false;
  private readonly stored = new Map<string, { fingerprint: string; answer: ApiAnswer }>();
  private counter = 0;
  /** FIX-OPSW-014: whether this server has the case stream; off, `/events` is 404 (plan D-2). */
  streams = false;
  readonly openStreams: StubStreamConnection[] = [];

  /** The server says the case changed, and nothing more. */
  notifyCase(): void {
    for (const connection of this.openStreams) {
      connection.write(
        `event: changed\ndata: ${JSON.stringify({ resource: { type: 'ops-case', id: CASE_ID }, version: this.version })}\n\n`,
      );
    }
  }

  /** Another person adds a note: the case changes on the server, and its stream says so. */
  noteByOther(text: string): void {
    this.counter += 1;
    this.notes.push({
      id: this.next(),
      author_user_id: OTHER_ID,
      body_text: text,
      written_at: this.at(),
    });
    this.version += 1;
    this.notifyCase();
  }

  requestsTo(pattern: RegExp): Recorded[] {
    return this.requests.filter((r) => pattern.test(`${r.method} ${r.path}`));
  }

  current(): Assignment | undefined {
    return this.assignments.find((a) => a.ended_at === null);
  }

  handler = (request: ApiRequestView): ApiAnswer | undefined => {
    const { method, path } = request;
    if (path === '/api/v1/me' || path === '/api/v1/manage/diagnostic-reviews') return undefined;
    const key = request.headers['idempotency-key'];
    this.requests.push({ method, path, query: request.query, key, body: request.body });
    if (!/^Bearer [A-Za-z0-9._-]+$/.test(request.headers.authorization ?? '')) {
      this.violations.push(`${method} ${path}: no bearer credential`);
    }
    if (this.failNext?.match.test(path) === true) {
      const { answer } = this.failNext;
      this.failNext = undefined;
      return answer;
    }
    return method === 'GET' ? this.read(request) : this.write(request, key);
  };

  private next(): string {
    this.counter += 1;
    return `00000${String(900 + this.counter).padStart(3, '0')}-0000-4000-8000-000000000000`;
  }

  private at(): string {
    return `2026-12-01T10:${String(this.counter).padStart(2, '0')}:00.000Z`;
  }

  private summary() {
    return {
      id: CASE_ID,
      case_kind: this.caseKind,
      subject_type: this.subjectType,
      subject_id: CASE_SUBJECT_ID,
      ops_queue_id: QUEUE_ID,
      state: this.state,
      state_changed_at: '2026-12-01T09:00:00.000Z',
      opened_at: '2026-12-01T09:00:00.000Z',
      version: this.version,
    };
  }

  private read(request: ApiRequestView): ApiAnswer | undefined {
    const { path, query } = request;
    if (path === `/api/v1/manage/ops/cases/${CASE_ID}/manual-actions`) {
      for (const a of this.actions) {
        if (a.state === 'EXECUTING' && this.executionOutcome !== null) {
          a.state = this.executionOutcome.state;
          a.outcome_code = this.executionOutcome.code;
          a.finished_at = this.at();
          a.version += 1;
        }
      }
      return ok({ case_id: CASE_ID, manual_actions: this.actions });
    }
    if (path === `/api/v1/manage/ops/cases/${CASE_ID}/sla-status`) {
      if (Object.keys(query).length > 0) this.violations.push(`${path}: query`);
      return ok({
        case_id: CASE_ID,
        state: this.state,
        opened_at: '2026-12-01T09:00:00.000Z',
        measured_at: this.measuredAt,
        age_seconds: this.ageSeconds,
      });
    }
    if (path === '/api/v1/manage/audit') {
      const keys = Object.keys(query).sort().join(',');
      if (keys !== 'resource_id,resource_type' && keys !== 'after,resource_id,resource_type') {
        this.violations.push(`${path}: query ${JSON.stringify(query)}`);
      }
      if (!this.auditAllowed) return err(403, 'FORBIDDEN');
      const rows = this.audit.filter(
        (r) => r.resource_type === query.resource_type && r.resource_id === query.resource_id,
      );
      const from =
        typeof query.after === 'string' ? rows.findIndex((r) => r.audit_id === query.after) + 1 : 0;
      const page = rows.slice(from, from + this.auditPageSize);
      const more = from + page.length < rows.length;
      return ok({ audit_events: page, next_after: more ? (page.at(-1)?.audit_id ?? null) : null });
    }
    if (path === `/api/v1/manage/ops/cases/${CASE_ID}/timeline`) {
      const keys = Object.keys(query).sort();
      if (query.limit !== '50' || keys.some((k) => k !== 'after' && k !== 'limit')) {
        this.violations.push(`${path}: query ${JSON.stringify(query)}`);
      }
      const after = typeof query.after === 'string' ? query.after : undefined;
      const from =
        after === undefined ? 0 : this.timeline.findIndex((e) => e.entry_id === after) + 1;
      if (after !== undefined && from === 0) this.violations.push(`${path}: unknown cursor`);
      const entries = this.timeline.slice(from, from + this.timelinePageSize);
      const more = from + entries.length < this.timeline.length;
      return ok({
        case_id: CASE_ID,
        subject_type: 'SERVICE_REQUEST',
        subject_id: SUBJECT_ID,
        entries,
        next_after: more ? (entries.at(-1)?.entry_id ?? null) : null,
      });
    }
    if (path === `/api/v1/manage/ops/cases/${CASE_ID}`) {
      return ok({
        case: this.summary(),
        current_assignment: this.current() ?? null,
        assignments: this.assignments,
        escalations: this.escalations,
        notes: this.notes,
      });
    }
    // a stream this stub does not serve (the queue's): as the real router without the route
    if (path.endsWith('/events') && path !== `/api/v1/manage/ops/cases/${CASE_ID}/events`) {
      return err(404, 'API_ROUTE_NOT_FOUND');
    }
    if (path === `/api/v1/manage/ops/cases/${CASE_ID}/events`) {
      if (!this.streams) return err(404, 'API_ROUTE_NOT_FOUND'); // as the real router
      if (request.headers.accept !== 'text/event-stream') {
        this.violations.push(`${path}: accept ${String(request.headers.accept)}`);
      }
      return {
        status: 200,
        body: undefined,
        stream: (connection) => {
          this.openStreams.push(connection);
          connection.write(
            `event: sync\ndata: ${JSON.stringify({ resource: { type: 'ops-case', id: CASE_ID } })}\n\n`,
          );
        },
      };
    }
    if (path.startsWith('/api/v1/manage/ops/cases/')) return err(404, 'OPERATIONS_CASE_NOT_FOUND');
    if (path === '/api/v1/manage/users') {
      const keys = Object.keys(query).sort().join(',');
      if (keys !== 'role_key,status' || query.status !== 'ACTIVE') {
        this.violations.push(`${path}: query ${JSON.stringify(query)}`);
      }
      if (query.role_key === 'ops_agent') {
        return ok({
          users: [staffUser(AGENT_ID, 'ops_agent'), staffUser(OTHER_ID, 'ops_agent')],
          next_after: null,
        });
      }
      if (query.role_key === 'platform_admin') {
        return ok({ users: [staffUser(ADMIN_ID, 'platform_admin')], next_after: null });
      }
      this.violations.push(`${path}: role_key ${String(query.role_key)}`);
      return ok({ users: [], next_after: null });
    }
    return err(404, 'NOT_FOUND');
  }

  private write(request: ApiRequestView, key: string | undefined): ApiAnswer {
    const { method, path, body } = request;
    if (key === undefined) this.violations.push(`${method} ${path}: no Idempotency-Key`);
    const action = /^\/api\/v1\/manage\/ops\/manual-actions\/([0-9a-f-]{36})\/([a-z]+)$/.exec(path);
    const m = /^\/api\/v1\/manage\/ops\/cases\/([0-9a-f-]{36})\/([a-z-]+)$/.exec(path) ?? action;
    const command = m?.[2] ?? '';
    if (m === null) this.violations.push(`${method} ${path}: not an Operations case route`);
    const record = (body ?? {}) as Record<string, unknown>;
    // a proposal may carry `input` (FIX-OPS-006); its shape is checked with the kind below
    const fields = Object.keys(record)
      .filter((f) => !(command === 'manual-actions' && f === 'input'))
      .sort();
    if (JSON.stringify(fields) !== JSON.stringify(BODY_FIELDS[command] ?? [])) {
      this.violations.push(`${method} ${path}: body fields ${JSON.stringify(fields)}`);
    }
    const fingerprint = `${path}:${JSON.stringify(record)}`;
    const replay = key === undefined ? undefined : this.stored.get(key);
    if (replay !== undefined) {
      return replay.fingerprint === fingerprint
        ? { ...replay.answer, headers: { 'idempotency-replayed': 'true' } }
        : err(409, 'IDEMPOTENCY_KEY_REUSED');
    }
    if (action !== null) {
      const answer = this.step(action[1] ?? '', command, record);
      if (key !== undefined && answer.status < 300) this.stored.set(key, { fingerprint, answer });
      return answer;
    }
    if (m?.[1] !== CASE_ID) return err(404, 'OPERATIONS_CASE_NOT_FOUND');
    if (this.changedByOtherFirst) {
      this.changedByOtherFirst = false;
      this.notes.push({
        id: this.next(),
        author_user_id: OTHER_ID,
        body_text: 'Written by someone else first.',
        written_at: this.at(),
      });
      this.version += 1;
    }
    const answer = this.apply(command, record);
    if (key !== undefined && answer.status < 300) this.stored.set(key, { fingerprint, answer });
    return answer;
  }

  private step(id: string, command: string, record: Record<string, unknown>): ApiAnswer {
    const found = this.actions.find((a) => a.id === id);
    if (found === undefined) return err(404, 'OPERATIONS_MANUAL_ACTION_NOT_FOUND');
    if (record.expected_version !== found.version) return err(409, 'VERSION_CONFLICT');
    const answer = (status: number): ApiAnswer => ({
      status,
      body: {
        data: { manual_action: found, case: this.summary() },
        meta: { request_id: NIL, correlation_id: NIL },
      },
    });
    // the machine's requireCaseOpen (review M-1): no step on a case that is not open
    if (!WORKING.includes(this.state)) return err(409, 'OPERATIONS_MANUAL_ACTION_CASE_NOT_OPEN');
    if (command === 'authorization') {
      if (found.state !== 'PROPOSED') return err(409, 'OPERATIONS_MANUAL_ACTION_MOVE_NOT_ALLOWED');
      if (this.secondPersonRequired && found.proposed_by_user_id === AGENT_ID) {
        return err(403, 'OPERATIONS_SECOND_PERSON_REQUIRED');
      }
      found.state = 'AUTHORIZED';
      found.authorized_by_user_id = AGENT_ID;
      found.authorized_at = this.at();
      found.version += 1;
      return answer(200);
    }
    if (command === 'execution') {
      if (this.signInStale) return err(403, 'AUTH_RECENT_SIGN_IN_REQUIRED');
      if (found.state !== 'AUTHORIZED')
        return err(409, 'OPERATIONS_MANUAL_ACTION_MOVE_NOT_ALLOWED');
      found.state = 'EXECUTING';
      found.execution_started_at = this.at();
      found.version += 1;
      return answer(202);
    }
    return err(404, 'NOT_FOUND');
  }

  private apply(command: string, record: Record<string, unknown>): ApiAnswer {
    if (record.expected_version !== this.version) return err(409, 'VERSION_CONFLICT');
    const moved = (data: Record<string, string>): ApiAnswer => {
      this.version += 1;
      return ok({ case: this.summary(), ...data });
    };
    switch (command) {
      case 'assignment': {
        const assignee = String(record.assignee_user_id);
        const held = this.current();
        if (held?.assignee_user_id === assignee)
          return err(409, 'OPERATIONS_CASE_ALREADY_ASSIGNED');
        if (!WORKING.includes(this.state)) return err(409, 'OPERATIONS_CASE_MOVE_NOT_ALLOWED');
        if (held !== undefined) held.ended_at = this.at();
        const id = this.next();
        this.assignments.push({
          id,
          assignee_user_id: assignee,
          assigned_by_user_id: AGENT_ID,
          assigned_at: this.at(),
          ended_at: null,
        });
        if (this.state === 'OPEN') this.state = 'ASSIGNED';
        return moved({ assignment_id: id });
      }
      case 'escalations': {
        const reason = String(record.reason_code);
        if (!ESCALATION_REASONS.includes(reason)) {
          return err(422, 'OPERATIONS_ESCALATION_REASON_UNKNOWN');
        }
        if (!WORKING.includes(this.state) || this.state === 'ESCALATED') {
          return err(409, 'OPERATIONS_CASE_MOVE_NOT_ALLOWED');
        }
        const id = this.next();
        this.escalations.push({
          id,
          escalated_by_user_id: AGENT_ID,
          reason_code: reason,
          escalated_at: this.at(),
        });
        this.state = 'ESCALATED';
        return moved({ escalation_id: id });
      }
      case 'notes': {
        const text = String(record.body_text);
        if (text.trim().length === 0 || text.length > 4000) {
          this.violations.push('note: blank or too long');
          return err(400, 'OPERATIONS_REQUEST_INVALID');
        }
        if (this.state === 'CLOSED') return err(409, 'OPERATIONS_CASE_MOVE_NOT_ALLOWED');
        const id = this.next();
        this.notes.push({ id, author_user_id: AGENT_ID, body_text: text, written_at: this.at() });
        return moved({ note_id: id });
      }
      case 'resolution': {
        if (!WORKING.includes(this.state) || this.state === 'OPEN') {
          return err(409, 'OPERATIONS_CASE_MOVE_NOT_ALLOWED');
        }
        if (this.current() === undefined) return err(409, 'OPERATIONS_CASE_NOT_TAKEN');
        this.state = 'RESOLVED';
        return moved({});
      }
      case 'manual-actions': {
        if (!WORKING.includes(this.state))
          return err(409, 'OPERATIONS_MANUAL_ACTION_CASE_NOT_OPEN');
        // a kind on the case's own record type names the case's subject, never another record
        if (record.target_type === this.subjectType && record.target_id !== CASE_SUBJECT_ID) {
          this.violations.push(`propose: target ${String(record.target_id)}`);
        }
        const wanted = INPUT_OF[String(record.action_kind)];
        const input = (record.input ?? {}) as Record<string, unknown>;
        const sent = Object.keys(input);
        if (JSON.stringify(sent) !== JSON.stringify(wanted === undefined ? [] : [wanted])) {
          // the server refuses any other shape and writes nothing
          return err(400, 'OPERATIONS_REQUEST_INVALID');
        }
        // each value of its type, as the server checks it: a lower-case uuid, or an integer from 1
        const value = wanted === undefined ? undefined : input[wanted];
        const typed =
          wanted === undefined ||
          (wanted.endsWith('_version')
            ? typeof value === 'number' && Number.isSafeInteger(value) && value >= 1
            : typeof value === 'string' &&
              /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(value));
        if (!typed) return err(400, 'OPERATIONS_REQUEST_INVALID');
        if ('input' in record && wanted === undefined) {
          this.violations.push('propose: input sent for a kind that takes none');
        }
        const id = this.next();
        this.actions.push({
          id,
          action_kind: String(record.action_kind),
          target_type: String(record.target_type),
          target_id: String(record.target_id),
          reason_code: String(record.reason_code),
          recorded_input: input,
          state: 'PROPOSED',
          proposed_by_user_id: AGENT_ID,
          proposed_at: this.at(),
          authorized_by_user_id: null,
          authorized_at: null,
          execution_started_at: null,
          outcome_code: null,
          finished_at: null,
          version: 1,
        });
        this.version += 1;
        const created = this.actions.at(-1);
        return {
          status: 201,
          body: {
            data: { manual_action: created, case: this.summary() },
            meta: { request_id: NIL, correlation_id: NIL },
          },
        };
      }
      case 'closure': {
        if (this.state !== 'RESOLVED') return err(409, 'OPERATIONS_CASE_MOVE_NOT_ALLOWED');
        this.state = 'CLOSED';
        return moved({});
      }
      default:
        return err(404, 'NOT_FOUND');
    }
  }
}
