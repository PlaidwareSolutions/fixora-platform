import {
  type ApiClient,
  type ApiFailure,
  type ApiResult,
  type CommandOutcome,
  type Intent,
  type RunCommandOptions,
  type WorkOrderCommandResponse,
  classifyFailure,
  runCommand,
} from '@fixora/api-client';
import type { SessionController } from '@fixora/auth-client';

import type { PartBody, PartIntent } from './part-intents';
import { codePoints, serverHeldText } from './text-bound';

/**
 * "Parts used on this job" (FIX-TECH-011): the installed parts of a job as Service Execution holds
 * them, superseded ones included (invariant 6), and the one write that records a part. This module
 * reads the server's answers through an allowlist and decides nothing: whether a part may be
 * recorded now and which parts may be corrected are the server's `can_record_part` and
 * `correctable_part_ids` (D-3, computed by the command's own rule), and every refusal is read by its
 * code (section 3 of the plan). No work-order state is named and nothing of money is read (OD-W5-04).
 */
export const PARTS_OPERATIONS = Object.freeze([
  'getInstalledPartsAsTechnician',
  'recordInstalledPart',
] as const);

type Caller = Pick<ApiClient, 'call'>;
type Renewal = Pick<SessionController, 'withRenewal'>;

/**
 * The contract's bounds of `InstalledPartRequest` (held once here; `parts.test.ts` checks each EQUALS
 * the published contract, `contracts/generated/api/openapi.json`, so they cannot drift): the words
 * of the part, the maker, model and serial number, and the largest quantity the server takes.
 */
export const MAX_DESCRIPTION = 4000;
export const MAX_DETAIL = 200;
export const MAX_QUANTITY = 2_147_483_647;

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

/** One part as the screen shows it. Nothing else of the row is copied. */
export interface PartView {
  readonly id: string;
  readonly description: string;
  readonly quantity: number;
  readonly manufacturer: string | null;
  readonly modelNumber: string | null;
  readonly serialNumber: string | null;
  readonly installedAt: string;
  /** The part this one corrects, as the server links it; null for a first record. */
  readonly corrects: string | null;
}

export interface PartsView {
  readonly workOrderId: string;
  /** In the server's order. */
  readonly parts: readonly PartView[];
  /** The work-order version the command compares (its `expected_version`). */
  readonly version: number;
  /** The server's answer: a part may be recorded now. Only the exact boolean true opens the form. */
  readonly canRecord: boolean;
  /** The parts the server says a correction may name (empty when none may be recorded). */
  readonly correctable: readonly string[];
}

export type PartsAnswer =
  | { readonly kind: 'parts'; readonly view: PartsView }
  /** Any 403 or 404: not this caller's (not theirs, ended, a refused record, unknown: one answer). */
  | { readonly kind: 'refused' }
  /** The server answered 200 with a body this app cannot trust: nothing is shown. */
  | { readonly kind: 'unreadable' };

/** An optional detail as the server holds it: null, or a text the server could have stored. */
function detailOf(value: unknown): string | null | undefined {
  if (value === null) return null;
  return serverHeldText(value, MAX_DETAIL);
}

function partOf(value: unknown, workOrderId: string): PartView | undefined {
  if (!isRecord(value)) return undefined;
  const id = own(value, 'id');
  const description = serverHeldText(own(value, 'description'), MAX_DESCRIPTION);
  const quantity = own(value, 'quantity');
  const installedAt = own(value, 'installed_at');
  const corrects = own(value, 'supersedes_installed_part_id');
  const manufacturer = detailOf(own(value, 'manufacturer'));
  const modelNumber = detailOf(own(value, 'model_number'));
  const serialNumber = detailOf(own(value, 'serial_number'));
  if (!isId(id) || description === undefined || !isInstant(installedAt)) return undefined;
  if (typeof quantity !== 'number' || !Number.isSafeInteger(quantity) || quantity < 1) {
    return undefined;
  }
  if (manufacturer === undefined || modelNumber === undefined || serialNumber === undefined) {
    return undefined;
  }
  if (!sameId(own(value, 'work_order_id'), workOrderId)) return undefined;
  if (corrects !== null && !isId(corrects)) return undefined;
  const task = own(value, 'work_task_id');
  if (task !== null && !isId(task)) return undefined;
  return Object.freeze({
    id,
    description,
    quantity,
    manufacturer,
    modelNumber,
    serialNumber,
    installedAt,
    corrects,
  });
}

/**
 * The read as an allowlist. A body naming another work order, holding a part this app cannot read
 * whole, or a correction naming a part the list does not hold, is unreadable as a whole: a part is
 * never dropped silently and no link of the history is invented.
 */
export function parseParts(raw: unknown, workOrderId: string): PartsAnswer {
  if (!isRecord(raw)) return { kind: 'unreadable' };
  const id = own(raw, 'work_order_id');
  if (typeof id !== 'string' || !sameId(id, workOrderId)) return { kind: 'unreadable' };
  const rows = own(raw, 'parts');
  if (!Array.isArray(rows)) return { kind: 'unreadable' };
  const parts: PartView[] = [];
  for (const row of rows as unknown[]) {
    const part = partOf(row, workOrderId);
    if (part === undefined) return { kind: 'unreadable' };
    parts.push(part);
  }
  const known = new Set(parts.map((p) => p.id.toLowerCase()));
  if (parts.some((p) => p.corrects !== null && !known.has(p.corrects.toLowerCase()))) {
    return { kind: 'unreadable' };
  }
  const version = own(raw, 'work_order_version');
  const usableVersion =
    typeof version === 'number' && Number.isSafeInteger(version) && version >= 1;
  // read as untrusted: only the exact boolean true (and a usable version) opens the form
  const canRecord = usableVersion && own(raw, 'can_record_part') === true;
  const listed = own(raw, 'correctable_part_ids');
  const correctable =
    canRecord && Array.isArray(listed)
      ? parts.filter((p) => (listed as unknown[]).some((v) => sameId(v, p.id))).map((p) => p.id)
      : [];
  return {
    kind: 'parts',
    view: Object.freeze({
      workOrderId: id,
      parts: Object.freeze(parts),
      version: usableVersion ? version : 0,
      canRecord,
      correctable: Object.freeze(correctable),
    }),
  };
}

/** The parts that a later part corrects, as the server links them (a display of its history). */
export function correctedIds(parts: readonly PartView[]): ReadonlySet<string> {
  return new Set(parts.flatMap((p) => (p.corrects === null ? [] : [p.corrects])));
}

/** One read of the parts. Any 403 or 404 is the neutral refusal; every other failure stays a failure. */
export async function loadParts(
  api: Caller,
  workOrderId: string,
  correlationId: string,
): Promise<ApiResult<PartsAnswer>> {
  const answer = await api.call('getInstalledPartsAsTechnician', {
    params: { workOrderId },
    correlationId,
  });
  if (answer.ok) return { ...answer, data: parseParts(answer.data, workOrderId) };
  const state = classifyFailure(answer.failure);
  if (state === 'forbidden' || state === 'not_found') {
    return { ok: true, status: 200, replayed: false, correlationId, data: { kind: 'refused' } };
  }
  return answer;
}

/** What a typed quantity would be refused for before any send (the contract: a whole number 1 to MAX). */
export type QuantityProblem = 'missing' | 'not_whole' | 'too_large';

/** The quantity as the server takes it, or the problem; digits only, no sign, no decimal point. */
export function readQuantity(
  text: string,
): { readonly quantity: number } | { readonly problem: QuantityProblem } {
  const typed = text.trim();
  if (typed === '') return { problem: 'missing' };
  if (!/^[0-9]+$/.test(typed)) return { problem: 'not_whole' };
  const value = Number(typed);
  if (value < 1) return { problem: 'not_whole' };
  if (value > MAX_QUANTITY) return { problem: 'too_large' };
  return { quantity: value };
}

/** An optional detail before any send: absent when nothing but spaces is typed, else its count. */
export function detailProblem(text: string): 'too_long' | undefined {
  if (text.trim() === '') return undefined;
  return codePoints(text) > MAX_DETAIL ? 'too_long' : undefined;
}

/** The detail as sent: null when nothing but spaces is typed (never an empty text), else exactly as typed. */
export const detailValue = (text: string): string | null => (text.trim() === '' ? null : text);

const sessionExpired = (answer: ApiResult<unknown>): boolean =>
  !answer.ok && classifyFailure(answer.failure) === 'session_expired';

/** The send of one stored intent: the stored body goes out unchanged, with the stored key, on every retry. */
export function sendPart(
  api: Caller,
  session: Renewal,
  intent: PartIntent,
  options: RunCommandOptions = {},
): Promise<CommandOutcome<WorkOrderCommandResponse>> {
  const key: Intent = {
    idempotencyKey: intent.idempotencyKey,
    correlationId: intent.correlationId,
  };
  const body: PartBody = intent.body;
  return runCommand<WorkOrderCommandResponse>(
    (next) =>
      session.withRenewal(
        () =>
          api.call('recordInstalledPart', {
            params: { workOrderId: intent.workOrderId },
            body: {
              expected_version: body.expected_version,
              description: body.description,
              quantity: body.quantity,
              installed_at: body.installed_at,
              manufacturer: body.manufacturer,
              model_number: body.model_number,
              serial_number: body.serial_number,
              supersedes_installed_part_id: body.supersedes_installed_part_id,
            },
            idempotencyKey: next.idempotencyKey,
            correlationId: next.correlationId,
          }),
        sessionExpired,
      ),
    { ...options, intent: key },
  );
}

/** What the screen shows once the server has answered (or could not be reached). Section 3 of the plan. */
export type PartSettled =
  | { readonly kind: 'saved' }
  /** 403 or 404: not this caller's to write (one answer, no reason claimed). Nothing was saved. */
  | { readonly kind: 'forbidden' }
  /** `SERVICE_WRITE_NOT_ALLOWED_IN_STATE`: no part may be recorded on the job now. Nothing was saved. */
  | { readonly kind: 'not_now' }
  /** The corrected part is already corrected or no longer listed. Nothing was saved. */
  | { readonly kind: 'correction_stale' }
  /** A version or other conflict: the job changed. Nothing was saved. */
  | { readonly kind: 'changed' }
  /** A 400: the fields the server named, when it named any this app can put in words. */
  | { readonly kind: 'invalid'; readonly fields: readonly NamedField[] }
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
export type NamedField =
  | 'description'
  | 'quantity'
  | 'installed_at'
  | 'manufacturer'
  | 'model_number'
  | 'serial_number'
  | 'supersedes_installed_part_id';
const NAMED: readonly string[] = [
  'description',
  'quantity',
  'installed_at',
  'manufacturer',
  'model_number',
  'serial_number',
  'supersedes_installed_part_id',
];

function namedFields(failure: ApiFailure): readonly NamedField[] {
  if (failure.kind !== 'api' || !Object.hasOwn(failure.details, 'fields')) return [];
  const listed = failure.details.fields;
  if (!Array.isArray(listed)) return [];
  return Object.freeze(
    [...new Set(listed as unknown[])].filter(
      (f): f is NamedField => typeof f === 'string' && NAMED.includes(f),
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
/** The two reasons the corrected row is refused (`details.precondition`). */
const STALE_CORRECTION: ReadonlySet<string> = new Set([
  'SUPERSEDED_ROW_UNKNOWN',
  'ROW_ALREADY_SUPERSEDED',
]);

export function settlePart(outcome: CommandOutcome<WorkOrderCommandResponse>): PartSettled {
  if (outcome.ok) return { kind: 'saved' };
  const { failure, state } = outcome;
  const code = failure.kind === 'api' ? failure.code : '';
  // a commit whose outcome the database could not report is UNKNOWN, whatever its status says
  if (code === 'DATABASE_COMMIT_UNKNOWN' || UNKNOWN.has(state)) return { kind: 'unconfirmed' };
  if (code === 'SERVICE_WRITE_NOT_ALLOWED_IN_STATE') return { kind: 'not_now' };
  if (code === 'SERVICE_PRECONDITION_NOT_MET' && failure.kind === 'api') {
    const reason = Object.hasOwn(failure.details, 'precondition')
      ? failure.details.precondition
      : undefined;
    return typeof reason === 'string' && STALE_CORRECTION.has(reason)
      ? { kind: 'correction_stale' }
      : { kind: 'changed' };
  }
  if (state === 'forbidden' || state === 'not_found') return { kind: 'forbidden' };
  if (state === 'key_reused' || code === 'SERVICE_IDEMPOTENCY_MISMATCH') {
    return { kind: 'key_reused' };
  }
  if (state === 'conflict') return { kind: 'changed' };
  if (state === 'validation') return { kind: 'invalid', fields: namedFields(failure) };
  if (NOT_TAKEN.has(state)) return { kind: 'not_delivered' };
  if (REFUSED_BEFORE_ROUTE.has(state)) return { kind: 'refused' };
  return { kind: 'failed', state, reference: failure.correlationId };
}

/**
 * Only a definitive answer resolves the intent; "no answer", "not taken" and an answer this table
 * does not know keep the key for another try (never resent by itself).
 */
export const resolvesPart = (settled: PartSettled): boolean =>
  settled.kind !== 'unconfirmed' && settled.kind !== 'not_delivered' && settled.kind !== 'failed';

/** Every definitive refusal: nothing was saved and the typed words are kept for the person. */
export const isRefusal = (settled: PartSettled): boolean =>
  settled.kind !== 'saved' && resolvesPart(settled);
