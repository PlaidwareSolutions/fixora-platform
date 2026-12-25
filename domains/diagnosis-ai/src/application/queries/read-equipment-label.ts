import { AUTH_FORBIDDEN } from '@fixora/platform-auth';
import type { Database } from '@fixora/platform-database';
import { AppError } from '@fixora/platform-errors';
import { type Telemetry, defineCounter, defineHistogram } from '@fixora/platform-observability';
import { isRecord } from '@fixora/shared-types';

import {
  DIAGNOSIS_LABEL_CHECK_UNAVAILABLE,
  DIAGNOSIS_LABEL_PHOTO_REFUSED,
  DIAGNOSIS_LABEL_PURPOSE_NOT_PERMITTED,
  DIAGNOSIS_LABEL_READING_NOT_AVAILABLE,
  DIAGNOSIS_LABEL_READ_FAILED,
  DIAGNOSIS_MEDIA_CONSENT_REQUIRED,
} from '../../domain/errors/diagnosis-errors.js';
import type { LabelConfidence, LabelValue } from '../../domain/value-objects/label-read.js';
import {
  type DiagnosisRuntime,
  type UserActor,
  assertUserActor,
  auditActor,
  readBody,
  readId,
  requestInvalid,
} from '../commands/runtime.js';
import type { LabelAccessPort, LabelPurpose, LabelSubject } from '../ports/label-reader.js';
import {
  type LabelReading,
  type LabelReadingAnswer,
  type LabelReadingDependencies,
  type LabelRefusal,
  extractEquipmentIdentity,
  labelReadRefusal,
} from './label-reading.js';

/** The bound on one check, a technical setting (ADR-0011 P3), not a business value. */
export const LABEL_CHECK_TIMEOUT_MS = 5_000;

/** The one audit action of a label read (O-4). */
export const LABEL_READ_AUDIT_ACTION = 'equipment-label.read';

export const DIAGNOSIS_LABEL_READS_COUNTER = defineCounter({
  name: 'diagnosis.label_reads',
  unit: '1',
  description: 'Equipment label read requests by purpose and outcome; never a value read.',
  labels: ['purpose', 'outcome'],
});
export const DIAGNOSIS_LABEL_READ_DURATION = defineHistogram({
  name: 'diagnosis.label_read_duration',
  unit: 'ms',
  description: 'Time from the received photo to the answer, by outcome.',
  labels: ['outcome'],
});

/**
 * What a composition gives to switch label reading on. No deployable gives it: the provider is step 3
 * (O-2). Absent, every read answers `DIAGNOSIS_LABEL_READING_NOT_AVAILABLE`.
 */
export interface LabelReadingComposition extends LabelReading {
  /**
   * OD-W12-04: true only where every photo is synthetic test data. Refused at construction outside
   * `development`; absent, a technician's read is refused.
   */
  readonly syntheticWorkOrderReads?: boolean;
}

export interface ReadEquipmentLabelInput {
  readonly actor: UserActor;
  readonly purpose: LabelPurpose;
  readonly subjectId: string;
  /**
   * The facts another domain owns, read by the route (ADR-0011 S4): the caller's relation, and whose
   * media capture consent covers the photo (`undefined`: nobody's, so it is refused).
   */
  readonly relation: {
    mayRead(): Promise<boolean>;
    consentingUser(): Promise<string | undefined>;
  };
}

export interface ExtractEquipmentIdentityInput extends ReadEquipmentLabelInput {
  readonly body: unknown;
  readonly signal?: AbortSignal;
  /** Called just before the paid provider call: a failure after it must not be retried unasked. */
  readonly onReaderCall?: () => void;
}

export interface EquipmentLabelReadResponse {
  readonly outcome: 'READ' | 'COULD_NOT_READ';
  readonly make: LabelValueResponse | null;
  readonly model: LabelValueResponse | null;
  readonly serial_number: LabelValueResponse | null;
}
export interface LabelValueResponse {
  readonly value: string;
  readonly confidence: LabelConfidence;
}

export interface LabelReadDeps {
  readonly runtime: DiagnosisRuntime;
  readonly database: Database;
  readonly telemetry: Telemetry;
  readonly composition: LabelReadingComposition | undefined;
}

function dependenciesOf(
  { runtime, composition }: LabelReadDeps,
  input: ReadEquipmentLabelInput,
): LabelReadingDependencies {
  const access: LabelAccessPort = {
    mayRead: () => input.relation.mayRead(),
    // the homeowner's media capture consent, for a technician's photo too, until counsel answers
    async hasConsent() {
      const userId = await input.relation.consentingUser();
      if (userId === undefined) return false;
      if (runtime.consent === undefined) throw new Error('no consent port is composed');
      return (await runtime.consent.readMediaConsent(userId)).mediaCapture === 'GRANTED';
    },
  };
  return {
    access,
    reading: composition,
    workOrderReads: composition?.syntheticWorkOrderReads === true ? 'SYNTHETIC_ONLY' : 'REFUSED',
    checkTimeoutMs: LABEL_CHECK_TIMEOUT_MS,
  };
}

function subjectOf(input: ReadEquipmentLabelInput): LabelSubject {
  const actor = assertUserActor(input.actor, 'ExtractEquipmentIdentity');
  return Object.freeze({
    userId: actor.userId,
    purpose: input.purpose,
    id: readId(
      input.subjectId,
      input.purpose === 'HOMEOWNER_EQUIPMENT' ? 'property_id' : 'work_order_id',
    ),
  });
}

const REFUSALS: Readonly<Record<LabelRefusal, () => AppError>> = Object.freeze({
  // the authoriser's own answer, so a non-participant learns nothing more
  NOT_ALLOWED: () => new AppError(AUTH_FORBIDDEN),
  PURPOSE_NOT_PERMITTED: () => new AppError(DIAGNOSIS_LABEL_PURPOSE_NOT_PERMITTED),
  CONSENT_REQUIRED: () => new AppError(DIAGNOSIS_MEDIA_CONSENT_REQUIRED),
  CHECK_UNAVAILABLE: () => new AppError(DIAGNOSIS_LABEL_CHECK_UNAVAILABLE),
  NOT_AVAILABLE: () => new AppError(DIAGNOSIS_LABEL_READING_NOT_AVAILABLE),
});

/** The outcome word of the metrics and the audit row: closed, never a value read. */
const outcomeOf = (answer: LabelReadingAnswer): string =>
  answer.kind === 'FAILED' ? `FAILED_${answer.reason}` : answer.kind;

function count(deps: LabelReadDeps, purpose: LabelPurpose, outcome: string, ms?: number): void {
  try {
    deps.telemetry.counter(DIAGNOSIS_LABEL_READS_COUNTER).add(1, { purpose, outcome });
    if (ms !== undefined) {
      deps.telemetry.histogram(DIAGNOSIS_LABEL_READ_DURATION).record(ms, { outcome });
    }
  } catch {
    // telemetry never changes an outcome
  }
}

/** Refuses a read that may not happen, before the photo is received. */
export async function assertLabelMayBeRead(
  deps: LabelReadDeps,
  input: ReadEquipmentLabelInput,
): Promise<void> {
  const refusal = await labelReadRefusal(dependenciesOf(deps, input), subjectOf(input));
  if (refusal === undefined) return;
  count(deps, input.purpose, refusal);
  throw REFUSALS[refusal]();
}

function photoOf(body: unknown, purpose: LabelPurpose): Uint8Array {
  const read = readBody(body, ['purpose', 'photo_base64']);
  if (!isRecord(body) || read.purpose !== purpose) throw requestInvalid(['purpose']);
  const text = read.photo_base64;
  if (typeof text !== 'string') throw requestInvalid(['photo_base64']);
  const photo = Buffer.from(text, 'base64');
  // Node skips what is not base64: only text it would write itself is accepted
  if (photo.toString('base64') !== text) throw requestInvalid(['photo_base64']);
  return photo;
}

const valueOf = (value: LabelValue | null): LabelValueResponse | null =>
  value === null ? null : Object.freeze({ value: value.value, confidence: value.confidence });

/**
 * Reads one label and answers a proposal (specification amendment A-55). The checks run again here:
 * the photo may have taken long to arrive. Whenever the photo went to the reader, one audit row says
 * who, for what, why and with what outcome, and it is committed before the answer is given; if it
 * cannot be written the values are not returned (fail closed). Nothing else is written.
 */
export async function readEquipmentLabel(
  deps: LabelReadDeps,
  input: ExtractEquipmentIdentityInput,
): Promise<EquipmentLabelReadResponse> {
  const subject = subjectOf(input);
  const photo = photoOf(input.body, input.purpose);
  const startedAt = performance.now();
  const answer = await extractEquipmentIdentity(dependenciesOf(deps, input), {
    subject,
    photo,
    ...(input.signal === undefined ? {} : { signal: input.signal }),
    ...(input.onReaderCall === undefined ? {} : { onReaderCall: input.onReaderCall }),
  });
  const outcome = outcomeOf(answer);
  count(deps, input.purpose, outcome, performance.now() - startedAt);
  if (answer.kind === 'READ' || answer.kind === 'COULD_NOT_READ' || answer.kind === 'FAILED') {
    await deps.database.transaction((tx) =>
      deps.runtime.audit(tx, {
        actor: auditActor(input.actor),
        action: LABEL_READ_AUDIT_ACTION,
        resource: {
          type: input.purpose === 'HOMEOWNER_EQUIPMENT' ? 'property' : 'work_order',
          id: subject.id,
        },
        after: { purpose: input.purpose, outcome },
      }),
    );
  }
  switch (answer.kind) {
    case 'READ':
      return Object.freeze({
        outcome: 'READ',
        make: valueOf(answer.proposal.make),
        model: valueOf(answer.proposal.model),
        serial_number: valueOf(answer.proposal.serialNumber),
      });
    case 'COULD_NOT_READ':
      return Object.freeze({
        outcome: 'COULD_NOT_READ',
        make: null,
        model: null,
        serial_number: null,
      });
    case 'FAILED':
      throw new AppError(DIAGNOSIS_LABEL_READ_FAILED, { details: { reason: answer.reason } });
    case 'PHOTO_REFUSED':
      throw new AppError(DIAGNOSIS_LABEL_PHOTO_REFUSED, { details: { reason: answer.reason } });
    default:
      throw REFUSALS[answer.kind]();
  }
}
