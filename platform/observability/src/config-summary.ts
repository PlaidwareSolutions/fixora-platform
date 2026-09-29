import type { ConfigSummary } from '@fixora/platform-config';

import type { LogObject } from './record.js';

/** One declared configuration key as the startup log records it: where it came from, never what it holds. */
export interface ConfigKeyFields extends LogObject {
  readonly section: string;
  readonly key: string;
  readonly status: 'set' | 'default' | 'absent';
  readonly secret: boolean;
  readonly owner?: string;
}

export interface ConfigSummaryFields extends LogObject {
  readonly config_keys: readonly ConfigKeyFields[];
}

/**
 * The fields of the startup line that reports a loaded configuration, from the value-free
 * `ConfigSummary` that `@fixora/platform-config` returns for exactly this purpose (FIX-PLAT-001).
 * It carries which keys were set, defaulted or absent and nothing else; no value, secret or not,
 * exists in the summary, so none can reach the log. The bootstrap that loads the configuration
 * (FIX-API-001 for the API; the worker bootstraps once owned) writes the line.
 */
export function configSummaryFields(summary: ConfigSummary): ConfigSummaryFields {
  const config_keys = summary.keys.map((entry) => {
    const fields: ConfigKeyFields = {
      section: entry.section,
      key: entry.key,
      status: entry.status,
      secret: entry.secret,
      ...(entry.owner === undefined ? {} : { owner: entry.owner }),
    };
    return Object.freeze(fields);
  });
  return Object.freeze({ config_keys: Object.freeze(config_keys) });
}
