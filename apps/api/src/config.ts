import { type SectionValues, defineSection, field } from '@fixora/platform-config';

const OWNER = 'FIX-API-001';

/**
 * The `api` configuration category (FIX-API-001, decision D6): the three operational settings of
 * the HTTP process, each required with no default, composed by `fixora-api` only. None is a
 * founder, legal or commercial threshold; each environment states its own values.
 */
export const apiSection = defineSection('api', {
  PORT: field.integer({
    min: 0,
    max: 65535,
    description:
      'TCP port the API listens on; Railway injects it; 0 asks the operating system for an ephemeral port',
    owner: OWNER,
  }),
  API_BODY_LIMIT_BYTES: field.integer({
    min: 1024,
    description: 'Upper bound on one JSON request body, in bytes; a larger body is refused',
    owner: OWNER,
  }),
  API_REQUEST_TIMEOUT_MS: field.integer({
    min: 100,
    description:
      'Upper bound on reading and handling one request, in milliseconds; a slower request is answered with a timeout',
    owner: OWNER,
  }),
});

export type ApiConfig = SectionValues<typeof apiSection.fields>;

/** The settings the server needs, in the vocabulary of the code rather than of the environment. */
export interface ApiSettings {
  readonly port: number;
  readonly bodyLimitBytes: number;
  readonly requestTimeoutMs: number;
}

/** The server's settings from the loaded section; the section's bounds are the one validation. */
export function apiSettingsFrom(config: ApiConfig): ApiSettings {
  const settings: ApiSettings = {
    port: config.PORT,
    bodyLimitBytes: config.API_BODY_LIMIT_BYTES,
    requestTimeoutMs: config.API_REQUEST_TIMEOUT_MS,
  };
  return Object.freeze(settings);
}
