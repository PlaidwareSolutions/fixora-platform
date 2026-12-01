import { isRecord } from '@fixora/shared-types';

/**
 * The targeting dimensions of a rule (FIX-PLAT-007 D-3; Initial Deployment Specification section
 * 38): environment, market, trade and cohort. A rule matches when every attribute it names equals
 * the request context's attribute; an attribute it does not name matches anything.
 */
export const TARGET_ATTRIBUTES = Object.freeze([
  'environment',
  'market',
  'trade',
  'cohort',
] as const);
export type TargetAttribute = (typeof TARGET_ATTRIBUTES)[number];
export type FlagTarget = Readonly<Partial<Record<TargetAttribute, string>>>;

/**
 * One rollout rule. `enabled: true` turns the flag on for the target, for every subject or, with
 * `percentage`, for the subjects whose stable bucket falls below it; `enabled: false` turns it off
 * for the target. A percentage is a rollout knob (an integer from 0 to 100), not a business
 * threshold.
 */
export type FlagRule =
  | { readonly target: FlagTarget; readonly enabled: true; readonly percentage?: number }
  | { readonly target: FlagTarget; readonly enabled: false };

/**
 * The state of one flag as a `FlagSource` supplies it: which flag, which version of its rules, and
 * the rules in the order they are evaluated. The first matching rule wins; the source decides the
 * order, so no specificity rule is invented here (FIX-PLAT-007 D-3).
 */
export interface FlagState {
  readonly flag: string;
  readonly version: string;
  readonly rules: readonly FlagRule[];
}

const MAX_VERSION_LENGTH = 64;
const MAX_ATTRIBUTE_LENGTH = 64;
/** The most rules one state holds (an implementation bound, FIX-PLAT-007). */
export const MAX_FLAG_RULES = 1000;
const CONTROL_CHARACTER = /\p{Cc}/u;

export function isTargetValue(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.trim() !== '' &&
    value.length <= MAX_ATTRIBUTE_LENGTH &&
    !CONTROL_CHARACTER.test(value)
  );
}

function readTarget(value: unknown): FlagTarget | undefined {
  if (!isRecord(value)) return undefined;
  const target: Record<string, string> = {};
  for (const [name, attribute] of Object.entries(value)) {
    if (!TARGET_ATTRIBUTES.some((known) => known === name) || !isTargetValue(attribute)) {
      return undefined;
    }
    target[name] = attribute;
  }
  return Object.freeze(target);
}

function readRule(value: unknown): FlagRule | undefined {
  if (!isRecord(value)) return undefined;
  const keys = Object.keys(value);
  const target = readTarget(value.target);
  if (target === undefined) return undefined;
  if (value.enabled === false) {
    return keys.length === 2 && keys.includes('target')
      ? Object.freeze({ target, enabled: false })
      : undefined;
  }
  if (value.enabled !== true) return undefined;
  const percentage: unknown = value.percentage;
  if (percentage === undefined) {
    return keys.length === 2 ? Object.freeze({ target, enabled: true }) : undefined;
  }
  if (
    keys.length !== 3 ||
    typeof percentage !== 'number' ||
    !Number.isInteger(percentage) ||
    percentage < 0 ||
    percentage > 100
  ) {
    return undefined;
  }
  return Object.freeze({ target, enabled: true, percentage });
}

/**
 * Reads a list of rules exactly as a state carries them (FIX-PLAT-010: the governed write path
 * accepts only what the resolver would read): at most `MAX_FLAG_RULES` well-formed rules naming only the
 * targeting attributes, in order. Returns a frozen copy, or `undefined`. Never throws.
 */
export function readFlagRules(value: unknown): readonly FlagRule[] | undefined {
  try {
    if (!Array.isArray(value) || value.length > MAX_FLAG_RULES) return undefined;
    const copied: FlagRule[] = [];
    for (const rule of value as unknown[]) {
      const read = readRule(rule);
      if (read === undefined) return undefined;
      copied.push(read);
    }
    return Object.freeze(copied);
  } catch {
    return undefined;
  }
}

/**
 * Reads what a source returned as the state of `flag`, or `undefined` when it is not exactly one:
 * the right flag, a version identifier, and a list of well-formed rules with only the known
 * targeting attributes. Returns a frozen copy. Never throws.
 */
export function readFlagState(value: unknown, flag: string): FlagState | undefined {
  try {
    if (!isRecord(value) || value.flag !== flag) return undefined;
    const version: unknown = value.version;
    if (
      typeof version !== 'string' ||
      version.trim() === '' ||
      version.length > MAX_VERSION_LENGTH ||
      CONTROL_CHARACTER.test(version)
    ) {
      return undefined;
    }
    const rules = readFlagRules(value.rules);
    if (rules === undefined) return undefined;
    return Object.freeze({ flag, version, rules });
  } catch {
    return undefined;
  }
}
