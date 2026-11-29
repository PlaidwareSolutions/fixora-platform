import { type ApiClient, type RunCommandOptions, createCorrelation } from '@fixora/api-client';
import type { SessionController } from '@fixora/auth-client';

import type { FindingIntent } from './finding-intents';
import { type FindingSettled, sendFinding, settleFinding } from './findings';
import type { OfflineOperation, OfflineQueue } from './offline-queue';
import type { ClientReporter } from './reporting';
import { isExpiredAnswer } from './use-load';

/**
 * The replay of the offline queue (FIX-TECH-016 plan D-7; API and Contract Specification section 15,
 * option A: the normal route with the operation id as the idempotency key). The replayer sends each
 * of the signed-in person's QUEUED operations, oldest first and one at a time, with its stored key,
 * correlation id and body, unchanged: never a new key, never a new version. The server
 * authenticates, re-authorizes, re-evaluates its rules, checks the version, enforces idempotency and
 * audits (plan F2); its answer is the only outcome. Every definite answer (committed, a conflict, a
 * refusal) removes the entry from the device; the words of a conflict or a refusal are handed to the
 * screen in this tab's memory only (`take`), never stored again, and never sent again. A send with
 * no definite answer stays queued and goes again, with the SAME key, at the next trigger (no timer:
 * there is no endless retry loop). A round is bound to the session it started in (review MINOR-3):
 * if the person signs out or another person signs in, no further request of the round is sent (the
 * check runs before every attempt, the command runner's own retries included) and its answers are
 * neither applied nor kept.
 */

/** The four per-operation answers of API section 15. */
export type ReplayClass = 'COMMITTED' | 'CONFLICT' | 'REJECTED' | 'RETRYABLE_FAILURE';

/** The plan's section 3 table: a settled finding answer as a replay class. */
export function classifyReplay(settled: FindingSettled): ReplayClass {
  switch (settled.kind) {
    case 'saved':
      return 'COMMITTED';
    case 'changed':
    case 'correction_stale':
    case 'not_now':
      return 'CONFLICT';
    // review MINOR-2: `failed` is reached only by `provider_unavailable`, `not_registered` and
    // `account_restricted`, answers about the sign-in, not about this finding: the server wrote
    // nothing and refused nothing of it, so it stays queued and claims no refusal
    case 'unconfirmed':
    case 'not_delivered':
    case 'failed':
      return 'RETRYABLE_FAILURE';
    case 'forbidden':
    case 'invalid':
    case 'key_reused':
      return 'REJECTED';
  }
}

export interface ReplayResult {
  readonly operationId: string;
  readonly subjectId: string;
  /** The envelope as it was sent (its text, for the screen to keep). */
  readonly operation: OfflineOperation;
  readonly replay: ReplayClass;
  readonly settled: FindingSettled;
}

export interface Replayer {
  /** Sends the owner's queued operations now (single flight: a second call joins the running one). */
  replay(): Promise<readonly ReplayResult[]>;
  /** Called with each answered operation. */
  onResult(listener: (result: ReplayResult) => void): () => void;
  /**
   * The latest answer for a job of this owner that no screen has shown yet, removed as it is taken
   * (a replay can finish before the job's screen is open). Held in this tab's memory only.
   */
  take(subjectId: string, ownerId: string): ReplayResult | undefined;
  /** Sign-out: every answer held in memory is dropped. */
  clear(): void;
  /**
   * FIX-TECH-015 review M1: whether this tab's memory holds words the device no longer keeps (a
   * conflict or a refusal not yet handed back to its screen). A reload would lose them, so the
   * update hold counts them.
   */
  holdsWords(): boolean;
}

type Caller = Pick<ApiClient, 'call'>;
type Session = Pick<SessionController, 'withRenewal' | 'getState'>;

/** A queued envelope as the finding sender's stored intent (the same key, correlation id and body). */
function findingIntentOf(operation: OfflineOperation): FindingIntent {
  return Object.freeze({
    subjectId: operation.subject_id,
    ownerId: operation.owner_id,
    workOrderId: operation.entity_id,
    action: 'record',
    idempotencyKey: operation.operation_id,
    correlationId: operation.correlation_id,
    body: operation.payload,
    createdAt: Date.parse(operation.created_at),
  });
}

export interface ReplayerOptions {
  readonly api: Caller;
  readonly session: Session;
  readonly queue: OfflineQueue;
  readonly reporter?: Pick<ClientReporter, 'report'>;
  /** Passed to the command runner (tests shorten its waits). */
  readonly command?: RunCommandOptions;
  /**
   * FIX-TECH-015 review m3: checked before every send of a round; false stops the round (the rest
   * stay queued). The app passes "this page's build was not replaced".
   */
  readonly mayContinue?: () => boolean;
}

export function createReplayer(options: ReplayerOptions): Replayer {
  const { api, session, queue, reporter } = options;
  const listeners = new Set<(result: ReplayResult) => void>();
  const unseen = new Map<string, ReplayResult>();
  let running: Promise<readonly ReplayResult[]> | undefined;

  /** The signed-in person as the server names them, or undefined (nothing is sent then). */
  async function owner(caller: Caller): Promise<string | undefined> {
    const { correlationId } = createCorrelation();
    const answer = await session.withRenewal(
      () => caller.call('getOrganizationMemberships', { correlationId }),
      isExpiredAnswer,
    );
    if (!answer.ok) return undefined;
    const id = answer.data.user_id;
    return typeof id === 'string' && id !== '' ? id : undefined;
  }

  async function run(): Promise<readonly ReplayResult[]> {
    const start = session.getState();
    if (start.status !== 'signed_in' || !queue.hasAny()) return [];
    /** The session the round started in, still signed in (review MINOR-3). */
    const same = (): boolean => {
      const now = session.getState();
      return now.status === 'signed_in' && now.epoch === start.epoch;
    };
    // every request of the round goes through this check first, the runner's retries included
    const guarded: Caller = {
      call: ((operation: string, input: { readonly correlationId?: string }) =>
        same()
          ? (api.call as (o: string, i: unknown) => Promise<unknown>)(operation, input)
          : Promise.resolve({
              ok: false,
              failure: { kind: 'aborted', correlationId: input.correlationId ?? '' },
            })) as Caller['call'],
    };
    const ownerId = await owner(guarded);
    if (ownerId === undefined || !same()) return [];
    const results: ReplayResult[] = [];
    for (const listed of queue.list(ownerId)) {
      // read again: another tab may have sent or forgotten it meanwhile
      const operation = queue.get(listed.subject_id, ownerId);
      if (operation?.operation_id !== listed.operation_id) continue;
      // only an allowlisted type is ever read back from the queue (offline-queue.ts); the allowlist
      // holds one type today (`service.record_finding`), so there is one sender; a new type adds its own
      if (!same()) break;
      // FIX-TECH-015 review m3: a page whose build was replaced mid-round sends nothing more
      if (options.mayContinue?.() === false) break;
      const outcome = await sendFinding(
        guarded,
        session,
        findingIntentOf(operation),
        options.command,
      );
      // the session changed during the send: nothing of the answer is applied or kept
      if (!same()) break;
      const settled = settleFinding(outcome);
      const replay = classifyReplay(settled);
      const route = '/jobs/[requestId]/findings';
      if (replay === 'COMMITTED') {
        queue.remove(operation.operation_id);
        reporter?.report({ kind: 'funnel', name: 'offline_operation_committed', route });
      } else if (replay === 'CONFLICT' || replay === 'REJECTED') {
        // review MAJOR-1: nothing refused or conflicted stays on the device
        queue.remove(operation.operation_id);
        reporter?.report({
          kind: 'funnel',
          name: replay === 'CONFLICT' ? 'offline_operation_conflict' : 'offline_operation_rejected',
          route,
        });
      }
      const result: ReplayResult = Object.freeze({
        operationId: operation.operation_id,
        subjectId: operation.subject_id,
        operation,
        replay,
        settled,
      });
      results.push(result);
      unseen.set(operation.subject_id.toLowerCase(), result);
      for (const listener of [...listeners]) listener(result);
      // no definite answer: the connection is not usable yet; the rest wait for the next trigger, in order
      if (replay === 'RETRYABLE_FAILURE') break;
    }
    return results;
  }

  return Object.freeze({
    replay() {
      if (running !== undefined) return running;
      const current = run().finally(() => {
        running = undefined;
      });
      running = current;
      return current;
    },
    onResult(listener: (result: ReplayResult) => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    take(subjectId: string, ownerId: string) {
      const key = subjectId.toLowerCase();
      const held = unseen.get(key);
      if (held === undefined) return undefined;
      unseen.delete(key);
      return held.operation.owner_id === ownerId ? held : undefined;
    },
    clear() {
      unseen.clear();
    },
    holdsWords() {
      return [...unseen.values()].some((r) => r.replay === 'CONFLICT' || r.replay === 'REJECTED');
    },
  });
}

/**
 * The triggers (plan D-7): the browser's `online` event and the session becoming signed in. The
 * screens add their own (opening the findings screen, "Send now"). Returns the stop function.
 */
export function startReplayTriggers(
  replayer: Replayer,
  session: Pick<SessionController, 'subscribe' | 'getState'>,
  target: Pick<Window, 'addEventListener' | 'removeEventListener'> | undefined,
): () => void {
  const fire = (): void => {
    void replayer.replay();
  };
  let last = session.getState().status;
  const stopSession = session.subscribe((state) => {
    if (state.status === 'signed_in' && last !== 'signed_in') fire();
    last = state.status;
  });
  target?.addEventListener('online', fire);
  if (last === 'signed_in') fire();
  return () => {
    stopSession();
    target?.removeEventListener('online', fire);
  };
}
