import { AUTH_FORBIDDEN } from '@fixora/platform-auth';
import { AFTER_OUTSIDE, type Database, type Transaction } from '@fixora/platform-database';
import { AppError } from '@fixora/platform-errors';
import { type Telemetry, defineCounter, defineHistogram } from '@fixora/platform-observability';
import { isRecord } from '@fixora/shared-types';

import {
  DIAGNOSIS_LABEL_CHECK_UNAVAILABLE,
  DIAGNOSIS_LABEL_DAY_LIMIT_REACHED,
  DIAGNOSIS_LABEL_PHOTO_REFUSED,
  DIAGNOSIS_LABEL_PURPOSE_NOT_PERMITTED,
  DIAGNOSIS_LABEL_READING_NOT_AVAILABLE,
  DIAGNOSIS_LABEL_READ_FAILED,
  DIAGNOSIS_MEDIA_CONSENT_REQUIRED,
} from '../../domain/errors/diagnosis-errors.js';
import {
  type NewLabelReadCall,
  dayBoundsAt,
  isWholeAmount,
  monthBoundsAt,
} from '../../domain/value-objects/ai-cost.js';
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
import { requireEnvironment } from '../commands/ai-rollout-commands.js';
import type {
  LabelAccessPort,
  LabelCallAccount,
  LabelCallPermission,
  LabelCallUsage,
  LabelDayAllowance,
  LabelPurpose,
  LabelSubject,
} from '../ports/label-reader.js';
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
 * What a composition gives to switch label reading on: `fixora-api`, and only while its configuration
 * names a provider (O-2). Absent, every read answers `DIAGNOSIS_LABEL_READING_NOT_AVAILABLE`.
 */
export interface LabelReadingComposition extends LabelReading {
  /**
   * OD-W12-04: true only where every photo is synthetic test data. Refused at construction outside
   * `development`; absent, a technician's read is refused.
   */
  readonly syntheticWorkOrderReads?: boolean;
  /**
   * What the reader calls and sends. Unless the active rollout of label reading names exactly this
   * model and prompt, a read is "not available" (FIX-DIAG-011 D-17). The rule version is recorded only.
   */
  readonly runsAs: {
    readonly providerKey: string;
    readonly modelKey: string;
    /** The SHA-256 of the prompt the reader sends. */
    readonly promptChecksum: string;
  };
  /** The most one call can cost, in whole micro-US-dollars; an unanswered call is counted at it. */
  readonly callCostCeilingMicroUsd: number;
  /** The month's limit for label reading (OD-W12-08, the owner's value): a read past it is refused. */
  readonly monthlySpendLimitMicroUsd: number;
  /** The same for one UTC day, so one bad day cannot use up the month (D-41). */
  readonly dailySpendLimitMicroUsd: number;
  /** How many reads the whole environment may start in one UTC day. */
  readonly dailyReadLimit: number;
  /** How many of them one person and one home may have. */
  readonly dayAllowance: LabelDayAllowance;
  /** How many reads one process runs at once: each holds its photo in memory (D-9). */
  readonly maxReadsAtOnce: number;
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
    /** The home the label is in: its reads of the day are counted. `undefined` refuses. */
    property(): Promise<string | undefined>;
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

/** One read's call: recorded before the photo is sent, and its cost once the provider has said it. */
interface LabelCall extends LabelCallAccount {
  /** Writes what the call used, if the provider said so; the read's ceiling stands otherwise. */
  recordCost(tx: Transaction): Promise<void>;
}

function callOf(
  { runtime, database }: LabelReadDeps,
  composition: LabelReadingComposition,
): LabelCall {
  type Versions = Pick<NewLabelReadCall, 'modelVersionId' | 'promptVersionId' | 'ruleVersionId'>;
  let started: (Versions & { readonly id: string }) | undefined;
  let usage: LabelCallUsage | undefined;

  /** The versions to run as, when they are what the reader runs and the day and month have room. */
  async function permitted(
    tx: Transaction,
    now: Date,
  ): Promise<Versions | Exclude<LabelCallPermission, 'ALLOWED'>> {
    const environment = requireEnvironment(runtime, 'ExtractEquipmentIdentity');
    const active = await runtime.rollouts.getActive(tx, environment, 'LABEL_READING');
    if (active === undefined) return 'NOT_AVAILABLE';
    const model = await runtime.versions.getModelVersion(tx, active.modelVersionId);
    const prompt = await runtime.versions.getPromptVersion(tx, active.promptVersionId);
    const { runsAs } = composition;
    if (
      model?.providerKey !== runsAs.providerKey ||
      model.modelKey !== runsAs.modelKey ||
      prompt?.contentChecksum !== runsAs.promptChecksum
    ) {
      return 'NOT_AVAILABLE';
    }
    const hasRoom = (limit: number, spent: number): boolean =>
      limit - spent >= composition.callCostCeilingMicroUsd;
    const month = await runtime.providerCalls.totals(tx, monthBoundsAt(now));
    if (!hasRoom(composition.monthlySpendLimitMicroUsd, month.labelReadingCostMicroUsd)) {
      return 'NOT_AVAILABLE';
    }
    const day = await runtime.providerCalls.totals(tx, dayBoundsAt(now));
    return day.labelReads < composition.dailyReadLimit &&
      hasRoom(composition.dailySpendLimitMicroUsd, day.labelReadingCostMicroUsd)
      ? active
      : 'LIMIT_DAY';
  }

  return {
    available: () =>
      database.transaction(async (tx) => {
        const permission = await permitted(tx, runtime.clock());
        return typeof permission === 'string' ? permission : 'ALLOWED';
      }),
    begin: () =>
      database.transaction(async (tx) => {
        // two reads that start together must not both take the last of the day or the month
        await runtime.providerCalls.lockLabelSpend(tx);
        const now = runtime.clock();
        const versions = await permitted(tx, now);
        if (typeof versions === 'string') return versions;
        started = {
          id: runtime.newId(),
          modelVersionId: versions.modelVersionId,
          promptVersionId: versions.promptVersionId,
          ruleVersionId: versions.ruleVersionId,
        };
        await runtime.providerCalls.startLabelRead(tx, {
          ...started,
          costCeilingMicroUsd: composition.callCostCeilingMicroUsd,
          startedAt: now,
        });
        return 'ALLOWED';
      }),
    used: (reported) => {
      usage = reported;
    },
    async recordCost(tx) {
      const { inputUnits, outputUnits, costMicroUsd } = usage ?? {};
      if (
        started === undefined ||
        !isWholeAmount(inputUnits) ||
        !isWholeAmount(outputUnits) ||
        !isWholeAmount(costMicroUsd)
      ) {
        return;
      }
      await runtime.providerCalls.record(tx, {
        ...started,
        purpose: 'LABEL_READING',
        inputUnits,
        outputUnits,
        costMicroUsd,
        recordedAt: runtime.clock(),
      });
    },
  };
}

function dependenciesOf(
  { runtime, composition }: LabelReadDeps,
  input: ReadEquipmentLabelInput,
  call: LabelCall | undefined,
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
    reading:
      composition === undefined || call === undefined
        ? undefined
        : {
            ...composition,
            account: call,
            async takeOfDay() {
              const propertyId = await input.relation.property();
              if (propertyId === undefined) throw new Error('the home of the label is not known');
              return composition.dayAllowance.take({ userId: input.actor.userId, propertyId });
            },
          },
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
  LIMIT_PERSON: () => new AppError(DIAGNOSIS_LABEL_DAY_LIMIT_REACHED),
  LIMIT_HOME: () => new AppError(DIAGNOSIS_LABEL_DAY_LIMIT_REACHED),
  LIMIT_DAY: () => new AppError(DIAGNOSIS_LABEL_DAY_LIMIT_REACHED),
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
  const call = deps.composition === undefined ? undefined : callOf(deps, deps.composition);
  const refusal = await labelReadRefusal(dependenciesOf(deps, input, call), subjectOf(input));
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
 * cannot be written the values are not returned (fail closed). Beside it only the cost is written: one
 * row before the photo is sent, and one when the provider said what the call used, in the audit row's
 * transaction (a cost that cannot be written leaves the first row, counted at its ceiling).
 */
export async function readEquipmentLabel(
  deps: LabelReadDeps,
  input: ExtractEquipmentIdentityInput,
): Promise<EquipmentLabelReadResponse> {
  const subject = subjectOf(input);
  const photo = photoOf(input.body, input.purpose);
  const startedAt = performance.now();
  const call = deps.composition === undefined ? undefined : callOf(deps, deps.composition);
  const answer = await extractEquipmentIdentity(dependenciesOf(deps, input, call), {
    subject,
    photo,
    ...(input.signal === undefined ? {} : { signal: input.signal }),
    ...(input.onReaderCall === undefined ? {} : { onReaderCall: input.onReaderCall }),
  });
  const outcome = outcomeOf(answer);
  count(deps, input.purpose, outcome, performance.now() - startedAt);
  if (answer.kind === 'READ' || answer.kind === 'COULD_NOT_READ' || answer.kind === 'FAILED') {
    await deps.database.transaction(async (tx) => {
      await call?.recordCost(tx);
      await deps.runtime.audit(tx, {
        actor: auditActor(input.actor),
        action: LABEL_READ_AUDIT_ACTION,
        resource: {
          type: input.purpose === 'HOMEOWNER_EQUIPMENT' ? 'property' : 'work_order',
          id: subject.id,
        },
        after: { purpose: input.purpose, outcome },
      });
    }, AFTER_OUTSIDE);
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
