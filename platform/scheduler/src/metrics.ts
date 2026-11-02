import { defineCounter, defineGauge, defineHistogram } from '@fixora/platform-observability';

/*
 * The scheduler's instruments (FIX-DATA-007 D11). Labels are closed sets: `job` is a registered job
 * name and `outcome` one of the four run outcomes. No threshold lives here; alerting on them is an
 * operational decision (OD-DATA-007-01).
 */

export const SCHEDULER_TICKS_SKIPPED = defineCounter({
  name: 'scheduler.ticks.skipped',
  unit: '1',
  description: 'Ticks of a scheduled job that did not run because another instance held its lease',
  labels: ['job'],
});

export const SCHEDULER_RUN_DURATION = defineHistogram({
  name: 'scheduler.run.duration',
  unit: 'ms',
  description: 'Duration of one run of a scheduled job, by its outcome',
  labels: ['job', 'outcome'],
});

export const SCHEDULER_LAST_SUCCESS_AGE = defineGauge({
  name: 'scheduler.last_success.age',
  unit: 'ms',
  description:
    'Time since the last succeeded run of a scheduled job, read from its run-state row on every tick of every instance; absent until the first success',
  labels: ['job'],
});

/** Every instrument the scheduler declares. */
export const SCHEDULER_INSTRUMENTS = Object.freeze([
  SCHEDULER_TICKS_SKIPPED,
  SCHEDULER_RUN_DURATION,
  SCHEDULER_LAST_SUCCESS_AGE,
]);
