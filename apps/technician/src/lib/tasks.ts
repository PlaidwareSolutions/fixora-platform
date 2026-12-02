import {
  type ApiClient,
  type ApiFailure,
  type ApiResult,
  type CommandOutcome,
  type Intent,
  type RunCommandOptions,
  type WorkOrderCommandResponse,
  classifyFailure,
} from '@fixora/api-client';

import { type SendSession, runBound } from './owner';
import type { TaskIntent } from './task-intents';
import { serverHeldText } from './text-bound';

/**
 * "Tasks done on this job" (FIX-TECH-022): the work tasks of a job as Service Execution holds them
 * and the one write that records a task. This module reads the server's answers through an allowlist
 * and decides nothing: whether a task may be recorded now, and the scope version it is recorded under,
 * are the server's `can_record_task` and `scope_version_id` (D-3, computed by the command's own rule),
 * and every refusal is read by its code (section 3 of the plan). No work-order state is named and
 * nothing of money is read (OD-W5-04). Tasks are append-only: there is no correction.
 */
export const TASKS_OPERATIONS = Object.freeze([
  'getWorkTasksAsTechnician',
  'recordWorkTask',
] as const);

type Caller = Pick<ApiClient, 'call'>;

/**
 * The contract's bound of `WorkTaskRequest.description` (held once here; `tasks.test.ts` checks it
 * EQUALS the published contract, `contracts/generated/api/openapi.json`, so it cannot drift).
 */
export const MAX_TASK = 4000;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

type Raw = Record<string, unknown>;
const isRecord = (value: unknown): value is Raw =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
const own = (from: Raw, key: string): unknown => (Object.hasOwn(from, key) ? from[key] : undefined);
const isId = (value: unknown): value is string => typeof value === 'string' && UUID.test(value);
const isInstant = (value: unknown): value is string =>
  typeof value === 'string' && !Number.isNaN(Date.parse(value));
const sameId = (a: unknown, b: string): boolean =>
  typeof a === 'string' && a.toLowerCase() === b.toLowerCase();

/** One task as the screen shows it. Nothing else of the row is copied. */
export interface TaskView {
  readonly id: string;
  readonly description: string;
  readonly completedAt: string;
}

export interface TasksView {
  readonly workOrderId: string;
  /** In the server's order. */
  readonly tasks: readonly TaskView[];
  /** The work-order version the command compares (its `expected_version`). */
  readonly version: number;
  /**
   * The server's answer: a task may be recorded now. Only the exact boolean true, with a usable
   * version and a scope version id, opens the form.
   */
  readonly canRecord: boolean;
  /** The scope version the server says a task is recorded under now; null when none may be. */
  readonly scopeVersionId: string | null;
}

export type TasksAnswer =
  | { readonly kind: 'tasks'; readonly view: TasksView }
  /** Any 403 or 404: not this caller's (not theirs, ended, a refused record, unknown: one answer). */
  | { readonly kind: 'refused' }
  /** The server answered 200 with a body this app cannot trust: nothing is shown. */
  | { readonly kind: 'unreadable' };

function taskOf(value: unknown, workOrderId: string): TaskView | undefined {
  if (!isRecord(value)) return undefined;
  const id = own(value, 'id');
  const description = serverHeldText(own(value, 'description'), MAX_TASK);
  const completedAt = own(value, 'completed_at');
  if (!isId(id) || description === undefined || !isInstant(completedAt)) return undefined;
  if (!sameId(own(value, 'work_order_id'), workOrderId)) return undefined;
  if (!isId(own(value, 'scope_version_id'))) return undefined;
  return Object.freeze({ id, description, completedAt });
}

/**
 * The read as an allowlist. A body naming another work order, or holding a task this app cannot read
 * whole, is unreadable as a whole: a task is never dropped silently.
 */
export function parseTasks(raw: unknown, workOrderId: string): TasksAnswer {
  if (!isRecord(raw)) return { kind: 'unreadable' };
  const id = own(raw, 'work_order_id');
  if (typeof id !== 'string' || !sameId(id, workOrderId)) return { kind: 'unreadable' };
  const rows = own(raw, 'tasks');
  if (!Array.isArray(rows)) return { kind: 'unreadable' };
  const tasks: TaskView[] = [];
  for (const row of rows as unknown[]) {
    const task = taskOf(row, workOrderId);
    if (task === undefined) return { kind: 'unreadable' };
    tasks.push(task);
  }
  const version = own(raw, 'work_order_version');
  const usableVersion =
    typeof version === 'number' && Number.isSafeInteger(version) && version >= 1;
  const named = own(raw, 'scope_version_id');
  // read as untrusted: only the exact boolean true, a usable version and a named scope version open
  // the form; the version is kept only when the form is offered
  const canRecord = usableVersion && own(raw, 'can_record_task') === true && isId(named);
  return {
    kind: 'tasks',
    view: Object.freeze({
      workOrderId: id,
      // the requirement's newest first: the server lists oldest first (completed time, then id)
      tasks: Object.freeze(tasks.reverse()),
      version: usableVersion ? version : 0,
      canRecord,
      scopeVersionId: canRecord ? named : null,
    }),
  };
}

/** One read of the tasks. Any 403 or 404 is the neutral refusal; every other failure stays a failure. */
export async function loadTasks(
  api: Caller,
  workOrderId: string,
  correlationId: string,
): Promise<ApiResult<TasksAnswer>> {
  const answer = await api.call('getWorkTasksAsTechnician', {
    params: { workOrderId },
    correlationId,
  });
  if (answer.ok) return { ...answer, data: parseTasks(answer.data, workOrderId) };
  const state = classifyFailure(answer.failure);
  if (state === 'forbidden' || state === 'not_found') {
    return { ok: true, status: 200, replayed: false, correlationId, data: { kind: 'refused' } };
  }
  return answer;
}

/** The send of one stored intent: the stored body goes out unchanged, with the stored key, on every retry. */
export function sendTask(
  api: Caller,
  session: SendSession,
  intent: TaskIntent,
  options: RunCommandOptions = {},
): Promise<CommandOutcome<WorkOrderCommandResponse>> {
  const key: Intent = {
    idempotencyKey: intent.idempotencyKey,
    correlationId: intent.correlationId,
  };
  const { body } = intent;
  return runBound<WorkOrderCommandResponse>(
    session,
    (next) =>
      api.call('recordWorkTask', {
        params: { workOrderId: intent.workOrderId },
        body: {
          expected_version: body.expected_version,
          scope_version_id: body.scope_version_id,
          description: body.description,
          completed_at: body.completed_at,
        },
        idempotencyKey: next.idempotencyKey,
        correlationId: next.correlationId,
      }),
    { ...options, intent: key },
  );
}

/** What the screen shows once the server has answered (or could not be reached). Section 3 of the plan. */
export type TaskSettled =
  | { readonly kind: 'saved' }
  /** 403 or 404: not this caller's to write (one answer, no reason claimed). Nothing was saved. */
  | { readonly kind: 'forbidden' }
  /** `SERVICE_WRITE_NOT_ALLOWED_IN_STATE`: no task may be recorded on the job now. Nothing was saved. */
  | { readonly kind: 'not_now' }
  /** A version, scope-approval or other conflict: the job changed. Nothing was saved. */
  | { readonly kind: 'changed' }
  /** A 400: the fields the server named, when it named any this app can put in words. */
  | { readonly kind: 'invalid'; readonly fields: readonly NamedTaskField[] }
  /** The key was already used for another body: this request saved nothing. */
  | { readonly kind: 'key_reused' }
  /** Fixora answered that it could not take the request now: NOT saved, the key is kept. */
  | { readonly kind: 'not_delivered' }
  /** No answer could be had: it may or may not have been saved, the key is kept. */
  | { readonly kind: 'unconfirmed' }
  /** Refused by the pipeline before any route ran (`API_ACTOR_NOT_REGISTERED`): nothing was saved. */
  | { readonly kind: 'refused' }
  /** An answer this table does not know: unknown, the key is KEPT, with the support reference. */
  | { readonly kind: 'failed'; readonly state: string; readonly reference: string };

/** The request fields a person can act on, in plain words; any other name is not shown. */
export type NamedTaskField = 'description' | 'completed_at' | 'scope_version_id';
const NAMED: readonly string[] = ['description', 'completed_at', 'scope_version_id'];

function namedFields(failure: ApiFailure): readonly NamedTaskField[] {
  if (failure.kind !== 'api' || !Object.hasOwn(failure.details, 'fields')) return [];
  const listed = failure.details.fields;
  if (!Array.isArray(listed)) return [];
  return Object.freeze(
    [...new Set(listed as unknown[])].filter(
      (f): f is NamedTaskField => typeof f === 'string' && NAMED.includes(f),
    ),
  );
}

/** Only these leave the outcome unknown (the request may have been taken). */
const UNKNOWN: ReadonlySet<string> = new Set([
  'timeout',
  'offline',
  'in_progress',
  'unexpected',
  'aborted',
]);
/** The server answered that it did not take the request (FIX-TECH-008 review m1). */
const NOT_TAKEN: ReadonlySet<string> = new Set([
  'unavailable',
  'rate_limited',
  'session_expired',
  'provider_unavailable',
]);
const REFUSED_BEFORE_ROUTE: ReadonlySet<string> = new Set(['not_registered']);

export function settleTask(outcome: CommandOutcome<WorkOrderCommandResponse>): TaskSettled {
  if (outcome.ok) return { kind: 'saved' };
  const { failure, state } = outcome;
  const code = failure.kind === 'api' ? failure.code : '';
  // a commit whose outcome the database could not report is UNKNOWN, whatever its status says
  if (code === 'DATABASE_COMMIT_UNKNOWN' || UNKNOWN.has(state)) return { kind: 'unconfirmed' };
  if (code === 'SERVICE_WRITE_NOT_ALLOWED_IN_STATE') return { kind: 'not_now' };
  if (state === 'forbidden' || state === 'not_found') return { kind: 'forbidden' };
  if (state === 'key_reused' || code === 'SERVICE_IDEMPOTENCY_MISMATCH') {
    return { kind: 'key_reused' };
  }
  // SERVICE_SCOPE_APPROVAL_REQUIRED and SERVICE_PRECONDITION_NOT_MET are conflicts: the job changed
  if (state === 'conflict' || code === 'SERVICE_SCOPE_APPROVAL_REQUIRED') {
    return { kind: 'changed' };
  }
  if (state === 'validation') return { kind: 'invalid', fields: namedFields(failure) };
  if (NOT_TAKEN.has(state)) return { kind: 'not_delivered' };
  if (REFUSED_BEFORE_ROUTE.has(state)) return { kind: 'refused' };
  return { kind: 'failed', state, reference: failure.correlationId };
}

/**
 * Only a definitive answer resolves the intent; "no answer", "not taken" and an answer this table
 * does not know keep the key for another try (never resent by itself).
 */
export const resolvesTask = (settled: TaskSettled): boolean =>
  settled.kind !== 'unconfirmed' && settled.kind !== 'not_delivered' && settled.kind !== 'failed';

/** Every definitive refusal: nothing was saved and the typed words are kept for the person. */
export const isTaskRefusal = (settled: TaskSettled): boolean =>
  settled.kind !== 'saved' && resolvesTask(settled);
