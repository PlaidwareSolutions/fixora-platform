import type { AuditEventInput } from '@fixora/platform-audit';
import { VERSION_CONFLICT, type Transaction } from '@fixora/platform-database';
import { AppError, isAppError } from '@fixora/platform-errors';
import type { SystemActorRegistry } from '@fixora/platform-events';
import { type Counter, type Logger, defineCounter } from '@fixora/platform-observability';

import type {
  EmailSendClaimRepository,
  ErasureRepository,
  NotificationRepository,
  OperationRepository,
  PreferenceChange,
  MarketingOptOutRepository,
  PromotionalSendRepository,
  ReferralRepository,
  ReviewRepository,
  SuppressionRepository,
  TemplateRepository,
} from '../../domain/aggregates/model.js';
import {
  ENGAGEMENT_ACTOR_NOT_PERMITTED,
  ENGAGEMENT_IDEMPOTENCY_MISMATCH,
  ENGAGEMENT_REQUEST_INVALID,
} from '../../domain/errors/engagement-application-errors.js';
import type { TransitionRecord } from '../../domain/state-machines/common.js';
import { isRecord, isUuid } from '../../domain/value-objects/checks.js';
import {
  type AggregateType,
  engagementLogContext,
} from '../../domain/value-objects/log-context.js';
import type { OperationAggregate } from '../../domain/value-objects/vocabulary.js';
import type { DeliveryDrillSettings } from '../../domain/value-objects/delivery-drill.js';
import type { EmailSwitchOn } from '../../domain/value-objects/email-switch.js';
import type { ContactFactsPort } from '../ports/contact-facts.js';
import type { DeliveryAddressPort, EmailChannel } from '../ports/email-channel.js';
import type { QuietHoursConfigurationPort } from '../ports/quiet-hours.js';
import type { PromotionalContactPolicyPort } from '../ports/promotional-policy.js';
import type { MarketingOptOutPort } from '../ports/marketing-opt-out.js';
import type { UnsubscribeLinks } from '../ports/unsubscribe-links.js';
import type { PromotionalDeliveryMode } from '../../domain/state-machines/delivery-rules.js';
import type { NoticeRecipientsPort } from '../ports/recipients.js';
import type { NeedsPersonFlag, TransitionSink } from '../ports/transition-sink.js';

/**
 * What every Engagement command shares (FIX-ENG-002 plan sections 3 and 7; the FIX-SVC-002 shape). A
 * command never opens or commits a transaction and never authorises a permission (the route's
 * `access` declaration did, ADR-0011 S5); it takes its actor from the caller, never from a body,
 * lets every refusal propagate so the caller's unit of work rolls back, saves only minted changes
 * (FIX-ENG-003 D-2), hands its transition records to the sink and writes one audit row inside the
 * same transaction. No log line, audit row or error carries a recipient id, a body, a subject, a
 * provider reference or an address (specification section 18).
 */
export const DOMAIN = 'engagement';

export const ENGAGEMENT_COMMANDS_COUNTER = defineCounter({
  name: 'engagement.commands',
  unit: '1',
  description: 'Engagement command outcomes by operation, result and error code.',
  labels: ['operation', 'result', 'error_code'],
});

/** The authenticated user a route passes in; never a body field. */
export interface UserActor {
  readonly type: 'user';
  readonly userId: string;
}

/** A registered system actor (ADR-0012 R4): a consumer, job or channel of FIX-ENG-004 and 006. */
export interface SystemActor {
  readonly type: 'system';
  readonly id: string;
}

export type CommandActor = UserActor | SystemActor;

/** Writes one projected preference if it is strictly newer; says whether it applied. */
export interface ProjectionWriter {
  projectPreference(
    tx: Transaction,
    change: PreferenceChange,
  ): Promise<{ readonly applied: boolean }>;
}

export interface EngagementRuntime {
  readonly notifications: NotificationRepository;
  readonly templates: TemplateRepository;
  readonly suppressions: SuppressionRepository;
  readonly reviews: ReviewRepository;
  /** FIX-ENG-008: the referrals and their attributions. */
  readonly referrals: ReferralRepository;
  readonly operations: OperationRepository;
  /**
   * FIX-ENG-004: the projection consumer's writer, and nothing that reads the projection: no send
   * ever decides from it (invariant 1; `sources.test.ts`).
   */
  readonly projection: ProjectionWriter;
  /** FIX-ENG-004 D-11, D-12: the erasure tombstones and the user's records. */
  readonly erasures: ErasureRepository;
  /** FIX-ENG-004 D-7: who a notice is for; absent, every notice consumer fails and retries (S6). */
  readonly recipients: NoticeRecipientsPort | undefined;
  /** Customer & Identity on the decision pool; absent, every send fails closed (S6). */
  readonly contactFacts: ContactFactsPort | undefined;
  readonly quietHours: QuietHoursConfigurationPort;
  /**
   * FIX-ENG-006 plan D-4, D-5: the email channel a composition switched on (sender and the owner's
   * send limits); absent, the channel is off and no hand-off reaches a provider.
   */
  readonly emailChannel: EmailChannel | undefined;
  /** FIX-ENG-006 plan D-10: Customer & Identity's verified address on the decision pool. */
  readonly deliveryAddress: DeliveryAddressPort | undefined;
  /** FIX-ENG-006 plan D-9: the spend guard's ledger. */
  readonly emailSendClaims: EmailSendClaimRepository;
  /**
   * FIX-ENG-006 plan D-12 (G-HO-017-2): when the person last changed their preference for a
   * channel and topic, as Engagement's projection last saw it, or `null`. Read ONLY by
   * `switch-on-basis.ts`, ONLY for `EMAIL`, and ONLY to refuse: it can never permit a send.
   */
  readonly preferenceChangedAt: (
    tx: Transaction,
    request: { readonly userId: string; readonly channel: 'EMAIL'; readonly topic: string },
  ) => Promise<Date | null>;
  /** The switch-on record (`EMAIL_SWITCH_ON`, `null` on main); a test may pass its own. */
  readonly emailSwitchOn: EmailSwitchOn | null;
  /** FIX-ENG-007 D-3, D-5: the promotional sends (one per Growth send request). */
  readonly promotionalSends: PromotionalSendRepository;
  /** FIX-ENG-007 D-4 step 5 (OD-W9-05): the policy port; the only implementation answers `null`. */
  readonly promotionalPolicy: PromotionalContactPolicyPort;
  /** FIX-ENG-007 D-12: the promotional delivery mode (`OFF` by default everywhere). */
  readonly promotionalDelivery: PromotionalDeliveryMode;
  /** FIX-ENG-007 D-10: the unsubscribe link's keyring and settings; absent, no link verifies or is issued. */
  readonly unsubscribeLinks: UnsubscribeLinks | undefined;
  /** FIX-ENG-007 D-11: the opt-out requests an unsubscribe link wrote. */
  readonly marketingOptOuts: MarketingOptOutRepository;
  /** FIX-ENG-007 D-11: Customer & Identity's `RecordMarketingOptOut`; absent, nothing is forwarded. */
  readonly marketingOptOut: MarketingOptOutPort | undefined;
  /**
   * FIX-ENG-007 D-10 (B16): whether the person switched `marketing` ON, on any channel, after the
   * instant, as Engagement's projection last saw it. Read ONLY by `unsubscribe.ts` and ONLY to
   * refuse a link issued before a later opt-in: it can never permit a send.
   */
  readonly marketingEnabledSince: (
    tx: Transaction,
    request: { readonly userId: string; readonly since: Date },
  ) => Promise<boolean>;
  /** FIX-VS-010 plan section 12: the delivery failure drill; absent, it is off. */
  readonly deliveryDrill: DeliveryDrillSettings | undefined;
  readonly transitions: TransitionSink;
  readonly logger: Logger;
  readonly counter: Counter;
  readonly audit: (tx: Transaction, input: AuditEventInput) => Promise<unknown>;
  readonly clock: () => Date;
  readonly systemActors: SystemActorRegistry;
}

export interface CommandResult<D> {
  readonly outcome: 'created' | 'changed' | 'unchanged' | 'withheld';
  readonly aggregateId: string;
  readonly data: D;
}

export function requestInvalid(fields: readonly string[]): AppError {
  return new AppError(ENGAGEMENT_REQUEST_INVALID, {
    details: { fields: [...new Set(fields)].sort() },
  });
}

export function readId(value: unknown, field: string): string {
  if (!isUuid(value)) throw requestInvalid([field]);
  return value;
}

/** The one non-participant answer (D-11); a route maps it to `AUTH_FORBIDDEN`. */
export const notParticipant = (): AppError => new AppError(ENGAGEMENT_ACTOR_NOT_PERMITTED);

export function userActor(value: unknown, operation: string): UserActor {
  if (isRecord(value) && value.type === 'user' && isUuid(value.userId)) {
    return Object.freeze({ type: 'user', userId: value.userId });
  }
  throw new TypeError(`${operation}: actor must be { type: 'user', userId } with a uuid`);
}

/**
 * A system actor of the registry (ADR-0012 R4): any entry that is not the anonymous one. The
 * commands FIX-ENG-004's consumers, jobs and channels run accept exactly these; FIX-ENG-004
 * registers its own entries. Anything else is the caller's error (`TypeError`).
 */
export function systemActor(
  runtime: EngagementRuntime,
  value: unknown,
  operation: string,
): SystemActor {
  if (isRecord(value) && value.type === 'system' && typeof value.id === 'string') {
    const id = value.id.toLowerCase();
    const entry = runtime.systemActors.entries.find((e) => e.actor_id === id);
    if (entry !== undefined && entry.kind !== 'anonymous') {
      return Object.freeze({ type: 'system', id });
    }
  }
  throw new TypeError(`${operation}: actor must be a registered system actor`);
}

/** A stale `expected_version` (FIX-API-004): `VERSION_CONFLICT` naming the current version. */
export function requireExpectedVersion(current: number, expected: number | undefined): void {
  if (expected === undefined) return;
  if (!Number.isSafeInteger(expected) || expected < 1) throw requestInvalid(['expected_version']);
  if (expected !== current) {
    throw new AppError(VERSION_CONFLICT, { details: { current_version: current } });
  }
}

/**
 * Records `(aggregate, operationId)` once (D-12). `false` means this operation id already ran this
 * command: the caller returns the aggregate as it now is and applies nothing. The same id for
 * another command is `ENGAGEMENT_IDEMPOTENCY_MISMATCH`.
 */
export async function claimOperation(
  runtime: EngagementRuntime,
  tx: Transaction,
  aggregate: { readonly type: OperationAggregate; readonly id: string },
  operationId: unknown,
  command: string,
): Promise<boolean> {
  const id = readId(operationId, 'operation_id');
  const { recorded } = await runtime.operations.recordOperation(tx, aggregate, id, command);
  if (recorded) return true;
  const earlier = await runtime.operations.commandOf(tx, aggregate, id);
  if (earlier !== command) throw new AppError(ENGAGEMENT_IDEMPOTENCY_MISMATCH);
  return false;
}

export const auditActorOf = (actor: CommandActor): { type: 'user' | 'system'; id: string } =>
  actor.type === 'user' ? { type: 'user', id: actor.userId } : { type: 'system', id: actor.id };

/** Hands the records to the sink in the caller's transaction (every state change, D-14). */
export async function handOver(
  runtime: EngagementRuntime,
  tx: Transaction,
  operation: string,
  records: readonly (TransitionRecord | undefined)[],
  actor: CommandActor,
): Promise<void> {
  const present = records.filter((r): r is TransitionRecord => r !== undefined);
  if (present.length > 0) {
    await runtime.transitions.record(tx, present, { operation, actor: auditActorOf(actor) });
  }
}

/**
 * The record a creation command hands to the sink (FIX-ENG-004 D-2): a creation is not a move of a
 * section 5 machine, so `from` and `to` are empty and the version read is 0; the sink reads the saved
 * row and announces the event the record names.
 */
export function creationRecord(
  aggregate: 'Notification' | 'Suppression' | 'Review' | 'Referral',
  operation: 'createNotification' | 'createSuppression' | 'requestReview' | 'createReferral',
  aggregateId: string,
): TransitionRecord {
  return Object.freeze({ aggregate, operation, aggregateId, versionRead: 0, from: '', to: '' });
}

export async function handOverFlag(
  runtime: EngagementRuntime,
  tx: Transaction,
  operation: string,
  flag: NeedsPersonFlag,
  actor: CommandActor,
): Promise<void> {
  await runtime.transitions.flag(tx, flag, { operation, actor: auditActorOf(actor) });
}

type AuditValue = string | number | boolean | null;

/**
 * The audit row of a state-changing command (D-13): actor, action, the aggregate, its state and
 * version before and after, and closed codes. Never a recipient id, a body, a subject, a provider
 * reference or an address.
 */
export async function auditChange(
  runtime: EngagementRuntime,
  tx: Transaction,
  input: {
    readonly actor: CommandActor;
    readonly action: string;
    readonly resource: { readonly type: string; readonly id: string };
    readonly before: Readonly<Record<string, AuditValue>> | null;
    readonly after: Readonly<Record<string, AuditValue>>;
  },
): Promise<void> {
  await runtime.audit(tx, {
    actor: auditActorOf(input.actor),
    action: input.action,
    resource: input.resource,
    ...(input.before === null ? {} : { before: { ...input.before } }),
    after: { ...input.after },
  });
}

/** Counts and logs the outcome of a command; telemetry never fails the work. */
export async function observed<T>(
  runtime: EngagementRuntime,
  operation: string,
  aggregate: { readonly type: AggregateType; readonly id: string | undefined },
  work: () => Promise<T>,
): Promise<T> {
  try {
    const result = await work();
    try {
      runtime.counter.add(1, { operation, result: 'ok' });
      runtime.logger.info('engagement command', {
        operation,
        result: 'ok',
        ...(aggregate.id === undefined || !isUuid(aggregate.id)
          ? { domain: DOMAIN, aggregate_type: aggregate.type }
          : engagementLogContext(aggregate.type, aggregate.id)),
      });
    } catch {
      // never fails the work it observes
    }
    return result;
  } catch (error) {
    try {
      runtime.counter.add(1, {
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
