/**
 * @fixora/platform-policy/testing (FIX-PLAT-006).
 *
 * A deterministic in-memory `PolicySource`, on its own entry point so that it is never part of the
 * root export surface. Test-only by contract: a deployable's bootstrap must never compose it; the
 * production source is Trust & Risk's (FIX-RISK-001). It answers only what it was configured
 * with, keyed by policy name and the exact scope object; anything else has no active version.
 */
import { type JsonObject, isRecord } from '@fixora/shared-types';

import { isPolicyName } from './definition.js';
import { frozenJsonCopy } from './json.js';
import type { PolicyScope, PolicySource } from './source.js';
import type { PolicyVersion } from './version.js';

export interface InMemoryPolicyEntry {
  /** The scope object this version applies to, matched exactly (key order ignored); `{}` by default. */
  readonly scope?: JsonObject;
  readonly version: PolicyVersion;
}

export interface InMemoryPolicySourceOptions {
  readonly name?: string;
  readonly entries: readonly InMemoryPolicyEntry[];
}

export interface InMemoryPolicySource extends PolicySource {
  /** How many times `activeVersion` was called. */
  readonly lookupCount: number;
  /** Until `setAvailable`, every lookup rejects with `error`. */
  setUnavailable(error: Error): void;
  setAvailable(): void;
}

/** A canonical text of a JSON value with object keys sorted, for exact scope matching. */
function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (isRecord(value)) {
    return `{${Object.keys(value)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${canonical(value[key])}`)
      .join(',')}}`;
  }
  return JSON.stringify(value);
}

export function createInMemoryPolicySource(
  options: InMemoryPolicySourceOptions,
): InMemoryPolicySource {
  if (!isRecord(options) || !Array.isArray(options.entries)) {
    throw new TypeError('createInMemoryPolicySource: options.entries must be an array');
  }
  const name = options.name ?? 'in-memory-policy-source';
  const entries = new Map<string, PolicyVersion>();
  options.entries.forEach((entry: unknown, index) => {
    const fields: Record<string, unknown> = isRecord(entry) ? entry : {};
    const scope = frozenJsonCopy(fields.scope ?? {});
    const version: unknown = fields.version;
    if (
      !isRecord(scope) ||
      Array.isArray(scope) ||
      !isRecord(version) ||
      !isPolicyName(version.policy)
    ) {
      throw new TypeError(
        `createInMemoryPolicySource: entry ${String(index + 1)} must be { scope?, version: { policy, version, values } }`,
      );
    }
    const key = `${version.policy} ${canonical(scope)}`;
    if (entries.has(key)) {
      throw new TypeError(
        `createInMemoryPolicySource: entry ${String(index + 1)} duplicates a policy and scope`,
      );
    }
    entries.set(key, version as unknown as PolicyVersion);
  });

  let unavailable: Error | undefined;
  let count = 0;
  const source: InMemoryPolicySource = {
    name,
    get lookupCount() {
      return count;
    },
    activeVersion(policy: string, scope: PolicyScope) {
      count += 1;
      if (unavailable !== undefined) return Promise.reject(unavailable);
      return Promise.resolve(entries.get(`${policy} ${canonical(scope)}`));
    },
    setUnavailable(error: Error) {
      unavailable = error;
    },
    setAvailable() {
      unavailable = undefined;
    },
  };
  return Object.freeze(source);
}
