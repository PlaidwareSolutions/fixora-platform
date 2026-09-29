import { APP_ENVIRONMENTS, type AppEnvironment, type RuntimeConfig } from '@fixora/platform-config';
import { isRecord } from '@fixora/shared-types';

/**
 * What every log line says about the process that wrote it (Initial Deployment Specification
 * section 45; Deployment Manifest section 20; Day-4 section 38). The key names follow the
 * Initial Deployment Specification; Day-4 names the same three `environment`, `service` and
 * `version`, a naming discrepancy recorded as finding V1 of the FIX-PLAT-002 implementation record.
 */
export interface ServiceIdentity {
  readonly service_name: string;
  readonly service_version: string;
  readonly environment: AppEnvironment;
}

/**
 * Maps the runtime section of `@fixora/platform-config` (FIX-PLAT-001) onto the identity: the
 * values come from `SERVICE_NAME`, `SERVICE_VERSION` and `APP_ENV`, validated there, never read
 * from the environment here. `NODE_ENV` is not part of the identity and is not logged.
 */
export function serviceIdentityFrom(runtime: RuntimeConfig): ServiceIdentity {
  return Object.freeze({
    service_name: runtime.SERVICE_NAME,
    service_version: runtime.SERVICE_VERSION,
    environment: runtime.APP_ENV,
  });
}

function isNonBlank(value: unknown): value is string {
  return typeof value === 'string' && value.trim() !== '';
}

/** Runtime guard for a JavaScript caller or an unsafe cast; a TypeScript caller is checked by the type. */
export function isServiceIdentity(value: unknown): value is ServiceIdentity {
  return (
    isRecord(value) &&
    isNonBlank(value.service_name) &&
    isNonBlank(value.service_version) &&
    APP_ENVIRONMENTS.some((environment) => environment === value.environment)
  );
}
