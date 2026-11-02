import { ConfigError, type SectionValues, defineSection, field } from '@fixora/platform-config';

const OWNER = 'FIX-DATA-007';

/**
 * The `retention_expiry` configuration category (FIX-DATA-007, decision D10): how often the expiry
 * job runs and how much one run may do, composed by `fixora-worker` only. All four are required with
 * no default. They are engineering values, like the outbox dispatch settings; none is a founder,
 * legal or commercial threshold. No variable can disable a class or change a window: the windows live
 * only in the registry. The upper bounds keep the delay small: while the batch budget suffices, a row
 * is deleted at most one interval plus one run bound after its window ends.
 */
export const retentionExpirySection = defineSection('retention_expiry', {
  RETENTION_EXPIRY_INTERVAL_MS: field.integer({
    min: 60_000,
    max: 86_400_000,
    description:
      'Time from the end of one retention expiry run to the start of the next, in milliseconds; at most one day',
    owner: OWNER,
  }),
  RETENTION_EXPIRY_BATCH_SIZE: field.integer({
    min: 1,
    // MAX_RETENTION_BATCH_SIZE, written as a literal so scripts/railway/rules.mjs reads the bound
    // (config.test.ts holds the two equal)
    max: 10_000,
    description: 'Most rows one expiry batch deletes, in one transaction with its audit record',
    owner: OWNER,
  }),
  RETENTION_EXPIRY_MAX_BATCHES_PER_RUN: field.integer({
    min: 1,
    max: 100_000,
    description:
      'Most batches one run executes over all active classes together; not below the number of active classes',
    owner: OWNER,
  }),
  RETENTION_EXPIRY_RUN_BOUND_MS: field.integer({
    min: 1_000,
    max: 86_400_000,
    description:
      'Longest one run continues before it stops between batches and records interrupted, in milliseconds; shorter than the interval. The run lease lasts twice this',
    owner: OWNER,
  }),
});

export type RetentionExpiryConfig = SectionValues<typeof retentionExpirySection.fields>;

/** The expiry job's settings, in the vocabulary of the code. */
export interface RetentionExpirySettings {
  readonly intervalMs: number;
  readonly batchSize: number;
  readonly maxBatchesPerRun: number;
  readonly runBoundMs: number;
}

/**
 * The settings from the loaded section. The section's bounds are the per-key validation; the one
 * cross-field rule (the run bound shorter than the interval, so a run and its lease end well before
 * the next tick) is refused here as a `ConfigError` naming the key, never a value, so the worker
 * prints it with the other configuration findings and exits.
 */
export function retentionExpirySettingsFrom(
  config: RetentionExpiryConfig,
): RetentionExpirySettings {
  if (config.RETENTION_EXPIRY_RUN_BOUND_MS >= config.RETENTION_EXPIRY_INTERVAL_MS) {
    throw new ConfigError([
      {
        code: 'CONFIG_INVALID',
        section: retentionExpirySection.name,
        key: 'RETENTION_EXPIRY_RUN_BOUND_MS',
        message: 'must be shorter than RETENTION_EXPIRY_INTERVAL_MS',
        owner: OWNER,
      },
    ]);
  }
  return Object.freeze({
    intervalMs: config.RETENTION_EXPIRY_INTERVAL_MS,
    batchSize: config.RETENTION_EXPIRY_BATCH_SIZE,
    maxBatchesPerRun: config.RETENTION_EXPIRY_MAX_BATCHES_PER_RUN,
    runBoundMs: config.RETENTION_EXPIRY_RUN_BOUND_MS,
  });
}
