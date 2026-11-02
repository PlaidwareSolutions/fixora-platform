import { defineCounter, defineGauge } from '@fixora/platform-observability';

/*
 * The retention instruments (FIX-DATA-007 D11). `data_class` is a registered class id and
 * `error_code` a stable taxonomy code, both closed sets; no row identifier is ever a label. No
 * threshold lives here (OD-DATA-007-01).
 */

export const RETENTION_ROWS_EXPIRED = defineCounter({
  name: 'retention.rows.expired',
  unit: '1',
  description: 'Rows the retention expiry job deleted, in committed batches',
  labels: ['data_class'],
});

export const RETENTION_CLASS_FAILURES = defineCounter({
  name: 'retention.class.failures',
  unit: '1',
  description: 'Retention classes whose expiry failed in a run; the batch rolled back',
  labels: ['data_class', 'error_code'],
});

export const RETENTION_OVERDUE_OLDEST_AGE = defineGauge({
  name: 'retention.overdue.oldest_age',
  unit: 'ms',
  description:
    'How long the oldest row still past its retention window has been due; 0 when none is',
  labels: ['data_class'],
});

/** Every instrument the retention package declares. */
export const RETENTION_INSTRUMENTS = Object.freeze([
  RETENTION_ROWS_EXPIRED,
  RETENTION_CLASS_FAILURES,
  RETENTION_OVERDUE_OLDEST_AGE,
]);
