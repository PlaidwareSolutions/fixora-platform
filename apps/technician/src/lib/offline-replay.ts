import { type ApiClient, type RunCommandOptions, createCorrelation } from '@fixora/api-client';
import type { BoundSession, SessionController } from '@fixora/auth-client';

import type { FindingIntent } from './finding-intents';
import { type FindingSettled, sendFinding, settleFinding } from './findings';
import { type Standing, mayGoByItself, maySend } from './kept-sends';
import type { OfflineOperation, OfflineQueue } from './offline-queue';
import { type AccountRefusal, accountRefusalOf } from './refusal';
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
    // review MINOR-2: `failed` is reached only by `not_registered` and `account_restricted`, answers
    // about the account, not about this finding: the server wrote nothing and refused nothing of it,
    // so it stays queued with its key (the job leaves the page: `onAccountRefused`)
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

/**
 * FIX-TECH-017 S-6: one definite answer of a replay, as the Sync Center lists it. Held in this tab's
 * memory only (never on the device), dropped at every sign-out, on reload, and when the person
 * removes it. A commit keeps no words (they are Fixora's record now); a conflict or a refusal keeps
 * the words exactly as Part 1 already holds them for the findings screen, since the device no longer
 * keeps them anywhere.
 */
export interface LoggedAnswer {
  readonly operationId: string;
  readonly subjectId: string;
  readonly ownerId: string;
  /** The work order. */
  readonly entityId: string;
  readonly correlationId: string;
  readonly operationType: OfflineOperation['operation_type'];
  /** When the finding was kept on the device (device clock). */
  readonly queuedAt: string;
  readonly replay: Exclude<ReplayClass, 'RETRYABLE_FAILURE'>;
  readonly settled: FindingSettled;
  /** A conflict or a refusal: the words and the finding they corrected; null for a commit. */
  readonly words: { readonly text: string; readonly correcting: string | null } | null;
  /** The order the answers arrived in (newest is highest). */
  readonly seq: number;
}

export interface Replayer {
  /**
   * Sends the owner's queued operations now (one round at a time: a call for what the running round
   * already sends joins it). `only`: the ones a person's tap shows. Whatever was kept in their place
   * since is not theirs to send: it goes at the next trigger, or when it is itself shown and tapped.
   */
  replay(only?: readonly string[]): Promise<readonly ReplayResult[]>;
  /** Called with each answered operation. */
  onResult(listener: (result: ReplayResult) => void): () => void;
  /**
   * Called when a request of a round (the owner read or a send) hears that the account is refused.
   * It is the person's, not one job's: a screen that shows a job takes it off the page.
   */
  onAccountRefused(listener: (refusal: AccountRefusal) => void): () => void;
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
  /** FIX-TECH-017 S-6: the definite answers this tab received in this session, newest first. */
  answers(): readonly LoggedAnswer[];
  /** FIX-TECH-017: the last try of a still-queued operation that got no definite answer, if any. */
  lastTry(operationId: string): FindingSettled | undefined;
  /** Whether a try of it went out whose outcome no result has told: Fixora may have it. */
  wentOut(operationId: string): boolean;
  /** FIX-TECH-017: the person removes an answer from the list (its words go with it). */
  dismiss(operationId: string): void;
  /**
   * FIX-TECH-017 S-7: a conflict or refusal is handed to the job's findings screen once more (memory
   * only), so the words go back in its form; nothing is sent. False when there is nothing to hand.
   */
  restore(operationId: string): boolean;
  /** FIX-TECH-017 S-5: the owner last read from the server in this session (memory only), if any. */
  knownOwner(): string | undefined;
  /** FIX-TECH-017 S-5: the owner a screen has just read from the server. */
  rememberOwner(ownerId: string): void;
  /** Called after every change of the answers, the last tries or the known owner. */
  onChange(listener: () => void): () => void;
}

type Caller = Pick<ApiClient, 'call'>;
type Session = Pick<SessionController, 'withRenewal' | 'getState' | 'bind'>;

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
   * FIX-TECH-015 review m3: checked right before every request of a round, the read of the person,
   * every retry and the one after a renewed sign-in included; false stops the round (the rest stay
   * queued). The app passes "this page's build was not replaced".
   */
  readonly mayContinue?: () => boolean;
}

export function createReplayer(options: ReplayerOptions): Replayer {
  const { api, session, queue, reporter } = options;
  const listeners = new Set<(result: ReplayResult) => void>();
  const refusals = new Set<(refusal: AccountRefusal) => void>();
  const changes = new Set<() => void>();
  const unseen = new Map<string, ReplayResult>();
  /** FIX-TECH-017: the log (definite answers) and the last try of a retryable one, memory only. */
  const log = new Map<string, { readonly entry: LoggedAnswer; readonly result: ReplayResult }>();
  const tries = new Map<string, FindingSettled>();
  /** The operations a try of which went out and that no result has been given for since. */
  const untold = new Set<string>();
  let seq = 0;
  let remembered: { readonly id: string; readonly epoch: number } | undefined;
  let running:
    | {
        readonly only: readonly string[] | undefined;
        readonly round: Promise<readonly ReplayResult[]>;
      }
    | undefined;
  /** The operations the running round came to; a tap on any other is still to be sent. */
  let reached = new Set<string>();

  const changed = (): void => {
    for (const listener of [...changes]) listener();
  };
  const accountRefused = (answer: Parameters<typeof accountRefusalOf>[0]): void => {
    const refusal = accountRefusalOf(answer);
    if (refusal !== undefined) for (const listener of [...refusals]) listener(refusal);
  };
  const epochNow = (): number => session.getState().epoch ?? 0;
  const remember = (id: string): void => {
    if (session.getState().status !== 'signed_in') return;
    const epoch = epochNow();
    if (remembered?.id === id && remembered.epoch === epoch) return;
    remembered = { id, epoch };
    changed();
  };
  /** A conflict or a refusal keeps the words (as `unseen` already does); a commit keeps none. */
  const logged = (result: ReplayResult): LoggedAnswer | undefined => {
    if (result.replay === 'RETRYABLE_FAILURE') return undefined;
    const { operation } = result;
    seq += 1;
    return Object.freeze({
      operationId: operation.operation_id,
      subjectId: operation.subject_id,
      ownerId: operation.owner_id,
      entityId: operation.entity_id,
      correlationId: operation.correlation_id,
      operationType: operation.operation_type,
      queuedAt: operation.created_at,
      replay: result.replay,
      settled: result.settled,
      words:
        result.replay === 'COMMITTED'
          ? null
          : Object.freeze({
              text: operation.payload.description,
              correcting: operation.payload.supersedes_finding_id,
            }),
      seq,
    });
  };

  /** The signed-in person as the server names them, or undefined (nothing is sent then). */
  async function owner(caller: Caller, round: BoundSession): Promise<string | undefined> {
    const { correlationId } = createCorrelation();
    if (!round.current()) return undefined;
    const answer = await round.withRenewal(
      () => caller.call('getOrganizationMemberships', { correlationId }),
      isExpiredAnswer,
    );
    if (!answer.ok) {
      if (round.current()) accountRefused(answer);
      return undefined;
    }
    const id = answer.data.user_id;
    return typeof id === 'string' && id !== '' ? id : undefined;
  }

  async function run(only?: readonly string[]): Promise<readonly ReplayResult[]> {
    reached = new Set<string>();
    const start = session.getState();
    // final-tip review MINOR-1: no round (not even the owner read) for entries this build cannot send
    if (start.status !== 'signed_in' || !queue.hasReadable()) return [];
    // G-CMD-RETRY-PERSON-1: ONE binding per round (the replayer lives outside the screens, so it
    // binds per round, not per mount): the owner read and every send of the round go through it
    const round = session.bind();
    /**
     * The person the round started for, still signed in (review MINOR-3). The person is compared
     * through the binding's generation only (false after any sign-out, even when someone signs in
     * again before the wait ends, and after a person-changing arrival); `signed_in` keeps an
     * expired session from sending (it is not a person check).
     */
    const same = (): boolean => round.current() && session.getState().status === 'signed_in';
    // every request of the round goes through this check first, the runner's retries included
    const mayContinue = (): boolean => options.mayContinue?.() !== false;
    const guarded: Caller = {
      call: ((operation: string, input: { readonly correlationId?: string }) =>
        same() && mayContinue()
          ? (api.call as (o: string, i: unknown) => Promise<unknown>)(operation, input)
          : Promise.resolve({
              ok: false,
              failure: { kind: 'aborted', correlationId: input.correlationId ?? '' },
            })) as Caller['call'],
    };
    const ownerId = await owner(guarded, round);
    if (ownerId === undefined || !same()) return [];
    remember(ownerId);
    const results: ReplayResult[] = [];
    for (const operation of queue.list(ownerId)) {
      const id = operation.operation_id;
      // the tap was for what it showed, whatever was kept since then
      if (only !== undefined && !only.includes(id)) continue;
      // FIX-TECH-015 review m3: a page whose build was replaced mid-round sends nothing more
      if (!same() || !mayContinue()) break;
      // asked again: another tab may have sent or forgotten it meanwhile, and a device that cannot be
      // read does not say that it is still wanted (it stays kept for the next round)
      // a tap of the person settles a finding that the device never confirmed, and takes back a wish to
      // forget it; the app's own round leaves such a one alone
      if (only !== undefined) queue.confirm(ownerId, id);
      const allowed = only === undefined ? mayGoByItself : maySend;
      if (!allowed(queue.standing(ownerId, id))) continue;
      // from here on a tap on it is answered by this round; one that is left out has a round of its own
      reached.add(id);
      // only an allowlisted type is ever read back from the queue (offline-queue.ts); the allowlist
      // holds one type today (`service.record_finding`), so there is one sender; a new type adds its own
      // asked before every attempt, retries and the one after a renewal included: another tab may have
      // sent or forgotten it since, and it never goes out then
      const sent: { stopped: Standing | 'stale' | undefined } = { stopped: undefined };
      const kept: Caller = {
        call: ((name: string, input: { readonly correlationId?: string }) => {
          const stands = mayContinue() ? queue.standing(ownerId, id) : 'stale';
          // the tap that began this round took back every earlier wish to forget it: one that is here
          // now came during the round, and nothing more goes out
          if (stands !== 'stale' && stands !== 'suspended' && allowed(stands)) {
            if (same()) untold.add(id);
            return (guarded.call as (o: string, i: unknown) => Promise<unknown>)(name, input);
          }
          sent.stopped = stands;
          return Promise.resolve({
            ok: false,
            failure: { kind: 'aborted', correlationId: input.correlationId ?? '' },
          });
        }) as Caller['call'],
      };
      const outcome = await sendFinding(kept, round, findingIntentOf(operation), options.command);
      // the session changed during the send: nothing of the answer is applied or kept
      if (!same()) break;
      // not this tab's to tell: whoever sent or forgot it was told. One that cannot be asked about now
      // is still kept, with what was heard of it
      const unsureAfterTry =
        sent.stopped !== undefined &&
        sent.stopped !== 'gone' &&
        sent.stopped !== 'missing' &&
        untold.has(id);
      if (sent.stopped !== undefined && !unsureAfterTry) {
        if (sent.stopped === 'stale') break;
        if (sent.stopped === 'gone' && tries.delete(id)) changed();
        continue;
      }
      // a try of it had gone out before the device could not be read: that one has no answer
      const settled: FindingSettled = unsureAfterTry
        ? { kind: 'unconfirmed' }
        : settleFinding(outcome);
      const replay = classifyReplay(settled);
      const route = '/jobs/[requestId]/findings';
      if (replay === 'COMMITTED') {
        queue.remove(operation.operation_id, ownerId);
        // FIX-TECH-019 D-10: the correlation id the replayed request sent (the envelope's own)
        reporter?.report({
          kind: 'funnel',
          name: 'offline_operation_committed',
          route,
          correlationId: operation.correlation_id,
        });
      } else if (replay === 'CONFLICT' || replay === 'REJECTED') {
        // review MAJOR-1: nothing refused or conflicted stays on the device
        queue.remove(operation.operation_id, ownerId);
        reporter?.report({
          kind: 'funnel',
          name: replay === 'CONFLICT' ? 'offline_operation_conflict' : 'offline_operation_rejected',
          route,
          correlationId: operation.correlation_id,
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
      untold.delete(id);
      unseen.set(operation.subject_id.toLowerCase(), result);
      // FIX-TECH-017 S-6: the Sync Center's log (memory only) and the last retryable try
      const entry = logged(result);
      if (entry === undefined) tries.set(operation.operation_id, settled);
      else {
        tries.delete(operation.operation_id);
        log.set(operation.operation_id, { entry, result });
      }
      changed();
      for (const listener of [...listeners]) listener(result);
      accountRefused(outcome);
      // no definite answer: the connection is not usable yet; the rest wait for the next trigger, in order
      if (replay === 'RETRYABLE_FAILURE') break;
    }
    return results;
  }

  function replay(only?: readonly string[]): Promise<readonly ReplayResult[]> {
    if (running !== undefined) {
      const { round, only: its } = running;
      const covered = (): boolean =>
        only === undefined ? its === undefined : only.every((id) => reached.has(id));
      // a round for everything, asked for while only some are sent, or a tap on one that the running
      // round does not come to, has its own round afterwards
      return round.then((results) => (covered() ? results : replay(only)));
    }
    const round = run(only).finally(() => {
      running = undefined;
    });
    running = { only, round };
    return round;
  }

  return Object.freeze({
    replay,
    onResult(listener: (result: ReplayResult) => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    onAccountRefused(listener: (refusal: AccountRefusal) => void) {
      refusals.add(listener);
      return () => {
        refusals.delete(listener);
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
      log.clear();
      tries.clear();
      untold.clear();
      remembered = undefined;
      changed();
    },
    answers() {
      return Object.freeze([...log.values()].map((l) => l.entry).sort((a, b) => b.seq - a.seq));
    },
    lastTry(operationId: string) {
      return tries.get(operationId);
    },
    wentOut(operationId: string) {
      return untold.has(operationId);
    },
    dismiss(operationId: string) {
      const held = log.get(operationId);
      if (held === undefined) return;
      log.delete(operationId);
      // FIX-TECH-015 third review MAJOR-1: removed here, the words are not handed back to the job's
      // screen either, and nothing of them is left in this tab's memory
      const key = held.entry.subjectId.toLowerCase();
      if (unseen.get(key)?.operationId === operationId) unseen.delete(key);
      changed();
    },
    restore(operationId: string) {
      const held = log.get(operationId);
      if (held === undefined || held.entry.replay === 'COMMITTED') return false;
      unseen.set(held.entry.subjectId.toLowerCase(), held.result);
      return true;
    },
    knownOwner() {
      const state = session.getState();
      if (remembered === undefined || state.status !== 'signed_in') return undefined;
      return remembered.epoch === (state.epoch ?? 0) ? remembered.id : undefined;
    },
    rememberOwner(ownerId: string) {
      if (ownerId !== '') remember(ownerId);
    },
    onChange(listener: () => void) {
      changes.add(listener);
      return () => {
        changes.delete(listener);
      };
    },
    holdsWords() {
      // FIX-TECH-015 (third review MINOR-1): every conflict or refusal is logged with its words when
      // it is answered, and an unseen answer only ever exists alongside its log entry (`take` leaves
      // the log, `dismiss` and `clear` remove both, `restore` reads the log), so the log alone says
      // whether this tab's memory holds words the device no longer keeps
      return [...log.values()].some((l) => l.entry.words !== null);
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
