import { type ApiFailure, type Intent, isOutcomeUnknown } from '@fixora/api-client';

/**
 * What the reviewer has typed and the identity of a submission in flight (FIX-OPSW-005 D7, D6;
 * FIX-OPSW-001 hand-off M-2). In memory only, held by the composition root above the access gate, so
 * it survives the gate removing the shell for a transient failure or an ended session. Never written
 * to storage, a URL or a report: a reviewer's note is not for any of them.
 *
 * Each value remembers the person epoch it was written under and is read as empty under another, so
 * nothing typed by one person reaches the next. It is cleared on sign-out and when access is refused
 * for the person (the callers). Keys are `scope:field`, for example `review-<id>:note`.
 */

export interface DraftStore {
  get(key: string): string | undefined;
  set(key: string, value: string): void;
  delete(key: string): void;
  /** Drops every value whose key starts with `prefix`, and the submissions held for it. */
  clearScope(prefix: string): void;
  clear(): void;
  /**
   * The identity of the submission of `body` in `scope`: the same intent (one `Idempotency-Key`) for
   * the same body, a new one when the body changed, so a retry reuses the key and an edit renews it.
   */
  intentFor(scope: string, fingerprint: string, create: () => Intent): Intent;
  /**
   * What to send for a command that adds something. While an earlier submission of the same content in
   * `scope` has no clear answer, it is that submission's own body: a record read again meanwhile has
   * another version, and a body with it would be a second request that adds the same thing twice.
   */
  openBody<B extends Versioned>(scope: string, body: B): B;
  /**
   * How the submission in `scope` ended without a success. No clear answer leaves it open; so does an
   * answer given before the server looked at the request (the sign-in, the access, the request rate).
   * Any other refusal says that it was not carried out, so the next one is a new request.
   */
  recordFailure(scope: string, failure: ApiFailure): void;
  /** The submission succeeded or was abandoned: its key is not reused. */
  forgetIntent(scope: string): void;
}

/** A body with the version of the record it was written against. */
export interface Versioned {
  readonly expected_version: number;
}

interface Submission {
  readonly fingerprint: string;
  readonly intent: Intent;
  /** Its outcome is not known. */
  readonly open: boolean;
}

/** The server did not look at this request (refused before, or never sent): nothing on an earlier try. */
const isUnread = (failure: ApiFailure): boolean =>
  failure.kind === 'api'
    ? [401, 403, 429].includes(failure.status)
    : failure.kind === 'aborted' && failure.notSent === true;

const contentOf = (body: Versioned): string => JSON.stringify({ ...body, expected_version: 0 });

interface Held<T> {
  readonly epoch: number;
  readonly value: T;
}

export function createDraftStore(epoch: () => number): DraftStore {
  const values = new Map<string, Held<string>>();
  const intents = new Map<string, Held<Submission>>();
  return Object.freeze({
    get(key: string) {
      const held = values.get(key);
      return held?.epoch === epoch() ? held.value : undefined;
    },
    set(key: string, value: string) {
      if (value === '') values.delete(key);
      else values.set(key, { epoch: epoch(), value });
    },
    delete(key: string) {
      values.delete(key);
    },
    clearScope(prefix: string) {
      for (const key of [...values.keys()]) if (key.startsWith(prefix)) values.delete(key);
      for (const key of [...intents.keys()]) if (key.startsWith(prefix)) intents.delete(key);
    },
    clear() {
      values.clear();
      intents.clear();
    },
    intentFor(scope: string, fingerprint: string, create: () => Intent) {
      const held = intents.get(scope);
      if (held?.epoch === epoch() && held.value.fingerprint === fingerprint) {
        return held.value.intent;
      }
      const intent = create();
      intents.set(scope, { epoch: epoch(), value: { fingerprint, intent, open: false } });
      return intent;
    },
    openBody<B extends Versioned>(scope: string, body: B): B {
      const held = intents.get(scope);
      if (held?.epoch !== epoch() || !held.value.open) return body;
      const earlier = JSON.parse(held.value.fingerprint) as B;
      return contentOf(earlier) === contentOf(body) ? earlier : body;
    },
    recordFailure(scope: string, failure: ApiFailure) {
      const held = intents.get(scope);
      if (held === undefined || isUnread(failure)) return;
      const open = isOutcomeUnknown(failure);
      intents.set(scope, { ...held, value: { ...held.value, open } });
    },
    forgetIntent(scope: string) {
      intents.delete(scope);
    },
  });
}
