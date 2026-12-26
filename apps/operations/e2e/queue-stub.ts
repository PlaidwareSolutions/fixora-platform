import type { ApiAnswer, ApiRequestView, MeAnswer, StubStreamConnection } from './fixtures';

/**
 * A real-shaped stand-in for the Operations queue routes the queue screens call (FIX-OPSW-002). It
 * keeps state and answers with the contract's envelopes and codes, and applies the server's rules the
 * screens depend on: the counts and "my" count per queue, the page's state, assignee and order filters
 * with "me" taken from the session (never the request), the take's version and the already-assigned
 * refusal, and idempotency. It checks what it is sent: the bearer, the `Idempotency-Key` of the POST,
 * the closed query and body fields; anything else is recorded as a violation a test asserts is empty.
 * It proves this app against the contract; it does not prove the server.
 */

export const AGENT_ID = '11111111-1111-4111-8111-111111111111';
const OTHER_ID = '22222222-2222-4222-8222-222222222222';
const NIL = '00000000-0000-4000-8000-000000000000';

export const QUEUE_AGENT_ME: MeAnswer = {
  status: 200,
  body: {
    data: {
      registered: true,
      user_id: AGENT_ID,
      account_status: 'ACTIVE',
      version: 1,
      households: [],
      permissions: ['diagnostic.review.read', 'ops-queue.read', 'ops-case.read', 'ops-case.assign'],
    },
    meta: {},
  },
};

const uuid = (n: number): string => `${String(n).padStart(8, '0')}-0000-4000-8000-000000000000`;
export const queueId = (n: number): string => uuid(700 + n);
export const caseId = (n: number): string => uuid(800 + n);

export interface StubCase {
  id: string;
  queue: number;
  state: string;
  assignee: string | null;
  opened_at: string;
  version: number;
  /** G-OPS-004-10: what the case is about; a service request unless said. */
  subject_type?: string;
}

export const stubCase = (
  n: number,
  queue: number,
  overrides: Partial<StubCase> = {},
): StubCase => ({
  id: caseId(n),
  queue,
  state: 'OPEN',
  assignee: null,
  opened_at: `2026-11-${String(10 + n).padStart(2, '0')}T09:00:00.000Z`,
  version: 1,
  ...overrides,
});

/** The server's rule: about an incident, neither resolved nor closed (G-OPS-004-10 D-1). */
const openIncident = (c: StubCase): boolean =>
  c.subject_type === 'INCIDENT' && c.state !== 'RESOLVED' && c.state !== 'CLOSED';

const QUEUE_KEYS = ['DISPATCH', 'CREDENTIAL', 'SAFETY'];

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

export class QueueStub {
  cases: StubCase[] = [];
  readonly requests: Recorded[] = [];
  readonly violations: string[] = [];
  failNext: { match: RegExp; answer: ApiAnswer } | undefined;
  private readonly stored = new Map<string, { fingerprint: string; answer: ApiAnswer }>();
  /** A case another person takes the moment before the agent's take lands (a race). */
  takenByOtherFirst: string | undefined;
  /**
   * FIX-OPSW-014: whether this server has the queue stream. Off, the `/events` path is 404, as a
   * server without its stream settings (plan D-2).
   */
  streams = false;
  /** What opening a stream answers instead of the stream, once (a refusal). */
  streamRefusal: ApiAnswer | undefined;
  readonly openStreams: { readonly queue: number; readonly connection: StubStreamConnection }[] =
    [];

  /** Another person changed something in the queue: the server says so, and nothing more. */
  notifyQueue(queue: number, extra: Record<string, unknown> = {}): void {
    for (const open of this.openStreams) {
      if (open.queue !== queue) continue;
      open.connection.write(
        `event: changed\ndata: ${JSON.stringify({ resource: { type: 'ops-queue', id: queueId(queue) }, ...extra })}\n\n`,
      );
    }
  }

  /** The live streams, the ones the client or the stub closed left out. */
  liveStreams(): StubStreamConnection[] {
    return this.openStreams.map((open) => open.connection).filter((c) => !c.closed);
  }

  requestsTo(pattern: RegExp): Recorded[] {
    return this.requests.filter((r) => pattern.test(`${r.method} ${r.path}`));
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

  private summary(c: StubCase) {
    return {
      id: c.id,
      case_kind: QUEUE_KEYS[c.queue] ?? 'DISPATCH',
      subject_type: c.subject_type ?? 'SERVICE_REQUEST',
      subject_id: uuid(300 + Number(c.id.slice(5, 8))),
      ops_queue_id: queueId(c.queue),
      state: c.state,
      state_changed_at: c.opened_at,
      opened_at: c.opened_at,
      version: c.version,
    };
  }

  private open(): StubCase[] {
    return this.cases.filter((c) => c.state !== 'CLOSED');
  }

  private read(request: ApiRequestView): ApiAnswer | undefined {
    const { path, query } = request;
    if (path === '/api/v1/manage/ops/queues') {
      if (Object.keys(query).length > 0) this.violations.push(`${path}: query`);
      return ok({
        queues: QUEUE_KEYS.map((key, index) => {
          const open = this.open().filter((c) => c.queue === index);
          const oldest = open.map((c) => c.opened_at).sort()[0] ?? null;
          const untaken = open
            .filter((c) => openIncident(c) && c.assignee === null)
            .map((c) => c.opened_at)
            .sort();
          return {
            id: queueId(index),
            queue_key: key,
            open_case_count: open.length,
            oldest_opened_at: oldest,
            my_case_count: open.filter((c) => c.assignee === AGENT_ID).length,
            untaken_incident_count: untaken.length,
            newest_untaken_incident_opened_at: untaken.at(-1) ?? null,
          };
        }),
      });
    }
    const events = /^\/api\/v1\/manage\/ops\/queues\/([0-9a-f-]{36})\/events$/.exec(path);
    if (events !== null) {
      if (!this.streams) return err(404, 'API_ROUTE_NOT_FOUND'); // as the real router
      if (request.headers.accept !== 'text/event-stream') {
        this.violations.push(`${path}: accept ${String(request.headers.accept)}`);
      }
      if (Object.keys(query).length > 0) this.violations.push(`${path}: query`);
      if (this.streamRefusal !== undefined) {
        const refusal = this.streamRefusal;
        this.streamRefusal = undefined;
        return refusal;
      }
      const queue = QUEUE_KEYS.findIndex((_, i) => queueId(i) === events[1]);
      return {
        status: 200,
        body: undefined,
        stream: (connection) => {
          this.openStreams.push({ queue, connection });
          connection.write(
            `event: sync\ndata: ${JSON.stringify({ resource: { type: 'ops-queue', id: events[1] } })}\n\n`,
          );
        },
      };
    }
    const m = /^\/api\/v1\/manage\/ops\/queues\/([0-9a-f-]{36})\/cases$/.exec(path);
    if (m !== null) {
      const index = QUEUE_KEYS.findIndex((_, i) => queueId(i) === m[1]);
      if (index < 0) return err(404, 'OPERATIONS_QUEUE_NOT_FOUND');
      const unknown = Object.keys(query).filter(
        (k) => !['limit', 'state', 'assignee', 'order'].includes(k),
      );
      if (unknown.length > 0) this.violations.push(`${path}: query ${unknown.join(',')}`);
      if (query.assignee !== undefined && !['me', 'unassigned'].includes(query.assignee)) {
        this.violations.push(`${path}: assignee ${query.assignee}`);
        return err(400, 'OPERATIONS_REQUEST_INVALID');
      }
      let rows = this.open().filter((c) => c.queue === index);
      if (query.state !== undefined) rows = rows.filter((c) => c.state === query.state);
      if (query.assignee === 'me') rows = rows.filter((c) => c.assignee === AGENT_ID);
      if (query.assignee === 'unassigned') rows = rows.filter((c) => c.assignee === null);
      rows.sort((a, b) => a.opened_at.localeCompare(b.opened_at));
      // as the server sorts: untaken incidents, then taken ones, the oldest first in each
      const incidents = [
        ...rows.filter((c) => openIncident(c) && c.assignee === null),
        ...rows.filter((c) => openIncident(c) && c.assignee !== null),
      ];
      if (query.order === 'newest') rows.reverse();
      rows = [...incidents, ...rows.filter((c) => !openIncident(c))];
      const limit = Number(query.limit ?? '50');
      return ok({
        queue: { id: queueId(index), queue_key: QUEUE_KEYS[index] },
        cases: rows.slice(0, limit).map((c) => this.summary(c)),
        has_more: rows.length > limit,
      });
    }
    return err(404, 'NOT_FOUND');
  }

  private write(request: ApiRequestView, key: string | undefined): ApiAnswer {
    const { method, path, body } = request;
    if (key === undefined) this.violations.push(`${method} ${path}: no Idempotency-Key`);
    const record = (body ?? {}) as Record<string, unknown>;
    const fields = Object.keys(record).sort();
    if (JSON.stringify(fields) !== JSON.stringify(['assignee_user_id', 'expected_version'])) {
      this.violations.push(`${method} ${path}: body fields ${JSON.stringify(fields)}`);
    }
    const fingerprint = `${path}:${JSON.stringify(record)}`;
    const replay = key === undefined ? undefined : this.stored.get(key);
    if (replay !== undefined) {
      return replay.fingerprint === fingerprint
        ? replay.answer
        : err(409, 'IDEMPOTENCY_KEY_REUSED');
    }
    const answer = this.assign(path, record);
    if (key !== undefined && answer.status < 500) this.stored.set(key, { fingerprint, answer });
    return answer;
  }

  private assign(path: string, record: Record<string, unknown>): ApiAnswer {
    const m = /^\/api\/v1\/manage\/ops\/cases\/([0-9a-f-]{36})\/assignment$/.exec(path);
    const found = this.cases.find((c) => c.id === m?.[1]);
    if (m === null || found === undefined) return err(404, 'OPERATIONS_CASE_NOT_FOUND');
    if (this.takenByOtherFirst === found.id) {
      this.takenByOtherFirst = undefined;
      found.assignee = OTHER_ID;
      found.state = 'ASSIGNED';
      found.version += 2;
    }
    if (record.expected_version !== found.version) return err(409, 'VERSION_CONFLICT');
    if (record.assignee_user_id !== AGENT_ID) {
      this.violations.push(`${path}: assignee ${String(record.assignee_user_id)}`);
    }
    if (found.assignee === record.assignee_user_id) {
      return err(409, 'OPERATIONS_CASE_ALREADY_ASSIGNED');
    }
    found.assignee = AGENT_ID;
    if (found.state === 'OPEN') found.state = 'ASSIGNED';
    found.version += 2;
    return ok({ case: this.summary(found), assignment_id: uuid(900 + found.version) });
  }
}
