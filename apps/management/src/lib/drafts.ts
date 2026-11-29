import type { Intent } from '@fixora/api-client';

/**
 * What an administrator has typed and the identity of a submission in flight (FIX-OPSW-005 D7, D6;
 * FIX-OPSW-001 hand-off M-2; FIX-MGMT-001 D8, Operations amendment A-43). In memory only, held by the composition root above the access gate, so
 * it survives the gate removing the shell for a transient failure or an ended session. Never written
 * to storage, a URL or a report: what an administrator types is not for any of them.
 *
 * Each value remembers the person epoch it was written under and is read as empty under another, so
 * nothing typed by one person reaches the next. It is cleared on sign-out and when access is refused
 * for the person (the callers). Keys are `scope:field`, for example `policy-<id>:reason`.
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
  /** The submission succeeded or was abandoned: its key is not reused. */
  forgetIntent(scope: string): void;
}

interface Held<T> {
  readonly epoch: number;
  readonly value: T;
}

export function createDraftStore(epoch: () => number): DraftStore {
  const values = new Map<string, Held<string>>();
  const intents = new Map<string, Held<{ fingerprint: string; intent: Intent }>>();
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
      intents.set(scope, { epoch: epoch(), value: { fingerprint, intent } });
      return intent;
    },
    forgetIntent(scope: string) {
      intents.delete(scope);
    },
  });
}
