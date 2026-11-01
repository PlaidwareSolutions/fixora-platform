import { type SectionValues, defineSection, field } from '@fixora/platform-config';

const OWNER = 'FIX-OBS-001';

/**
 * The `worker_health` configuration category (FIX-OBS-001, decision D6): the private health listener
 * of `fixora-worker`, composed only when both settings are set, since the worker has no public
 * ingress (Deployment Manifest section 11) and whether the platform needs an HTTP probe for it is
 * FIX-DEP-001's. Neither is a founder, legal or commercial threshold.
 */
export const workerHealthSection = defineSection('worker_health', {
  WORKER_HEALTH_PORT: field
    .integer({
      min: 1,
      max: 65535,
      description:
        'Private port of the worker health listener (/health/live, /health/ready); unset: no listener',
      owner: OWNER,
    })
    .optional(),
  WORKER_HEALTH_CHECK_TIMEOUT_MS: field
    .integer({
      min: 100,
      description:
        'Bound on the worker readiness checks (database and Redis ping), in milliseconds; set with WORKER_HEALTH_PORT',
      owner: OWNER,
    })
    .optional(),
});

export type WorkerHealthConfig = SectionValues<typeof workerHealthSection.fields>;

export interface WorkerHealthSettings {
  readonly port: number;
  readonly checkTimeoutMs: number;
}

/** Both set, or neither: a half-configured listener is refused at startup. */
export function workerHealthSettingsFrom(
  config: WorkerHealthConfig,
): WorkerHealthSettings | undefined {
  const port = config.WORKER_HEALTH_PORT;
  const timeout = config.WORKER_HEALTH_CHECK_TIMEOUT_MS;
  if (port === undefined && timeout === undefined) return undefined;
  if (port === undefined || timeout === undefined) {
    throw new TypeError(
      'WORKER_HEALTH_PORT and WORKER_HEALTH_CHECK_TIMEOUT_MS are set together or not at all',
    );
  }
  return Object.freeze({ port, checkTimeoutMs: timeout });
}
