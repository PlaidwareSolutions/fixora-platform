import {
  type ApiClient,
  type ApiResult,
  type CommandOutcome,
  type Intent,
  runCommand,
} from '@fixora/api-client';

import { createIntentBook } from './intent-book';
import { type PressOutcome, type ReadSession, runPress } from './press';

/**
 * A server that treats an `Idempotency-Key` as the real one does: a known key gets the first answer
 * back, marked as a replay, and nothing is done. `state` can be changed from "another device".
 */
export interface KeyedServer<S> {
  state: S;
  /** The value of every command that was carried out, in order. */
  readonly done: S[];
  /** What happens to the next tries: `lost` is carried out and its answer lost; `down` never arrives. */
  readonly next: (
    | 'lost'
    | 'down'
    | 'busy'
    | 'refused'
    /** Carried out, its answer lost, and then changed to this on another device. */
    | { readonly lostThen: S }
  )[];
  readonly keys: string[];
  send(intent: Intent, value: S): Promise<ApiResult<{ value: S }>>;
}

const C = 'c';
const api = (status: number, code: string): ApiResult<never> => ({
  ok: false,
  failure: {
    kind: 'api',
    status,
    code,
    message: 'x',
    retryable: false,
    details: {},
    correlationId: C,
  },
});

export function createKeyedServer<S>(initial: S): KeyedServer<S> {
  const answers = new Map<string, S>();
  const server: KeyedServer<S> = {
    state: initial,
    done: [],
    next: [],
    keys: [],
    send(intent, value) {
      server.keys.push(intent.idempotencyKey);
      const how = server.next.shift();
      if (how === 'down')
        return Promise.resolve({ ok: false, failure: { kind: 'network', correlationId: C } });
      if (how === 'busy') return Promise.resolve(api(429, 'API_RATE_LIMITED'));
      if (how === 'refused') return Promise.resolve(api(403, 'AUTH_FORBIDDEN'));
      const known = answers.get(intent.idempotencyKey);
      if (known === undefined) {
        answers.set(intent.idempotencyKey, value);
        server.state = value;
        server.done.push(value);
      }
      if (typeof how === 'object') server.state = how.lostThen;
      if (how !== undefined)
        return Promise.resolve({ ok: false, failure: { kind: 'network', correlationId: C } });
      return Promise.resolve({
        ok: true,
        status: 200,
        data: { value: known ?? value },
        replayed: known !== undefined,
        correlationId: C,
      });
    },
  };
  return server;
}

/** The presses of one mounted screen, as `useCommandBook` runs them (the hook without React). */
export function createPresses() {
  const book = createIntentBook();
  return {
    forget: (...steps: readonly string[]): void => {
      for (const step of steps) book.forget(step);
    },
    run: <T>(
      step: string,
      payload: string,
      send: (intent: Intent) => Promise<ApiResult<T>>,
    ): Promise<PressOutcome<T>> =>
      runPress(book, step, payload, send, (options): Promise<CommandOutcome<T>> =>
        runCommand(options.send, {
          ...(options.intent === undefined ? {} : { intent: options.intent }),
          sleep: () => Promise.resolve(),
        }),
      ),
  };
}

/** Three tries of one press without an answer that arrived. */
export const ALL_DOWN = ['down', 'down', 'down'] as const;

/** A read that arrives with this content, or (`undefined`) one that never arrives. */
export const read = (data: unknown): Promise<ApiResult<unknown>> =>
  Promise.resolve(
    data === undefined
      ? { ok: false, failure: { kind: 'network', correlationId: C } }
      : { ok: true, status: 200, data, replayed: false, correlationId: C },
  );

/** An `api.call` of these operations only; `calls` holds the operations in the order they came. */
export function createFakeApi(
  operations: Readonly<Record<string, (input: Intent) => Promise<ApiResult<unknown>>>>,
) {
  const calls: string[] = [];
  const call = (operation: string, input: Intent) => {
    calls.push(operation);
    const answer = operations[operation];
    if (answer === undefined) throw new Error(`Unexpected operation ${operation}`);
    return answer(input);
  };
  return { calls, api: { call } as unknown as Pick<ApiClient, 'call'> };
}

/** A session that needs no renewal. */
export const SIGNED_IN = {
  withRenewal: <T>(call: () => Promise<T>) => call(),
} as unknown as ReadSession;
