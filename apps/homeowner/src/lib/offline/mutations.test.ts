import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';

import { OPERATIONS, type OperationId, createApiClient } from '@fixora/api-client';
import { createSessionController } from '@fixora/auth-client';
import { describe, expect, it } from 'vitest';

import { submitCommand } from '../commands';
import { scriptedProvider } from '../test-services';
import { CRITICAL_MUTATIONS, OTHER_MUTATIONS } from './mutations';

/**
 * FIX-HO-019 plan D-10, acceptance criterion 2 (T-MU-*): no critical mutation commits offline,
 * tested for each one, through the real API client and the app's one submission path.
 */

const SRC = join(import.meta.dirname, '..', '..');
const UUID = '0b7f6a4e-3c1d-4e2f-9a8b-7c6d5e4f3a2b';

function sources(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return sources(path);
    return /\.(ts|tsx)$/.test(name) && !/\.test\.|test-support|test-services/.test(name)
      ? [path]
      : [];
  });
}

/** Every operation the app's own code calls. */
function calledOperations(): Set<string> {
  const called = new Set<string>();
  for (const file of sources(SRC)) {
    for (const match of readFileSync(file, 'utf8').matchAll(/call\('([A-Za-z0-9]+)'/g)) {
      if (match[1] !== undefined) called.add(match[1]);
    }
  }
  return called;
}

const method = (op: string): string =>
  (OPERATIONS as Readonly<Record<string, { readonly method: string }>>)[op]?.method ?? 'UNKNOWN';

describe('every state-changing operation is classified (the list is a decision)', () => {
  it('T-MU-1 each non-GET operation the app calls is critical or other, never both, never neither', () => {
    const critical = new Set(Object.keys(CRITICAL_MUTATIONS));
    const other = new Set(Object.keys(OTHER_MUTATIONS));
    const unclassified: string[] = [];
    for (const op of calledOperations()) {
      if (method(op) === 'GET') continue;
      const count = Number(critical.has(op)) + Number(other.has(op));
      if (count !== 1) unclassified.push(op);
    }
    expect(unclassified).toEqual([]);
  });

  it('T-MU-2 every classified operation is a state change the app actually sends', () => {
    const called = calledOperations();
    for (const op of [...Object.keys(CRITICAL_MUTATIONS), ...Object.keys(OTHER_MUTATIONS)]) {
      expect(method(op), op).not.toBe('GET');
      expect(called.has(op), op).toBe(true);
    }
  });

  it('T-MU-3 the critical list covers booking, cancellation, scope approval, sign-off, payment and policy and safety decisions', () => {
    const reasons = Object.values(CRITICAL_MUTATIONS).join(' | ');
    for (const word of [
      'booking',
      'cancellation',
      'scope approval',
      'sign-off',
      'payment',
      'policy',
      'safety',
    ]) {
      expect(reasons).toContain(word);
    }
  });
});

interface Sent {
  readonly url: string;
  readonly method: string;
  readonly key: string | null;
}

/** The real API client over a network that can be switched off and on. */
function network() {
  const sent: Sent[] = [];
  const state = { online: false, status: 200 };
  const fetch = (url: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const headers = new Headers(init?.headers);
    sent.push({
      url: typeof url === 'string' ? url : url instanceof URL ? url.href : url.url,
      method: init?.method ?? 'GET',
      key: headers.get('idempotency-key'),
    });
    if (!state.online) return Promise.reject(new TypeError('Failed to fetch'));
    return Promise.resolve(
      new Response(JSON.stringify({ data: { committed: true } }), {
        status: state.status,
        headers: { 'content-type': 'application/json' },
      }),
    );
  };
  const api = createApiClient({
    baseUrl: 'https://api.example.test',
    client: { app: 'homeowner-web', version: 't', buildId: 't' },
    credential: () => 'credential',
    fetch,
  });
  return { api, sent, state };
}

function inputFor(op: OperationId, intent: { idempotencyKey: string; correlationId: string }) {
  const descriptor = OPERATIONS[op] as unknown as {
    readonly pathParams: readonly string[];
    readonly body: string;
    readonly idempotent: boolean;
  };
  return {
    params: Object.fromEntries(descriptor.pathParams.map((name) => [name, UUID])),
    ...(descriptor.body === 'none' ? {} : { body: {} }),
    ...(descriptor.idempotent ? { idempotencyKey: intent.idempotencyKey } : {}),
    correlationId: intent.correlationId,
  };
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 20));

describe('no critical mutation commits offline (acceptance criterion 2, each one)', () => {
  it.each(Object.entries(CRITICAL_MUTATIONS))(
    'T-MU-4 %s (%s): offline it is not committed, nothing resends it by itself, and only the server answer to the person resend commits it, with the same key',
    async (name) => {
      const op = name as OperationId;
      const session = createSessionController({ provider: scriptedProvider() });
      await session.restore();
      const { api, sent, state } = network();
      const send = (intent: { idempotencyKey: string; correlationId: string }) =>
        api.call(op, inputFor(op, intent) as never);
      const sleep = () => Promise.resolve();

      const offline = await submitCommand({ session, send, sleep });
      expect(offline.ok).toBe(false);
      if (offline.ok) return;
      expect(offline.state).toBe('offline');
      const attempts = sent.length;
      expect(attempts).toBeGreaterThan(0);

      // the connection returns: nothing is sent until the person sends again
      state.online = true;
      await settle();
      expect(sent).toHaveLength(attempts);

      // the server refuses the resend: still not committed
      state.status = 503;
      const refused = await submitCommand({ session, send, intent: offline.intent, sleep });
      expect(refused.ok).toBe(false);

      // the person's resend, kept intent, the server's success: committed now, and only now
      const success = (OPERATIONS[op] as unknown as { successStatuses: readonly number[] })
        .successStatuses[0];
      state.status = success ?? 200;
      const committed = await submitCommand({ session, send, intent: offline.intent, sleep });
      expect(committed.ok).toBe(true);
      const keys = new Set(sent.map((request) => request.key));
      expect(keys.size).toBe(1);
      if ((OPERATIONS[op] as unknown as { idempotent: boolean }).idempotent) {
        expect([...keys][0]).toBe(offline.intent.idempotencyKey);
      }
      expect(sent.every((request) => request.method === method(op))).toBe(true);
    },
  );
});
