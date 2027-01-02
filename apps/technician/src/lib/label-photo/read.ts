import {
  type ApiClient,
  type ApiFailure,
  type ApiResult,
  type CommandOutcome,
  type EquipmentLabelReadResponse,
  classifyFailure,
  createCorrelation,
} from '@fixora/api-client';

import { type SendSession, ownerAllows, runBound } from '../owner';
import { type AccountRefusal, accountRefusalOf } from '../refusal';

/**
 * Reading a part or equipment label from a photo (FIX-TECH-023). A read is a suggestion for the part
 * form: nothing here records a part, and every ending leaves typing as it was. The photo is sent once
 * and is kept nowhere: not on the device, not in the offline queue and not as evidence.
 */
export const LABEL_PHOTO_OPERATIONS = Object.freeze(['readEquipmentLabelAsTechnician'] as const);

/** The fields of the part form a label can fill, by their names in the form's draft. */
export type LabelField = 'manufacturer' | 'modelNumber' | 'serialNumber';
export const LABEL_FIELDS: readonly LabelField[] = Object.freeze([
  'manufacturer',
  'modelNumber',
  'serialNumber',
]);

export interface Suggestion {
  readonly value: string;
  /** The reader was not certain of every character: the person is told to look twice. */
  readonly unsure: boolean;
}
/** `null`: not on the photo. */
export type Suggestions = Readonly<Record<LabelField, Suggestion | null>>;

/** Why there is nothing to suggest. Each has its own words in the panel. */
export type LabelProblem =
  | 'unreadable'
  | 'nothing_found'
  | 'refused_picture'
  /** The homeowner has not allowed photos, or took it back (D-7): the technician cannot change it. */
  | 'not_allowed'
  | 'offline'
  | 'too_many'
  | 'day_full'
  | 'failed';

export type LabelOutcome =
  | { readonly kind: 'read'; readonly found: Suggestions }
  | {
      readonly kind: 'problem';
      readonly problem: LabelProblem;
      readonly retryAfterMs?: number | undefined;
    }
  /** Fixora reads no label for this person on this job now: the offer goes away (D-7). */
  | { readonly kind: 'not_available' }
  /** Cancelled, left, or another person is signed in: nothing of the answer is used. */
  | { readonly kind: 'cancelled' };

const suggestion = (field: EquipmentLabelReadResponse['model']): Suggestion | null =>
  field === null ? null : { value: field.value, unsure: field.confidence !== 'CLEAR' };

const problem = (name: LabelProblem, retryAfterMs?: number): LabelOutcome => ({
  kind: 'problem',
  problem: name,
  ...(retryAfterMs === undefined ? {} : { retryAfterMs }),
});

const CANCELLED: LabelOutcome = Object.freeze({ kind: 'cancelled' });

/** What a failure means, by the server's code first. */
function failureOutcome(failure: ApiFailure): LabelOutcome {
  switch (failure.kind === 'api' ? failure.code : undefined) {
    case 'DIAGNOSIS_LABEL_READING_NOT_AVAILABLE':
    case 'DIAGNOSIS_LABEL_PURPOSE_NOT_PERMITTED':
      return { kind: 'not_available' };
    case 'DIAGNOSIS_MEDIA_CONSENT_REQUIRED':
      return problem('not_allowed');
    case 'DIAGNOSIS_LABEL_DAY_LIMIT_REACHED':
      return problem('day_full');
    case 'DIAGNOSIS_LABEL_PHOTO_REFUSED':
    case 'API_BODY_TOO_LARGE':
      return problem('refused_picture');
    default:
  }
  switch (classifyFailure(failure)) {
    case 'aborted':
      return CANCELLED;
    case 'forbidden':
      return { kind: 'not_available' };
    case 'offline':
      return problem('offline');
    case 'rate_limited':
      return problem('too_many', failure.kind === 'api' ? failure.retryAfterMs : undefined);
    default:
      return problem('failed');
  }
}

export function labelOutcome(outcome: CommandOutcome<EquipmentLabelReadResponse>): LabelOutcome {
  if (!outcome.ok) return failureOutcome(outcome.failure);
  if (outcome.data.outcome !== 'READ') return problem('unreadable');
  const { make, model, serial_number: serial } = outcome.data;
  if (make === null && model === null && serial === null) return problem('nothing_found');
  return {
    kind: 'read',
    found: {
      manufacturer: suggestion(make),
      modelNumber: suggestion(model),
      serialNumber: suggestion(serial),
    },
  };
}

/**
 * One press is one paid read (D-5): a new key every time and never a second attempt by itself, not
 * after a lost connection, a timeout or a 503.
 */
export async function sendLabelRead(
  api: Pick<ApiClient, 'call'>,
  session: SendSession,
  workOrderId: string,
  photoBase64: string,
  signal: AbortSignal,
): Promise<CommandOutcome<EquipmentLabelReadResponse>> {
  return runBound<EquipmentLabelReadResponse>(
    session,
    (intent): Promise<ApiResult<EquipmentLabelReadResponse>> =>
      api.call('readEquipmentLabelAsTechnician', {
        params: { workOrderId },
        body: { purpose: 'WORK_ORDER_EQUIPMENT', photo_base64: photoBase64 },
        idempotencyKey: intent.idempotencyKey,
        correlationId: intent.correlationId,
        signal,
      }),
    { attempts: 1 },
  );
}

/** What the parts screen gives the panel: one photo in, one meaning out. */
export type ReadLabel = (photoBase64: string, signal: AbortSignal) => Promise<LabelOutcome>;

/**
 * The read as the parts screen makes it: the person signed in is read again right before the photo
 * goes out (G-OWNER-BIND-2). When it is somebody else, or nobody knows after a renewal, the screen
 * starts over and nothing is sent. An account refusal heard on the way is handed to the screen, which
 * then shows nothing of the job.
 */
export async function readLabelFor(options: {
  readonly api: Pick<ApiClient, 'call'>;
  readonly bound: SendSession;
  readonly ownerId: string;
  readonly workOrderId: string;
  readonly startOver: () => void;
  readonly onRefused: (refusal: AccountRefusal) => void;
  readonly photoBase64: string;
  readonly signal: AbortSignal;
}): Promise<LabelOutcome> {
  const { api, bound, ownerId, workOrderId, startOver, onRefused, photoBase64, signal } = options;
  let refused: LabelOutcome = CANCELLED;
  const ended = (): boolean => signal.aborted;
  // a read the person has already ended may not reset their screen
  const again = (): void => {
    if (!ended()) startOver();
  };
  const hear = (answer: Parameters<typeof accountRefusalOf>[0]): void => {
    const refusal = accountRefusalOf(answer);
    if (refusal !== undefined && !ended()) onRefused(refusal);
  };
  const gate = await ownerAllows(
    api,
    bound,
    ownerId,
    createCorrelation().correlationId,
    {
      other: again,
      failed: (failure) => {
        refused = failureOutcome(failure);
        hear({ ok: false, failure });
      },
      failedAfterRenewal: again,
    },
    // nothing of a read is stored on this device, so there is no kept send that could have gone
    { still: () => true, gone: () => undefined },
  );
  if (gate === undefined || ended()) return refused;
  const outcome = await sendLabelRead(api, gate.session, workOrderId, photoBase64, signal);
  if (gate.stopped()) return refused;
  hear(outcome);
  return ended() ? CANCELLED : labelOutcome(outcome);
}

/** What the form's three fields hold. */
export type LabelTexts = Readonly<Record<LabelField, string>>;

/**
 * What a read puts into the form (D-4): a found value goes into an empty field, or over what an
 * earlier photo put there. Typed or corrected text stays, and so does the field the person is in.
 */
export function fillFrom(
  found: Suggestions,
  current: LabelTexts,
  byPhoto: Partial<LabelTexts>,
  busyField: LabelField | undefined,
): Partial<Record<LabelField, string>> {
  const fill: Partial<Record<LabelField, string>> = {};
  for (const field of LABEL_FIELDS) {
    const value = found[field]?.value;
    if (value === undefined || field === busyField) continue;
    const text = current[field];
    if (text.trim() === '' || text === byPhoto[field]) fill[field] = value;
  }
  return fill;
}
