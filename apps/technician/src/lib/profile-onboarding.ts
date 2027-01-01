import type {
  ApiClient,
  ClientState,
  CommandOutcome,
  Intent,
  RunCommandOptions,
  TechnicianResponse,
} from '@fixora/api-client';

import { type SendSession, runBound } from './owner';
import type { ActionIntent, ActionIntentStore, OwnerId } from './action-intents';
import { saysOnlyAccount } from './refusal';

/**
 * The technician's own first two onboarding steps (FIX-VS-003 section 7.5): start the profile on an
 * open slot of the company (`createTechnicianProfile`, FIX-SUP-002 D8) and submit it for review
 * (`submitTechnicianProfile`). Both are the server's decisions; the device only sends the stored
 * intent and maps the answer by state and code. Operations used: the two writes below.
 */
export const PROFILE_ACTION_OPERATIONS = Object.freeze([
  'createTechnicianProfile',
  'submitTechnicianProfile',
] as const);

export type ProfileAction = 'profile_start' | 'profile_submit';

type Caller = Pick<ApiClient, 'call'>;
type Renewal = SendSession;

/** The status the server holds between the start and the submit (the Supply onboarding machine). */
export const STARTED_STATUS: TechnicianResponse['status'] = 'PROFILE_STARTED';

/** The status of a slot no one has started. */
const UNCLAIMED_STATUS: TechnicianResponse['status'] = 'INVITED';

/** Whether the server's record is waiting for the technician's own submit. */
export function awaitsSubmit(technician: Pick<TechnicianResponse, 'status'>): boolean {
  return technician.status === STARTED_STATUS;
}

/** The store subject of a step: the step and the technician id, so no other intent shares it. */
export const subjectOf = (action: ProfileAction, technicianId: string): string =>
  `${action}:${technicianId}`;

/**
 * Begins (or takes up again) the intent of one step at the version the server just showed. A stored
 * intent of the same step for another version is moot, so it is dropped: had it reached the server,
 * the slot would no longer be open (start) or the record no longer started (submit), and the screen
 * would not offer this step at this version. Only the owner's intent is ever taken up or dropped
 * (FIX-TECH-OWNER-BIND); with no owner known nothing is begun. `unreadable`: the device cannot say
 * what it keeps, so nothing is begun and nothing is dropped.
 */
export function beginStep(
  store: ActionIntentStore,
  ownerId: OwnerId,
  action: ProfileAction,
  technicianId: string,
  version: number,
): ActionIntent | 'unreadable' | undefined {
  const subject = subjectOf(action, technicianId);
  const payload = { expected_version: version };
  let begun = store.begin(subject, ownerId, action, payload);
  if (begun.kind === 'blocked') {
    const other = store.peek(subject, ownerId);
    if (other === undefined) return store.canRead() ? undefined : 'unreadable';
    // a send of a LATER version was made on a newer screen: this one is out of date and drops nothing
    if (Number(other.payload.expected_version) > version) return undefined;
    if (store.standing(ownerId, other.idempotencyKey) === 'unsure') return 'unreadable';
    store.resolve(subject, ownerId, other.idempotencyKey);
    begun = store.begin(subject, ownerId, action, payload);
  }
  if (begun.kind === 'unreadable') return 'unreadable';
  return begun.kind === 'intent' ? begun.intent : undefined;
}

/**
 * Drops the owner's stored steps the server's fresh record shows to be over: a submit of a record that
 * no longer waits for one, a start of a record that is already this person's and started. Both answers
 * may have been lost, and the screen then has no control left that would ask again. A step the server
 * still offers, or says nothing about, is kept.
 */
export function dropFinishedSteps(
  store: Pick<ActionIntentStore, 'list' | 'resolve'>,
  ownerId: OwnerId,
  mine: readonly Pick<TechnicianResponse, 'id' | 'status'>[],
): void {
  const kept = new Map(
    store.list(ownerId).map((intent) => [intent.subjectId, intent.idempotencyKey] as const),
  );
  for (const technician of mine) {
    const over: ProfileAction[] = [];
    if (technician.status !== UNCLAIMED_STATUS) {
      over.push('profile_start');
      if (!awaitsSubmit(technician)) over.push('profile_submit');
    }
    for (const action of over) {
      const subject = subjectOf(action, technician.id);
      const key = kept.get(subject);
      if (key !== undefined) store.resolve(subject, ownerId, key);
    }
  }
}

/** The send of one stored intent: the stored version goes out unchanged, with the stored key, on every retry. */
export function sendStep(
  api: Caller,
  session: Renewal,
  technicianId: string,
  intent: ActionIntent,
  options: RunCommandOptions = {},
): Promise<CommandOutcome<TechnicianResponse>> {
  const key: Intent = {
    idempotencyKey: intent.idempotencyKey,
    correlationId: intent.correlationId,
  };
  const version = intent.payload.expected_version;
  const body = { expected_version: typeof version === 'number' ? version : Number.NaN };
  return runBound<TechnicianResponse>(
    session,
    (next) => {
      // a damaged stored payload is never sent
      if (!Number.isSafeInteger(body.expected_version)) {
        return Promise.resolve({
          ok: false as const,
          failure: { kind: 'malformed' as const, status: 0, correlationId: next.correlationId },
        });
      }
      const input = {
        params: { technicianId },
        body,
        idempotencyKey: next.idempotencyKey,
        correlationId: next.correlationId,
      };
      return intent.action === 'profile_submit'
        ? api.call('submitTechnicianProfile', input)
        : api.call('createTechnicianProfile', input);
    },
    { ...options, intent: key },
  );
}

export type StepSettled =
  /** The server did it; its record is the answer shown next. */
  | { readonly kind: 'done'; readonly technician: TechnicianResponse }
  /**
   * A conflict (the slot was claimed by someone else, the version changed, the state moved on) or a
   * 422: nothing was done. The screen reads the state again once and says so.
   */
  | { readonly kind: 'refused' }
  | { readonly kind: 'forbidden' }
  /**
   * The session was refused (401) after the one renewal: nothing was done. The app's in-place
   * sign-in takes over; the key is kept, so the press after signing in again reuses it.
   */
  | { readonly kind: 'expired' }
  /** No answer could be had (outage, timeout, offline): NOT final, the key is kept. */
  | { readonly kind: 'unconfirmed' }
  | { readonly kind: 'failed'; readonly state: ClientState; readonly reference: string };

const NO_ANSWER: ReadonlySet<string> = new Set([
  'timeout',
  'offline',
  'unavailable',
  'in_progress',
  'rate_limited',
  'provider_unavailable',
  // an outcome this app cannot read (malformed 2xx, ambiguous 5xx, abort) is UNKNOWN: the key stays
  'unexpected',
  'aborted',
]);

export function settleStep(outcome: CommandOutcome<TechnicianResponse>): StepSettled {
  if (outcome.ok) return { kind: 'done', technician: outcome.data };
  const { failure, state } = outcome;
  if (state === 'conflict' || (failure.kind === 'api' && failure.status === 422)) {
    return { kind: 'refused' };
  }
  if (state === 'forbidden') return { kind: 'forbidden' };
  if (state === 'session_expired') return { kind: 'expired' };
  if (NO_ANSWER.has(state)) return { kind: 'unconfirmed' };
  return { kind: 'failed', state, reference: failure.correlationId };
}

/**
 * Only a definitive answer of the step resolves the stored intent; "no answer" and a refused
 * session keep the key for another try.
 */
export const resolvesStep = (settled: StepSettled): boolean =>
  settled.kind !== 'unconfirmed' && settled.kind !== 'expired' && !saysOnlyAccount(settled);
