import { type AuditEventInput, recordAuditEvent } from '@fixora/platform-audit';
import { type PermissionDefinition, definePermission } from '@fixora/platform-auth';
import type { Transaction } from '@fixora/platform-database';
import { AppError, isAppError } from '@fixora/platform-errors';
import {
  SYSTEM_ACTORS,
  type SystemActorRegistry,
  actorViolation,
  systemActorId,
} from '@fixora/platform-events';
import { type Counter, type Logger, defineCounter } from '@fixora/platform-observability';
import type { Outbox, OutboxEventInput } from '@fixora/platform-outbox';
import type { ObjectStore } from '@fixora/platform-storage';
import { isRecord } from '@fixora/shared-types';

import type {
  AnalysisRepository,
  DiagnosticCaseRepository,
  HumanReviewRepository,
  ResultRepository,
  VersionRecordRepository,
} from '../../domain/aggregates/model.js';
import {
  DIAGNOSIS_ACTOR_NOT_PERMITTED,
  DIAGNOSIS_REQUEST_INVALID,
} from '../../domain/errors/diagnosis-errors.js';
import type { MediaLimits } from '../../domain/state-machines/settings.js';
import type {
  AiRolloutRepository,
  AiRolloutStaffGrants,
  VersionRegistrations,
} from '../../domain/aggregates/ai-rollout.js';
import type { AiProviderCallRepository } from '../../domain/value-objects/ai-cost.js';
import type { AiRolloutEnvironment } from '../../domain/value-objects/ai-rollout.js';
import { isUuid } from '../../domain/value-objects/checks.js';
import type { IntakeQuestionSet } from '../../domain/value-objects/intake-questions.js';
import type { SafetyQuestions } from '../../domain/value-objects/safety-answers.js';
import type { ApplicationRepository } from '../../infrastructure/repositories/application-repository.js';
import type { TransitionService } from './transition-service.js';
import type { MediaConsentPort } from '../ports/media-consent.js';
import type { PropertyAccessPort } from '../ports/property-access.js';
import type { TradeCatalogPort } from '../ports/trade-catalog.js';
import type { SafetyPolicyPort } from '../ports/safety-policy.js';

/**
 * What every command and query shares (FIX-DIAG-002 decisions D-1, D-13, D-15, D-23): the runtime of
 * repositories, ports and clock, the audit write in the caller's transaction, the system-actor
 * check and the outcome counter. A command never opens or commits a transaction, never authorises
 * (the route's `access` declaration did, ADR-0011 S5), and lets every refusal propagate so the
 * caller's unit of work rolls back (FIX-DIAG-003 D-18).
 */
export const DOMAIN = 'diagnosis-ai';
export const AI_WORKER_KEY = 'diagnosis.ai-worker';
/** The consumer of `MEDIA_UPLOADED` (FIX-DIAG-006 D-12): its key is its consumer name (ADR-0012). */
export const MEDIA_UPLOADED_CONSUMER = 'diagnosis.media-uploaded';

export const DIAGNOSIS_COMMANDS_COUNTER = defineCounter({
  name: 'diagnosis.commands',
  unit: '1',
  description: 'Diagnosis & AI command outcomes by operation, result and error code.',
  labels: ['operation', 'result', 'error_code'],
});
export const DIAGNOSIS_CONSENT_REFUSALS_COUNTER = defineCounter({
  name: 'diagnosis.consent_refusals',
  unit: '1',
  description: 'Media upload requests refused for consent, by reason.',
  labels: ['reason'],
});
export const DIAGNOSIS_POLICY_OUTCOMES_COUNTER = defineCounter({
  name: 'diagnosis.policy_outcomes',
  unit: '1',
  description: 'Submit-time safety check outcomes.',
  labels: ['outcome'],
});
export const DIAGNOSIS_MEDIA_VERIFICATIONS_COUNTER = defineCounter({
  name: 'diagnosis.media_verifications',
  unit: '1',
  description: 'Media upload verification results.',
  labels: ['result'],
});

export interface UserActor {
  readonly type: 'user';
  readonly userId: string;
}
export interface SystemActor {
  readonly type: 'system';
  readonly id: string;
}

export interface SystemActorsOverride {
  readonly registry: SystemActorRegistry;
  readonly key: string;
}

export interface DiagnosisRuntime {
  readonly transitions: TransitionService;
  readonly cases: DiagnosticCaseRepository;
  readonly analyses: AnalysisRepository;
  readonly reviews: HumanReviewRepository;
  readonly results: ResultRepository;
  readonly versions: VersionRecordRepository;
  /** FIX-DIAG-011: the version registrations with their outcome, and the AI rollout record. */
  readonly registrations: VersionRegistrations;
  readonly rollouts: AiRolloutRepository;
  /** FIX-DIAG-012: the append-only record of billed AI provider calls. */
  readonly providerCalls: AiProviderCallRepository;
  /**
   * FIX-DIAG-011 (plan D-6): the environment this process serves; the rollout commands and reads act
   * on its record only. Absent, they refuse to run (a composition that does not name it).
   */
  readonly environment: AiRolloutEnvironment | undefined;
  /**
   * FIX-DIAG-011 review M-1: the approver's and the proposer's staff grants, re-read at approval.
   * Absent, an approval refuses to run (a composition that does not bind it).
   */
  readonly rolloutStaffGrants: AiRolloutStaffGrants | undefined;
  /** Its latest check is read together with the safety answers of the case (G-HO-004-1). */
  readonly app: ApplicationRepository;
  /** The question set in force: which answers are safety answers, and what a new answer was given under. */
  readonly intakeQuestions: IntakeQuestionSet;
  readonly safetyQuestions: SafetyQuestions;
  readonly consent: MediaConsentPort | undefined;
  readonly safety: SafetyPolicyPort | undefined;
  /** FIX-DIAG-010: Supply's trade codes, for the reviewer's bookable trade; absent means unknown (S6). */
  readonly tradeCatalog: TradeCatalogPort | undefined;
  /** The homes a reviewer may access, for the independence of a review; absent means unknown (S6). */
  readonly propertyAccess: PropertyAccessPort | undefined;
  readonly store: ObjectStore | undefined;
  readonly mediaLimits: MediaLimits | null;
  /** True in a release (production) composition: the gates of A-29 and A-30 apply to a reviewer's result. */
  readonly release: boolean;
  /** The governed recommendation codes (A-29); consulted only in a release composition. */
  readonly approvedRecommendationCodes: readonly string[];
  readonly systemActors: SystemActorsOverride | undefined;
  readonly logger: Logger;
  readonly counters: {
    readonly commands: Counter;
    readonly consent: Counter;
    readonly policy: Counter;
    readonly media: Counter;
  };
  readonly audit: (tx: Transaction, input: AuditEventInput) => Promise<unknown>;
  /** The process outbox: required, so a composition cannot drop events (FIX-DIAG-004 D-8). */
  readonly outbox: Outbox;
  readonly clock: () => Date;
  readonly newId: () => string;
}

export function requestInvalid(fields: readonly string[]): AppError {
  return new AppError(DIAGNOSIS_REQUEST_INVALID, {
    details: { fields: [...new Set(fields)].sort() },
  });
}

/** A closed body: absent is empty; anything but a plain object or an unknown key is refused. */
export function readBody(
  body: unknown,
  allowed: readonly string[],
): Readonly<Record<string, unknown>> {
  if (body === undefined) return Object.freeze({});
  if (!isRecord(body) || Array.isArray(body)) throw requestInvalid(['body']);
  if (Object.keys(body).some((field) => !allowed.includes(field))) throw requestInvalid(['body']);
  return body;
}

export function readId(value: unknown, field: string): string {
  if (!isUuid(value)) throw requestInvalid([field]);
  return value;
}

export function assertUserActor(value: unknown, operation: string): UserActor {
  if (isRecord(value) && value.type === 'user' && isUuid(value.userId)) {
    return Object.freeze({ type: 'user', userId: value.userId });
  }
  throw new TypeError(`${operation}: actor must be { type: 'user', userId } with a uuid`);
}

/**
 * The `diagnosis.media-uploaded` consumer, by registry (FIX-DIAG-006 D-12): the only actor
 * `BeginMediaProcessing` accepts. Any other actor is a `TypeError` naming the rule, never the value.
 */
export function assertMediaConsumer(
  runtime: DiagnosisRuntime,
  operation: string,
  value: unknown,
): SystemActor {
  const registry = runtime.systemActors?.registry ?? SYSTEM_ACTORS;
  const candidate = isRecord(value) ? value : {};
  const id = candidate.id;
  if (
    candidate.type !== 'system' ||
    typeof id !== 'string' ||
    actorViolation(candidate.type, id, registry) !== undefined ||
    !registry.entries.some((entry) => entry.key === MEDIA_UPLOADED_CONSUMER) ||
    systemActorId(MEDIA_UPLOADED_CONSUMER, registry).toLowerCase() !== id.toLowerCase()
  ) {
    throw new TypeError(
      `${operation}: actor must be the registered diagnosis.media-uploaded system actor (FIX-DIAG-006 D-12)`,
    );
  }
  return Object.freeze({ type: 'system', id: id.toLowerCase() });
}

/** The AI worker, by registry (D-13); any other actor is a `TypeError` naming the rule, never the value. */
export function assertAiWorker(
  runtime: DiagnosisRuntime,
  operation: string,
  value: unknown,
): SystemActor {
  const registry = runtime.systemActors?.registry ?? SYSTEM_ACTORS;
  const key = runtime.systemActors?.key ?? AI_WORKER_KEY;
  const candidate = isRecord(value) ? value : {};
  const id = candidate.id;
  if (
    candidate.type !== 'system' ||
    typeof id !== 'string' ||
    actorViolation(candidate.type, id, registry) !== undefined ||
    !registry.entries.some((entry) => entry.key === key) ||
    systemActorId(key, registry).toLowerCase() !== id.toLowerCase()
  ) {
    throw new TypeError(
      `${operation}: actor must be the registered diagnosis.ai-worker system actor (FIX-DIAG-002 D-13)`,
    );
  }
  return Object.freeze({ type: 'system', id: id.toLowerCase() });
}

export const actorNotPermitted = (): AppError => new AppError(DIAGNOSIS_ACTOR_NOT_PERMITTED);

export async function audit(tx: Transaction, input: AuditEventInput): Promise<void> {
  await recordAuditEvent(tx, input);
}

/**
 * Appends the events of a committed state change, in order, in the caller's transaction (FIX-DIAG-004
 * D-1, D-8). A failed append throws, which rolls the whole request transaction back with the state
 * change. The log line names the event types, never a payload (D-10).
 */
export async function publish(
  runtime: DiagnosisRuntime,
  tx: Transaction,
  events: readonly OutboxEventInput[],
): Promise<void> {
  for (const event of events) await runtime.outbox.append(tx, event);
  if (events.length > 0) {
    try {
      runtime.logger.info('diagnosis events', {
        event_types: events.map((event) => event.event_type),
      });
    } catch {
      // never fails the work it observes
    }
  }
}

export function eventContext(
  actor: UserActor | SystemActor,
  occurredAt: Date,
): { readonly actor: { type: 'user' | 'system'; id: string }; readonly occurredAt: Date } {
  return { actor: auditActor(actor), occurredAt };
}

export function auditActor(actor: UserActor | SystemActor): {
  type: 'user' | 'system';
  id: string;
} {
  return actor.type === 'user'
    ? { type: 'user', id: actor.userId }
    : { type: 'system', id: actor.id };
}

/** Counts and logs the outcome of a command, whatever it was; telemetry never fails the work. */
export async function observed<T>(
  runtime: DiagnosisRuntime,
  operation: string,
  aggregateId: string | undefined,
  work: () => Promise<T>,
): Promise<T> {
  try {
    const result = await work();
    try {
      runtime.counters.commands.add(1, { operation, result: 'ok' });
      runtime.logger.info('diagnosis command', {
        operation,
        result: 'ok',
        ...(aggregateId === undefined ? {} : { aggregate_id: aggregateId }),
      });
    } catch {
      // never fails the work it observes
    }
    return result;
  } catch (error) {
    try {
      runtime.counters.commands.add(1, {
        operation,
        result: 'refused',
        error_code: isAppError(error) ? error.code : 'INTERNAL',
      });
    } catch {
      // never fails the work it observes
    }
    throw error;
  }
}

/** The declaration of a Diagnosis permission (D-5); the row it equals is in migration 0024. */
export interface DiagnosisPermission {
  readonly permission: PermissionDefinition;
  readonly resourceType: 'property' | 'diagnostic_case' | null;
}

export function declarePermission(input: {
  readonly key: string;
  readonly description: string;
  readonly resourceType?: 'property' | 'diagnostic_case';
}): DiagnosisPermission {
  return Object.freeze({
    permission: definePermission({
      key: input.key,
      owner: DOMAIN,
      description: input.description,
    }),
    resourceType: input.resourceType ?? null,
  });
}

export const DIAGNOSTIC_CREATE = declarePermission({
  key: 'diagnostic.create',
  description: 'Open a diagnostic case, and record its intake, on a property.',
  resourceType: 'property',
});
export const DIAGNOSTIC_READ = declarePermission({
  key: 'diagnostic.read',
  description: 'Read a diagnostic case and its preliminary result.',
  resourceType: 'property',
});
export const DIAGNOSTIC_SUBMIT = declarePermission({
  key: 'diagnostic.submit',
  description: 'Submit or close a diagnostic case.',
  resourceType: 'property',
});
export const DIAGNOSTIC_MEDIA_UPLOAD = declarePermission({
  key: 'diagnostic.media.upload',
  description: 'Request and confirm media uploads for a diagnostic case.',
  resourceType: 'property',
});
export const DIAGNOSTIC_REVIEW_READ = declarePermission({
  key: 'diagnostic.review.read',
  description: 'Read the human review queue and the AI trace of a case.',
});
export const DIAGNOSTIC_REVIEW_COMPLETE = declarePermission({
  key: 'diagnostic.review.complete',
  description: 'Start and complete a human review of a diagnostic case.',
  resourceType: 'diagnostic_case',
});
export const DIAGNOSTIC_EVIDENCE_READ = declarePermission({
  key: 'diagnostic.evidence.read',
  description: 'Read the media evidence of a diagnostic case as a reviewer (audited).',
  resourceType: 'diagnostic_case',
});

/**
 * FIX-DIAG-011 (plan D-13; founder round 27, OD-W9-17 and OD-W9-06 A): the AI version and rollout
 * keys, held by platform_admin only (migration identity-ai-rollout-permissions); ops_agent holds none.
 */
export const AI_VERSION_REGISTER = declarePermission({
  key: 'ai-version.register',
  description: 'Register a model, prompt or rule version of the diagnosis analysis (audited).',
});
export const AI_ROLLOUT_READ = declarePermission({
  key: 'ai-rollout.read',
  description:
    'Read the registered AI versions, the AI rollout record and the recorded AI provider cost of this environment.',
});
export const AI_ROLLOUT_PROPOSE = declarePermission({
  key: 'ai-rollout.propose',
  description: 'Propose an AI rollout or rollback of this environment, with a reason (privileged).',
});
export const AI_ROLLOUT_DECIDE = declarePermission({
  key: 'ai-rollout.decide',
  description:
    "Approve (activating it) or decline a proposed AI rollout, with a reason; never one's own proposal (privileged).",
});

export const DIAGNOSIS_PERMISSIONS: readonly DiagnosisPermission[] = Object.freeze([
  DIAGNOSTIC_CREATE,
  DIAGNOSTIC_READ,
  DIAGNOSTIC_SUBMIT,
  DIAGNOSTIC_MEDIA_UPLOAD,
  DIAGNOSTIC_REVIEW_READ,
  DIAGNOSTIC_REVIEW_COMPLETE,
  DIAGNOSTIC_EVIDENCE_READ,
  AI_VERSION_REGISTER,
  AI_ROLLOUT_READ,
  AI_ROLLOUT_PROPOSE,
  AI_ROLLOUT_DECIDE,
]);

/** The service's name for an operation (`submitCase` is recorded as `SubmitCase`). */
export const operationRecordName = (operation: string): string =>
  `${operation.charAt(0).toUpperCase()}${operation.slice(1)}`;

/**
 * True when `operationId` was already committed for the case (a retry of a finished command). The
 * pre-checks of a command, the version above all, are skipped for such a retry so that the
 * transition service can replay it: a replay returns the prior result and applies nothing
 * (FIX-DIAG-002 F2; specification section 13).
 */
export async function isCommitted(
  runtime: DiagnosisRuntime,
  tx: Transaction,
  caseId: string,
  operationId: string,
): Promise<boolean> {
  return (await runtime.cases.getOperationCommand(tx, caseId, operationId)) !== undefined;
}

/** The lifetimes of the links this domain hands out (FIX-DIAG-002 M2, M3); the store may shorten them. */
export const UPLOAD_LINK_SECONDS = 900;
export const EVIDENCE_LINK_SECONDS = 300;

/**
 * Signs with an explicit short lifetime. A store whose configured lifetime is shorter refuses a
 * longer request, so the request is retried with the store's own (shorter) lifetime: a link never
 * outlives the shorter of the two. The link is a bearer credential and is never logged.
 */
export function withLifetime<T>(
  sign: (expiresInSeconds: number | undefined) => T,
  seconds: number,
): T {
  try {
    return sign(seconds);
  } catch (error) {
    if (error instanceof TypeError) return sign(undefined);
    throw error;
  }
}
