/**
 * @fixora/platform-policy/testing (FIX-PLAT-006).
 *
 * A deterministic in-memory `PolicySource`, on its own entry point so that it is never part of the
 * root export surface. Test-only by contract: a deployable's bootstrap must never compose it; the
 * production source is Trust & Risk's adapter (`createTrustRiskPolicySource`, FIX-RISK-002), which
 * resolves scope precedence, effective dating and lifecycle state over its `risk` tables under
 * ADR-0010 PE-3 to PE-6. The in-memory source answers only what it was configured with, keyed by
 * policy name and the exact scope object; anything else has no active version, and it ignores `at`.
 *
 * `policySourceContractCases` is the port-level `PolicySource` contract of ADR-0010 (Consequences,
 * "Minimum supporting change to platform/policy"): one version or `undefined`, a rejection on any
 * failure, no caching between calls, no mutation of the arguments. Both the in-memory source and
 * the Trust & Risk adapter pass it. Scope semantics are not part of it (they are tested only in
 * Trust & Risk). It is framework-agnostic, importing no test runner, so that this shipped entry
 * never loads a development dependency: each test file runs the returned cases with its own runner.
 */
import { type JsonObject, isRecord } from '@fixora/shared-types';

import { type ParameterSpec, type PolicyDefinition, isPolicyName } from './definition.js';
import { frozenJsonCopy } from './json.js';
import type { PolicyScope, PolicySource } from './source.js';
import { type ParameterValue, type PolicyVersion, readVersion } from './version.js';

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
  /**
   * Replaces every configured entry at once, checked as `createInMemoryPolicySource` checks them;
   * on a bad entry the `TypeError` leaves the current entries unchanged. Lets a test change what
   * the source answers between two calls (the contract suite's no-caching case).
   */
  replaceEntries(entries: readonly InMemoryPolicyEntry[]): void;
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

/** Checks `entries` and returns them keyed by policy name and canonical scope; a `TypeError` otherwise. */
function entryMap(owner: string, entries: unknown): Map<string, PolicyVersion> {
  if (!Array.isArray(entries)) throw new TypeError(`${owner}: entries must be an array`);
  const map = new Map<string, PolicyVersion>();
  entries.forEach((entry: unknown, index) => {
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
        `${owner}: entry ${String(index + 1)} must be { scope?, version: { policy, version, values } }`,
      );
    }
    const key = `${version.policy} ${canonical(scope)}`;
    if (map.has(key)) {
      throw new TypeError(`${owner}: entry ${String(index + 1)} duplicates a policy and scope`);
    }
    map.set(key, version as unknown as PolicyVersion);
  });
  return map;
}

export function createInMemoryPolicySource(
  options: InMemoryPolicySourceOptions,
): InMemoryPolicySource {
  if (!isRecord(options) || !Array.isArray(options.entries)) {
    throw new TypeError('createInMemoryPolicySource: options.entries must be an array');
  }
  const name = options.name ?? 'in-memory-policy-source';
  let entries = entryMap('createInMemoryPolicySource', options.entries);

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
    replaceEntries(replacement: readonly InMemoryPolicyEntry[]) {
      entries = entryMap('replaceEntries', replacement);
    },
  };
  return Object.freeze(source);
}

/** The values of a version of the harness's policy, one per declared parameter. */
export type ContractValues = Readonly<Record<string, ParameterValue>>;

/**
 * What a `PolicySource` implementation hands the contract suite: one policy and one scope to ask
 * about, and the means to change and break what backs the source between calls.
 */
export interface PolicySourceContractHarness<P extends ParameterSpec = ParameterSpec> {
  /** The source under test, the one object every case calls. */
  readonly source: PolicySource;
  /** The policy the cases ask for; the installed versions are read against it with `readVersion`. */
  readonly definition: PolicyDefinition<P>;
  /** The scope every case asks with; an installed version applies to it. */
  readonly scope: PolicyScope;
  /** A well-formed policy name with no version behind the source. */
  readonly otherPolicy: string;
  /** Two distinct sets of values for `definition`, each supplying every declared parameter. */
  readonly values: readonly [ContractValues, ContractValues];
  /**
   * True when the source honours `at` (resolves effective dating): `before` must then be given,
   * and the case "an instant before the installed version applies" runs. The in-memory source
   * ignores `at` and declares `false`.
   */
  readonly honoursAt: boolean;
  /** An instant at which the most recently installed version applies. */
  at(): Date;
  /** An instant before the most recently installed version applies (when `honoursAt`). */
  before?(): Date;
  /** Makes a version of `definition` holding `values` the one answer for `scope` from now on. */
  install(values: ContractValues): Promise<void>;
  /** Leaves no version of `definition` for `scope`. */
  clear(): Promise<void>;
  /** Makes every later lookup fail in the backing store until `restore`. */
  fail(): Promise<void>;
  restore(): Promise<void>;
}

/** One named case; `skip` holds the reason when the case does not apply to this source. */
export interface PolicySourceContractCase {
  readonly name: string;
  readonly skip?: string;
  run(): Promise<void>;
}

class ContractViolation extends Error {
  override readonly name = 'PolicySourceContractViolation';
}

function violated(caseName: string, what: string): never {
  throw new ContractViolation(`PolicySource contract, "${caseName}": ${what}`);
}

function checkedHarness<P extends ParameterSpec>(harness: unknown): PolicySourceContractHarness<P> {
  if (
    !isRecord(harness) ||
    !isRecord(harness.source) ||
    typeof harness.source.activeVersion !== 'function' ||
    !isRecord(harness.definition) ||
    !isRecord(harness.scope) ||
    !isPolicyName(harness.otherPolicy) ||
    !Array.isArray(harness.values) ||
    harness.values.length !== 2 ||
    typeof harness.honoursAt !== 'boolean' ||
    typeof harness.at !== 'function' ||
    (harness.honoursAt && typeof harness.before !== 'function') ||
    typeof harness.install !== 'function' ||
    typeof harness.clear !== 'function' ||
    typeof harness.fail !== 'function' ||
    typeof harness.restore !== 'function'
  ) {
    throw new TypeError(
      'policySourceContractCases: harness must be { source, definition, scope, otherPolicy, values: [a, b], honoursAt, at, before? (when honoursAt), install, clear, fail, restore }',
    );
  }
  return harness as unknown as PolicySourceContractHarness<P>;
}

/**
 * The port-level `PolicySource` contract as named cases (ADR-0010; AC-08 of FIX-RISK-002). Each
 * case resolves when the source keeps the contract and rejects with an error naming the case and
 * the broken rule otherwise. The cases change the harness's backing store, so a runner runs them
 * one after another, never concurrently:
 *
 * 1. no installed version gives `undefined`;
 * 2. an installed version is returned as exactly one `PolicyVersion` of the asked policy, holding the
 *    installed values (`readVersion` reads it as `resolved`);
 * 3. another policy name gives `undefined`;
 * 4. a failing backing store rejects, never resolves to `undefined`;
 * 5. no caching: a version installed, or cleared, between two calls is seen by the second call;
 * 6. a call does not mutate its arguments;
 * 7. when the source honours `at`: an instant before the installed version applies gives `undefined`
 *    (skipped, with the reason, for a source that ignores `at`).
 */
export function policySourceContractCases<P extends ParameterSpec>(
  harness: PolicySourceContractHarness<P>,
): readonly PolicySourceContractCase[] {
  const h = checkedHarness<P>(harness);
  const policy = h.definition.name;
  const [first, second] = h.values;
  const ask = (name = policy, at = h.at()) => h.source.activeVersion(name, h.scope, at);

  function expectVersion(caseName: string, returned: unknown, values: ContractValues): void {
    if (Array.isArray(returned)) violated(caseName, 'returned a list instead of one version');
    const reading = readVersion(returned, h.definition);
    if (reading.kind !== 'resolved') {
      violated(caseName, `returned no resolved version of "${policy}" (${reading.kind})`);
    }
    if (canonical(reading.values) !== canonical(values)) {
      violated(caseName, 'returned values other than the installed ones');
    }
  }

  const named = (
    name: string,
    body: (caseName: string) => Promise<void>,
    skip?: string,
  ): PolicySourceContractCase =>
    Object.freeze({ name, ...(skip === undefined ? {} : { skip }), run: () => body(name) });

  const cases: PolicySourceContractCase[] = [
    named('no installed version gives undefined', async (name) => {
      await h.clear();
      if ((await ask()) !== undefined) violated(name, 'returned a version with none installed');
    }),
    named(
      'an installed version is returned as exactly one version of the asked policy',
      async (name) => {
        await h.install(first);
        expectVersion(name, await ask(), first);
      },
    ),
    named('another policy name gives undefined', async (name) => {
      await h.install(first);
      if ((await ask(h.otherPolicy)) !== undefined) {
        violated(name, 'returned a version for another policy');
      }
    }),
    named('a failing backing store rejects, never resolves to undefined', async (name) => {
      await h.install(first);
      await h.fail();
      let rejected = false;
      try {
        await ask();
      } catch {
        rejected = true;
      } finally {
        await h.restore();
      }
      if (!rejected) violated(name, 'resolved while its backing store was failing');
    }),
    named('no caching: a change between two calls is seen by the second call', async (name) => {
      await h.install(first);
      expectVersion(name, await ask(), first);
      await h.install(second);
      expectVersion(name, await ask(), second);
      await h.clear();
      if ((await ask()) !== undefined)
        violated(name, 'still returned a version after it was cleared');
    }),
    named('a call does not mutate its arguments', async (name) => {
      await h.install(first);
      const scopeBefore = canonical(h.scope);
      const at = h.at();
      const time = at.getTime();
      await h.source.activeVersion(policy, h.scope, at);
      if (canonical(h.scope) !== scopeBefore) violated(name, 'changed the scope argument');
      if (at.getTime() !== time) violated(name, 'changed the at argument');
    }),
    named(
      'an instant before the installed version applies gives undefined',
      async (name) => {
        await h.clear();
        await h.install(first);
        const before = h.before?.();
        if (!(before instanceof Date)) violated(name, 'the harness gave no before() instant');
        if ((await ask(policy, before)) !== undefined) {
          violated(name, 'returned a version before its effective start');
        }
      },
      h.honoursAt
        ? undefined
        : 'this source ignores at (it declares honoursAt: false), so effective dating is not its contract',
    ),
  ];
  return Object.freeze(cases);
}
