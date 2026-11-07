import type { DispatchSettings } from '@fixora/platform-outbox';
import { ConfigError, type SectionValues, defineSection, field } from '@fixora/platform-config';
import type { EventJobWorkerSettings } from '@fixora/platform-queues';

const OWNER = 'FIX-ID-004';

/**
 * The `event_consumer` configuration category (FIX-ID-004 decisions D8, D16): the consumer runner's
 * concurrency, attempts, back-off, per-job timeout and BullMQ job retention. Each is required with
 * no default, like the dispatcher's (FIX-EVT-003 D4): every environment states its own values. They
 * are engineering settings, never a founder, legal or commercial threshold.
 */
export const eventConsumerSection = defineSection('event_consumer', {
  EVENT_CONSUMER_CONCURRENCY: field.integer({
    min: 1,
    max: 64,
    description: 'How many event.dispatch jobs the consumer runner processes at once',
    owner: OWNER,
  }),
  EVENT_CONSUMER_MAX_ATTEMPTS: field.integer({
    min: 1,
    max: 100,
    description:
      'Attempts of one job before its failing consumers are recorded in platform.job_failures',
    owner: OWNER,
  }),
  EVENT_CONSUMER_BACKOFF_BASE_MS: field.integer({
    min: 100,
    max: 3_600_000,
    description: 'Delay before the second attempt, in milliseconds; doubles per attempt',
    owner: OWNER,
  }),
  EVENT_CONSUMER_BACKOFF_MAX_MS: field.integer({
    min: 100,
    max: 3_600_000,
    description: 'Upper bound of the retry delay, in milliseconds; not below the base',
    owner: OWNER,
  }),
  EVENT_CONSUMER_JOB_TIMEOUT_MS: field.integer({
    min: 1_000,
    max: 600_000,
    description:
      'Upper bound on one attempt, in milliseconds; also the consumer transaction statement and lock timeout',
    owner: OWNER,
  }),
  EVENT_CONSUMER_JOB_RETENTION_MS: field.integer({
    min: 60_000,
    max: 2_592_000_000,
    description: 'How long BullMQ keeps completed and failed consumer jobs, in milliseconds',
    owner: OWNER,
  }),
});

export type EventConsumerConfig = SectionValues<typeof eventConsumerSection.fields>;

/** The runner's settings; the one cross-field rule (the maximum not below the base) names the key. */
export function eventConsumerSettingsFrom(config: EventConsumerConfig): EventJobWorkerSettings {
  if (config.EVENT_CONSUMER_BACKOFF_MAX_MS < config.EVENT_CONSUMER_BACKOFF_BASE_MS) {
    throw new ConfigError([
      {
        code: 'CONFIG_INVALID',
        section: eventConsumerSection.name,
        key: 'EVENT_CONSUMER_BACKOFF_MAX_MS',
        message: 'must not be below EVENT_CONSUMER_BACKOFF_BASE_MS',
        owner: OWNER,
      },
    ]);
  }
  return Object.freeze({
    concurrency: config.EVENT_CONSUMER_CONCURRENCY,
    maxAttempts: config.EVENT_CONSUMER_MAX_ATTEMPTS,
    backoffBaseMs: config.EVENT_CONSUMER_BACKOFF_BASE_MS,
    backoffMaxMs: config.EVENT_CONSUMER_BACKOFF_MAX_MS,
    jobTimeoutMs: config.EVENT_CONSUMER_JOB_TIMEOUT_MS,
    jobRetentionMs: config.EVENT_CONSUMER_JOB_RETENTION_MS,
  });
}

/**
 * The `account_deletion` configuration category (FIX-ID-004 D10, D16): how often
 * `AccountDeletionWorkflow` runs and how long one run may take. Required, no default. While
 * OD-0011-2 is open every run publishes nothing, whatever these say.
 */
export const accountDeletionSection = defineSection('account_deletion', {
  ACCOUNT_DELETION_INTERVAL_MS: field.integer({
    min: 60_000,
    max: 604_800_000,
    description:
      'Time from the end of one account deletion workflow run to the start of the next, in milliseconds; at most a week',
    owner: OWNER,
  }),
  ACCOUNT_DELETION_RUN_BOUND_MS: field.integer({
    min: 1_000,
    max: 86_400_000,
    description:
      'Longest one account deletion workflow run continues before it stops between users and records interrupted, in milliseconds; shorter than the interval',
    owner: OWNER,
  }),
});

export type AccountDeletionConfig = SectionValues<typeof accountDeletionSection.fields>;

export function accountDeletionSettingsFrom(config: AccountDeletionConfig): {
  readonly intervalMs: number;
  readonly runBoundMs: number;
} {
  if (config.ACCOUNT_DELETION_RUN_BOUND_MS >= config.ACCOUNT_DELETION_INTERVAL_MS) {
    throw new ConfigError([
      {
        code: 'CONFIG_INVALID',
        section: accountDeletionSection.name,
        key: 'ACCOUNT_DELETION_RUN_BOUND_MS',
        message: 'must be shorter than ACCOUNT_DELETION_INTERVAL_MS',
        owner: OWNER,
      },
    ]);
  }
  return Object.freeze({
    intervalMs: config.ACCOUNT_DELETION_INTERVAL_MS,
    runBoundMs: config.ACCOUNT_DELETION_RUN_BOUND_MS,
  });
}

/**
 * The `organization_invitations` configuration category (FIX-ID-007, OD-W3-08): how long an
 * organization invitation stays valid, and how the expiry job runs. All three are optional with no
 * default and no value in code: the founder has not decided the lifetime. They are set together or
 * not at all; with none set the worker composes no expiry job (the job exists only once the setting
 * does). The lifetime is the same variable `fixora-api` reads to create invitations.
 */
export const organizationInvitationsSection = defineSection('organization_invitations', {
  ORGANIZATION_INVITATION_LIFETIME_MS: field
    .integer({
      min: 1,
      description:
        'How long an organization invitation stays valid, in milliseconds (OD-W3-08); no default; set with the two expiry settings or not at all',
      owner: 'FIX-ID-007',
    })
    .optional(),
  ORGANIZATION_INVITATION_EXPIRY_INTERVAL_MS: field
    .integer({
      min: 60_000,
      max: 604_800_000,
      description:
        'Time from the end of one invitation expiry run to the start of the next, in milliseconds; at most a week; required with the lifetime',
      owner: 'FIX-ID-007',
    })
    .optional(),
  ORGANIZATION_INVITATION_EXPIRY_RUN_BOUND_MS: field
    .integer({
      min: 1_000,
      max: 86_400_000,
      description:
        'Longest one invitation expiry run continues before it stops between invitations, in milliseconds; shorter than the interval; required with the lifetime',
      owner: 'FIX-ID-007',
    })
    .optional(),
});

export type OrganizationInvitationsConfig = SectionValues<
  typeof organizationInvitationsSection.fields
>;

/** The lifetime and the expiry job's cadence, or `undefined` while the lifetime is unset. */
export function organizationInvitationSettingsFrom(config: OrganizationInvitationsConfig):
  | {
      readonly lifetimeMs: number;
      readonly expiry: { readonly intervalMs: number; readonly runBoundMs: number };
    }
  | undefined {
  const lifetime = config.ORGANIZATION_INVITATION_LIFETIME_MS;
  const interval = config.ORGANIZATION_INVITATION_EXPIRY_INTERVAL_MS;
  const bound = config.ORGANIZATION_INVITATION_EXPIRY_RUN_BOUND_MS;
  if (lifetime === undefined && interval === undefined && bound === undefined) return undefined;
  const missing = [
    ['ORGANIZATION_INVITATION_LIFETIME_MS', lifetime],
    ['ORGANIZATION_INVITATION_EXPIRY_INTERVAL_MS', interval],
    ['ORGANIZATION_INVITATION_EXPIRY_RUN_BOUND_MS', bound],
  ] as const;
  const absent = missing.filter(([, value]) => value === undefined);
  if (
    absent.length > 0 ||
    interval === undefined ||
    bound === undefined ||
    lifetime === undefined
  ) {
    throw new ConfigError(
      absent.map(([key]) => ({
        code: 'CONFIG_INVALID' as const,
        section: organizationInvitationsSection.name,
        key,
        message: 'is set together with the other invitation settings or not at all',
        owner: 'FIX-ID-007',
      })),
    );
  }
  if (bound >= interval) {
    throw new ConfigError([
      {
        code: 'CONFIG_INVALID',
        section: organizationInvitationsSection.name,
        key: 'ORGANIZATION_INVITATION_EXPIRY_RUN_BOUND_MS',
        message: 'must be shorter than ORGANIZATION_INVITATION_EXPIRY_INTERVAL_MS',
        owner: 'FIX-ID-007',
      },
    ]);
  }
  return Object.freeze({
    lifetimeMs: lifetime,
    expiry: Object.freeze({ intervalMs: interval, runBoundMs: bound }),
  });
}

/** The FD-14 statement 8 window a consumer marker is kept: the horizon must stay below it (D13). */
export const MARKER_WINDOW_MS = 30 * 86_400_000;

/**
 * D13: the longest time after an event's first delivery in which it can be delivered again, from
 * the configured settings: the dispatcher republishing an unmarked row (every attempt at the
 * maximum back-off plus the publish bound), then the runner retrying it (every attempt at the
 * maximum back-off plus the timeout) and one stalled-lock expiry (twice the timeout). A parked row
 * replayed by hand is outside it and covered by the operations note (README).
 */
export function redeliveryHorizonMs(
  dispatch: Pick<DispatchSettings, 'maxAttempts' | 'backoffMaxMs' | 'publishTimeoutMs'>,
  consumer: EventJobWorkerSettings,
): number {
  return (
    dispatch.maxAttempts * (dispatch.backoffMaxMs + dispatch.publishTimeoutMs) +
    consumer.maxAttempts * (consumer.backoffMaxMs + consumer.jobTimeoutMs) +
    2 * consumer.jobTimeoutMs
  );
}

/** A `ConfigError` when the horizon reaches the marker window: markers could expire too early. */
export function assertRedeliveryHorizon(
  dispatch: Pick<DispatchSettings, 'maxAttempts' | 'backoffMaxMs' | 'publishTimeoutMs'>,
  consumer: EventJobWorkerSettings,
): void {
  if (redeliveryHorizonMs(dispatch, consumer) >= MARKER_WINDOW_MS) {
    throw new ConfigError([
      {
        code: 'CONFIG_INVALID',
        section: eventConsumerSection.name,
        key: 'EVENT_CONSUMER_MAX_ATTEMPTS',
        message:
          'the redelivery horizon of the dispatcher and consumer settings must stay below the 30-day consumer marker window (FD-14 statement 8)',
        owner: OWNER,
      },
    ]);
  }
}
