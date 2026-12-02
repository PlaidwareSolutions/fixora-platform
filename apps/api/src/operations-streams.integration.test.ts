import { randomUUID } from 'node:crypto';

import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import {
  type IdentityApi,
  type Principal,
  activeUser,
  sessionAs,
  startIdentityApi,
} from './test-support/identity-api.js';

/**
 * FIX-OPSW-014 over the real pipeline (`node:http`), PostgreSQL and the real Customer & Identity
 * `Authorizer` (plan section 4):
 *
 * - a staff member with the key opens the queue and the case stream, receives `sync`, then `changed`
 *   after a command by another staff member; a notice holds the resource type, its id and a version,
 *   nothing else;
 * - no credential is 401, no key is 403, a staff session with one factor or past the staff age is refused (the stream's
 *   decision goes through the staff-grant rule, plan D-10), a malformed id is 404; none opens a stream;
 * - a refused command and a replayed answer publish nothing;
 * - a new connection always starts with `sync`, whatever was missed.
 */
const BASE = '/api/v1/manage/ops';

interface StreamEvent {
  readonly event: string;
  readonly data: unknown;
}

interface OpenedStream {
  readonly status: number;
  readonly contentType: string;
  readonly body: string;
  readonly events: StreamEvent[];
  /** Resolves once at least `count` events arrived; rejects after two seconds. */
  waitFor(count: number): Promise<StreamEvent[]>;
  close(): void;
}

async function open(
  api: IdentityApi,
  path: string,
  principal: Principal | undefined,
): Promise<OpenedStream> {
  const controller = new AbortController();
  const response = await fetch(`${api.base}${BASE}${path}`, {
    headers: {
      accept: 'text/event-stream',
      ...(principal === undefined ? {} : { authorization: `Bearer ${principal.token}` }),
    },
    signal: controller.signal,
  });
  const contentType = response.headers.get('content-type') ?? '';
  const events: StreamEvent[] = [];
  if (response.status !== 200 || response.body === null) {
    return {
      status: response.status,
      contentType,
      body: await response.text(),
      events,
      waitFor: () => Promise.resolve(events),
      close: () => undefined,
    };
  }
  const waiters = new Set<() => void>();
  const reader = response.body.getReader() as ReadableStreamDefaultReader<Uint8Array>;
  const decoder = new TextDecoder();
  let buffer = '';
  void (async () => {
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        for (;;) {
          const end = buffer.indexOf('\n\n');
          if (end === -1) break;
          const block = buffer.slice(0, end);
          buffer = buffer.slice(end + 2);
          const lines = block.split('\n');
          const event = lines.find((line) => line.startsWith('event: '))?.slice(7);
          const data = lines.find((line) => line.startsWith('data: '))?.slice(6);
          if (event !== undefined && data !== undefined) {
            events.push({ event, data: JSON.parse(data) as unknown });
            for (const wake of waiters) wake();
          }
        }
      }
    } catch {
      // closed by the test
    }
  })();
  return {
    status: 200,
    contentType,
    body: '',
    events,
    waitFor(count) {
      return new Promise((resolve, reject) => {
        const check = (): void => {
          if (events.length < count) return;
          clearTimeout(timer);
          waiters.delete(check);
          resolve(events);
        };
        const timer = setTimeout(() => {
          waiters.delete(check);
          reject(new Error(`expected ${String(count)} events, received ${JSON.stringify(events)}`));
        }, 2000);
        waiters.add(check);
        check();
      });
    },
    close() {
      controller.abort();
    },
  };
}

/** Long enough that a notice sent and lost would have arrived. */
const settle = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 150));

describe('FIX-OPSW-014: the Operations queue and case streams', () => {
  let api: IdentityApi | undefined;
  const a = (): IdentityApi => {
    if (api === undefined) throw new Error('api not started');
    return api;
  };
  let watcher: Principal;
  let actor: Principal;
  let nobody: Principal;
  const opened: OpenedStream[] = [];
  const stream = async (path: string, principal: Principal | undefined): Promise<OpenedStream> => {
    const result = await open(a(), path, principal);
    opened.push(result);
    return result;
  };

  async function assignRole(userId: string, roleKey: string): Promise<void> {
    await a().admin.rows(
      "INSERT INTO identity.role_assignments (user_id, role_id, scope_type) SELECT $1, r.id, 'platform' FROM identity.roles r WHERE r.key = $2 RETURNING id",
      [userId, roleKey],
    );
  }

  const post = (
    principal: Principal,
    operationId: string,
    path: string,
    body: unknown,
    key?: string,
  ) =>
    a().call({
      operationId,
      method: 'POST',
      path: `${BASE}${path}`,
      principal,
      body,
      ...(key === undefined ? {} : { key }),
    });
  const caseOf = (data: Record<string, unknown>) =>
    data.case as { id: string; version: number; ops_queue_id: string };
  const create = async (key?: string) => {
    const created = await post(
      actor,
      'createOpsCase',
      '/cases',
      { case_kind: 'DISPATCH', subject_type: 'SERVICE_REQUEST', subject_id: randomUUID() },
      key,
    );
    expect(created.status, JSON.stringify(created.body)).toBe(201);
    return caseOf(created.data);
  };

  beforeAll(async () => {
    api = await startIdentityApi({
      operationsStream: { heartbeatMs: 60_000, maxLifetimeMs: 120_000, maxStreams: 16 },
      sessions: {
        'one-factor': {
          authenticatedAt: new Date().toISOString(),
          factors: ['email_code'],
          emailVerified: false,
          sessionStartedAt: new Date().toISOString(),
        },
        // two factors, but the staff session began nine hours ago (the limit is eight)
        'too-old': {
          authenticatedAt: new Date().toISOString(),
          factors: ['email_code', 'totp'],
          emailVerified: false,
          sessionStartedAt: new Date(Date.now() - 9 * 3_600_000).toISOString(),
        },
      },
    });
    const first = await activeUser(a());
    watcher = first.principal;
    await assignRole(first.userId, 'ops_agent');
    const second = await activeUser(a());
    actor = second.principal;
    await assignRole(second.userId, 'platform_admin');
    nobody = (await activeUser(a())).principal;
    a().authorizer.useReal();
  }, 120_000);

  afterAll(async () => {
    for (const one of opened) one.close();
    await api?.close();
  });

  test('a command by another staff member reaches the open queue and case streams, with nothing but type, id and version', async () => {
    const theCase = await create();
    const queue = await stream(`/queues/${theCase.ops_queue_id}/events`, watcher);
    const single = await stream(`/cases/${theCase.id}/events`, watcher);
    const other = await stream(`/cases/${randomUUID()}/events`, watcher);
    expect([queue.status, single.status, other.status]).toEqual([200, 200, 200]);
    expect(queue.contentType).toBe('text/event-stream; charset=utf-8');
    expect(await queue.waitFor(1)).toEqual([
      { event: 'sync', data: { resource: { type: 'ops-queue', id: theCase.ops_queue_id } } },
    ]);
    expect(await single.waitFor(1)).toEqual([
      { event: 'sync', data: { resource: { type: 'ops-case', id: theCase.id } } },
    ]);
    await other.waitFor(1);

    const noted = await post(actor, 'addOpsCaseNote', `/cases/${theCase.id}/notes`, {
      body_text: 'NEEDLE-stream-note-41c7 called the customer',
      expected_version: theCase.version,
    });
    expect(noted.status, JSON.stringify(noted.body)).toBe(200);
    const version = caseOf(noted.data).version;

    expect((await single.waitFor(2))[1]).toEqual({
      event: 'changed',
      data: { resource: { type: 'ops-case', id: theCase.id }, version },
    });
    expect((await queue.waitFor(2))[1]).toEqual({
      event: 'changed',
      data: { resource: { type: 'ops-queue', id: theCase.ops_queue_id } },
    });
    await settle();
    // another case's stream hears nothing, and nothing of the case travels
    expect(other.events).toHaveLength(1);
    expect(JSON.stringify([...queue.events, ...single.events])).not.toContain('NEEDLE');
  });

  test('a case opened in the queue reaches the queue stream', async () => {
    const first = await create();
    const queue = await stream(`/queues/${first.ops_queue_id}/events`, watcher);
    await queue.waitFor(1);
    const second = await create();
    expect(second.ops_queue_id).toBe(first.ops_queue_id);
    expect((await queue.waitFor(2))[1]).toEqual({
      event: 'changed',
      data: { resource: { type: 'ops-queue', id: first.ops_queue_id } },
    });
  });

  test('a refused command and a replayed answer publish nothing', async () => {
    const key = `key-${randomUUID()}`;
    const body = {
      case_kind: 'DISPATCH',
      subject_type: 'SERVICE_REQUEST',
      subject_id: randomUUID(),
    };
    const created = await post(actor, 'createOpsCase', '/cases', body, key);
    expect(created.status).toBe(201);
    const theCase = caseOf(created.data);
    const queue = await stream(`/queues/${theCase.ops_queue_id}/events`, watcher);
    const single = await stream(`/cases/${theCase.id}/events`, watcher);
    await queue.waitFor(1);
    await single.waitFor(1);

    // the replay: the stored answer, no handler, no notice
    const replay = await post(actor, 'createOpsCase', '/cases', body, key);
    expect(replay.status).toBe(201);
    expect(caseOf(replay.data).id).toBe(theCase.id);
    // a stale version: refused, rolled back, no notice
    const stale = await post(actor, 'addOpsCaseNote', `/cases/${theCase.id}/notes`, {
      body_text: 'never written',
      expected_version: theCase.version + 7,
    });
    expect(stale.status).toBe(409);
    // a person without the key: refused before any handler
    const refused = await post(nobody, 'addOpsCaseNote', `/cases/${theCase.id}/notes`, {
      body_text: 'never written',
      expected_version: theCase.version,
    });
    expect(refused.status).toBe(403);
    await settle();
    expect(queue.events).toHaveLength(1);
    expect(single.events).toHaveLength(1);
  });

  test('a connection opened after a missed change starts with sync', async () => {
    const theCase = await create();
    const first = await stream(`/cases/${theCase.id}/events`, watcher);
    await first.waitFor(1);
    first.close();
    await settle();
    const noted = await post(actor, 'addOpsCaseNote', `/cases/${theCase.id}/notes`, {
      body_text: 'while nobody listened',
      expected_version: theCase.version,
    });
    expect(noted.status).toBe(200);
    const again = await stream(`/cases/${theCase.id}/events`, watcher);
    expect(await again.waitFor(1)).toEqual([
      { event: 'sync', data: { resource: { type: 'ops-case', id: theCase.id } } },
    ]);
  });

  test('no credential, no key, one staff factor, a session past the staff age or a malformed id opens no stream', async () => {
    const id = randomUUID();
    for (const path of [`/queues/${id}/events`, `/cases/${id}/events`]) {
      const anonymous = await stream(path, undefined);
      expect(anonymous.status, path).toBe(401);
      const keyless = await stream(path, nobody);
      expect(keyless.status, path).toBe(403);
      // the watcher's own key, through a session with one factor: the staff-grant rule refuses it
      const weak = await stream(path, sessionAs(watcher, 'one-factor'));
      expect(weak.status, path).toBe(401);
      expect(weak.body, path).toContain('AUTH_MULTI_FACTOR_REQUIRED');
      expect(anonymous.body, path).not.toContain('AUTH_MULTI_FACTOR_REQUIRED');
      // and through a session past the staff age: refused by the same rule
      const old = await stream(path, sessionAs(watcher, 'too-old'));
      expect(old.status, path).toBe(401);
      expect(old.body, path).toContain('AUTH_SESSION_TOO_OLD');
      expect(old.events, path).toEqual([]);
      for (const refusal of [anonymous, keyless, weak]) {
        expect(refusal.contentType, path).toContain('application/json');
        expect(refusal.events, path).toEqual([]);
      }
    }
    for (const path of ['/queues/not-a-uuid/events', `/cases/${id.toUpperCase()}/events`]) {
      const malformed = await stream(path, watcher);
      expect(malformed.status, path).toBe(404);
    }
  });
});
