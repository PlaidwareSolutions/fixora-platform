import { createHash } from 'node:crypto';

import { isRecord } from '@fixora/shared-types';

import { type FlagDefinition, isFlagDefinition } from './definition.js';
import type { FlagSource } from './source.js';
import {
  type FlagRule,
  type FlagTarget,
  TARGET_ATTRIBUTES,
  isTargetValue,
  readFlagState,
} from './state.js';

/** The request facts a flag is resolved against. */
export interface FlagContext {
  readonly environment: string;
  readonly market?: string;
  readonly trade?: string;
  readonly cohort?: string;
  /** A stable identifier used only to compute a percentage bucket; never kept in the result. */
  readonly subject?: string;
}

export interface ResolveFlagInput {
  readonly flag: FlagDefinition;
  readonly context: FlagContext;
}

export interface ResolveFlagDependencies {
  readonly source: FlagSource;
  /** The resolution clock; the system clock by default. Injected for deterministic tests. */
  readonly clock?: () => Date;
}

/** Why a flag resolved as it did. Every path that is not an explicit match is off. */
export const RESOLUTION_REASONS = Object.freeze([
  'rule-on',
  'rule-off',
  'percentage',
  'no-subject',
  'no-match',
  'no-state',
  'invalid-state',
  'source-unavailable',
] as const);
export type ResolutionReason = (typeof RESOLUTION_REASONS)[number];

/**
 * The frozen result of one resolution: whether the behaviour is on, why, from which version of the
 * flag's rules, and when. It is what exposure telemetry needs (finding F-12) and nothing else; it
 * is never an input to authorisation, consent, policy or eligibility.
 */
export interface FlagResolution {
  readonly flag: string;
  readonly version?: string;
  readonly enabled: boolean;
  readonly reason: ResolutionReason;
  readonly evaluatedAt: Date;
}

const MAX_SUBJECT_LENGTH = 256;
const CONTROL_CHARACTER = /\p{Cc}/u;
const SOURCE_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;

/**
 * The stable percentage bucket of a subject for a flag (FIX-PLAT-007 D-5): the first four bytes of
 * SHA-256 of `"<flag>:<subject>"` as an unsigned integer, modulo 100. Deterministic for the same
 * flag and subject, independent across flags, and free of randomness and the clock.
 */
export function rolloutBucket(flag: string, subject: string): number {
  return createHash('sha256').update(`${flag}:${subject}`, 'utf8').digest().readUInt32BE(0) % 100;
}

function readContext(value: unknown): FlagContext | undefined {
  if (!isRecord(value) || !isTargetValue(value.environment)) return undefined;
  const context: Record<string, string> = { environment: value.environment };
  for (const [name, attribute] of Object.entries(value)) {
    if (name === 'environment') continue;
    if (name === 'subject') {
      if (
        typeof attribute !== 'string' ||
        attribute.trim() === '' ||
        attribute.length > MAX_SUBJECT_LENGTH ||
        CONTROL_CHARACTER.test(attribute)
      ) {
        return undefined;
      }
      context.subject = attribute;
      continue;
    }
    if (!TARGET_ATTRIBUTES.some((known) => known === name) || !isTargetValue(attribute)) {
      return undefined;
    }
    context[name] = attribute;
  }
  return context as unknown as FlagContext;
}

function matches(target: FlagTarget, context: FlagContext): boolean {
  return TARGET_ATTRIBUTES.every(
    (attribute) => target[attribute] === undefined || target[attribute] === context[attribute],
  );
}

function isSource(value: unknown): value is FlagSource {
  return (
    isRecord(value) &&
    typeof value.name === 'string' &&
    SOURCE_NAME.test(value.name) &&
    typeof value.flagState === 'function'
  );
}

function decide(
  rule: FlagRule,
  flag: string,
  context: FlagContext,
): { enabled: boolean; reason: ResolutionReason } {
  if (!rule.enabled) return { enabled: false, reason: 'rule-off' };
  if (rule.percentage === undefined) return { enabled: true, reason: 'rule-on' };
  if (context.subject === undefined) return { enabled: false, reason: 'no-subject' };
  return { enabled: rolloutBucket(flag, context.subject) < rule.percentage, reason: 'percentage' };
}

/**
 * Resolves whether a declared flag is on for a request (FIX-PLAT-007). Pure and deterministic
 * given the state, the context and the clock: it asks the source once and caches, logs, persists
 * and publishes nothing. Off by default (D-4): no state, an invalid state, a failing source, no
 * matching rule and a percentage rule without a subject all resolve off, with the reason recorded.
 * Only a programming error throws: an undeclared flag, an invalid context or invalid dependencies
 * are a `TypeError`. The result is a release-control answer and never authority.
 */
export async function resolveFlag(
  input: ResolveFlagInput,
  deps: ResolveFlagDependencies,
): Promise<FlagResolution> {
  if (!isRecord(input)) throw new TypeError('resolveFlag: input must be an object');
  if (!isRecord(deps)) throw new TypeError('resolveFlag: deps must be an object');
  const definition: unknown = input.flag;
  if (!isFlagDefinition(definition)) {
    throw new TypeError('resolveFlag: input.flag must be a flag declared with defineFlag');
  }
  const context = readContext(input.context);
  if (context === undefined) {
    throw new TypeError(
      'resolveFlag: input.context must have a non-blank environment and only market, trade, cohort and subject within the bounds',
    );
  }
  const source: unknown = deps.source;
  if (!isSource(source)) {
    throw new TypeError(
      'resolveFlag: deps.source must be a FlagSource with a valid name and a flagState function',
    );
  }
  const clock = deps.clock ?? (() => new Date());
  if (typeof clock !== 'function')
    throw new TypeError('resolveFlag: deps.clock must be a function');
  const at: unknown = clock();
  if (!(at instanceof Date) || Number.isNaN(at.getTime())) {
    throw new TypeError('resolveFlag: deps.clock must return a valid Date');
  }
  const evaluatedAt = new Date(at.getTime());
  const result = (enabled: boolean, reason: ResolutionReason, version?: string): FlagResolution =>
    Object.freeze(
      version === undefined
        ? { flag: definition.key, enabled, reason, evaluatedAt }
        : { flag: definition.key, version, enabled, reason, evaluatedAt },
    );

  let returned: unknown;
  try {
    returned = await source.flagState(definition.key, new Date(at.getTime()));
  } catch {
    return result(false, 'source-unavailable');
  }
  if (returned === undefined) return result(false, 'no-state');
  const state = readFlagState(returned, definition.key);
  if (state === undefined) return result(false, 'invalid-state');

  const rule = state.rules.find((candidate) => matches(candidate.target, context));
  if (rule === undefined) return result(false, 'no-match', state.version);
  const { enabled, reason } = decide(rule, definition.key, context);
  return result(enabled, reason, state.version);
}
