/**
 * @fixora/platform-retention (FIX-DATA-007).
 *
 * The retention registry: `RETENTION_CLASSES` lists every data class whose rows expire, with its
 * owner, window, deciding source (FD-14 statement 8), classification, status and the export name of
 * the owner's expiry operation; deferred classes carry their reason and blocking decision.
 * `validateRetentionRegistry` and `validateRetentionBindings` return the D2 findings, codes only.
 * `windowParams` and `readRetentionCutoff` give the UTC reading of a window (decision D3), and
 * `RetentionOperation` is the contract each owning package implements (decision D4).
 * `createRetentionExpiryJob` is the scheduled job that calls those operations in bounded, audited
 * batches (decisions D9, D16), configured by the `retention_expiry` section (D10) and observed through
 * the retention metrics (D11). Server-only; nothing here deletes a row itself.
 */
export { retentionExpirySection, retentionExpirySettingsFrom } from './config.js';
export type { RetentionExpiryConfig, RetentionExpirySettings } from './config.js';
export {
  RETENTION_EXPIRE_ACTION,
  RETENTION_EXPIRY_JOB_NAME,
  createRetentionExpiryJob,
} from './expiry-job.js';
export type { ClassOutcome, ClassSummary, RetentionExpiryJobOptions } from './expiry-job.js';
export {
  RETENTION_CLASS_FAILURES,
  RETENTION_INSTRUMENTS,
  RETENTION_OVERDUE_OLDEST_AGE,
  RETENTION_ROWS_EXPIRED,
} from './metrics.js';
export { MAX_RETENTION_BATCH_SIZE, RETENTION_EXPIRY_ACTOR_KEY } from './operation.js';
export type {
  RetentionActor,
  RetentionExpireInput,
  RetentionExpireResult,
  RetentionOperation,
  RetentionOverdueInput,
} from './operation.js';
export {
  DATA_CLASSIFICATIONS,
  RETENTION_CLASSES,
  activeRetentionClass,
  activeRetentionClasses,
} from './registry.js';
export type {
  ActiveRetentionClass,
  DataClassification,
  DeferredRetentionClass,
  RetentionClass,
  RetentionRegistry,
  RetentionWindow,
} from './registry.js';
export {
  MAX_RETENTION_CLASS_ID_LENGTH,
  RETENTION_CLASS_ID_PATTERN,
  RETENTION_FINDING_CODES,
  RetentionRegistryError,
  formatRetentionFinding,
  isRetentionClassId,
  validateRetentionBindings,
  validateRetentionBudget,
  validateRetentionRegistry,
} from './validate.js';
export type { RetentionBindings, RetentionFinding, RetentionFindingCode } from './validate.js';
export {
  MAX_WINDOW_DAYS,
  MAX_WINDOW_YEARS,
  describeWindow,
  isRetentionWindow,
  readRetentionCutoff,
  windowParams,
} from './window.js';
export type { RetentionCutoff, WindowParams } from './window.js';
