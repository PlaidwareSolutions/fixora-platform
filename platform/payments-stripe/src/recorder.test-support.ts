import { readFileSync } from 'node:fs';

/**
 * Test support (FIX-COM-006 Part 2, plan P2-3): a recording `fetch` the adapter's SDK client sends
 * through, replaying the recorded Stripe answers of `fixtures/*.json`. No network, no key: every
 * request is captured (method, path, query, the `Stripe-Account` and `Idempotency-Key` headers and
 * the form body) so a test asserts the exact request shape.
 */

const here = new URL('./fixtures/', import.meta.url);

export type Fixture = Record<string, unknown>;

export const OBJECTS = JSON.parse(readFileSync(new URL('objects.json', here), 'utf8')) as Record<
  string,
  Fixture
>;
export const ERRORS = JSON.parse(readFileSync(new URL('errors.json', here), 'utf8')) as Record<
  string,
  { readonly status: number; readonly body: unknown }
>;

/** A fixture object with fields replaced (the copy is deep enough for the shapes used here). */
export function object(name: string, changes: Fixture = {}): Fixture {
  const found = OBJECTS[name];
  if (found === undefined) throw new Error(`no fixture ${name}`);
  return { ...(JSON.parse(JSON.stringify(found)) as Fixture), ...changes };
}

export interface SentRequest {
  readonly method: string;
  readonly path: string;
  readonly query: Readonly<Record<string, string>>;
  readonly account: string | null;
  readonly idempotencyKey: string | null;
  readonly stripeVersion: string | null;
  readonly authorization: string | null;
  readonly form: Readonly<Record<string, string>>;
  /** The body of a v2 request, which is JSON (`null` for a v1 request, which is a form). */
  readonly json: unknown;
}

export type Reply =
  | {
      readonly status: number;
      readonly body: unknown;
      readonly date?: string;
      /** Stripe's id of the request; `null` for an answer that did not come from Stripe. */
      readonly requestId?: string | null;
    }
  | { readonly throws: unknown };

export const ok = (body: unknown, date?: string): Reply =>
  date === undefined ? { status: 200, body } : { status: 200, body, date };
export const error = (name: string): Reply => {
  const found = ERRORS[name];
  if (found === undefined) throw new Error(`no error fixture ${name}`);
  return { status: found.status, body: found.body };
};

function headerOf(headers: unknown, name: string): string | null {
  const lower = name.toLowerCase();
  if (Array.isArray(headers)) {
    for (const entry of headers as [string, string][]) {
      if (entry[0].toLowerCase() === lower) return entry[1];
    }
    return null;
  }
  if (headers instanceof Headers) return headers.get(name);
  if (typeof headers === 'object' && headers !== null) {
    for (const [key, value] of Object.entries(headers as Record<string, string>)) {
      if (key.toLowerCase() === lower) return value;
    }
  }
  return null;
}

/** A fetch that answers each request with the next reply, recording what was sent. */
export function recorder(...replies: Reply[]): {
  readonly fetch: (url: string, init: RequestInit) => Promise<Response>;
  readonly sent: SentRequest[];
  readonly pending: () => number;
} {
  const queue = [...replies];
  const sent: SentRequest[] = [];
  const fetchFn = (url: string, init: RequestInit): Promise<Response> => {
    const parsed = new URL(url);
    const body = typeof init.body === 'string' ? init.body : '';
    const v2 = parsed.pathname.startsWith('/v2/');
    sent.push({
      method: init.method ?? 'GET',
      path: parsed.pathname,
      query: Object.fromEntries(parsed.searchParams.entries()),
      account: headerOf(init.headers, 'Stripe-Account'),
      idempotencyKey: headerOf(init.headers, 'Idempotency-Key'),
      stripeVersion: headerOf(init.headers, 'Stripe-Version'),
      authorization: headerOf(init.headers, 'Authorization'),
      form: v2 ? {} : Object.fromEntries(new URLSearchParams(body).entries()),
      json: v2 && body !== '' ? (JSON.parse(body) as unknown) : null,
    });
    const reply = queue.shift();
    if (reply === undefined) return Promise.reject(new Error('recorder: no reply left'));
    // eslint-disable-next-line @typescript-eslint/prefer-promise-reject-errors -- a fixture rejects with what fetch would
    if ('throws' in reply) return Promise.reject(reply.throws);
    return Promise.resolve(
      new Response(JSON.stringify(reply.body), {
        status: reply.status,
        headers: {
          'content-type': 'application/json',
          ...(reply.requestId === null
            ? {}
            : { 'request-id': reply.requestId ?? 'req_Fx0000000001' }),
          ...(reply.date === undefined ? {} : { date: reply.date }),
        },
      }),
    );
  };
  return { fetch: fetchFn, sent, pending: () => queue.length };
}
