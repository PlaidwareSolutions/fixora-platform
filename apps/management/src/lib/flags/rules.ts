import type { FeatureFlagRolloutResponse, FeatureFlagRule } from '@fixora/api-client';

/**
 * The feature flag screen's rules (FIX-MGMT-006 D-4 to D-7): the closed list of targeting
 * attributes, the shape checks the server already makes (so a draft it would refuse is not offered
 * for confirmation; the server still decides), the plain-words reading of a rule list, and what a
 * proposal would turn on or off. A flag is release control, never authority: the screen offers only
 * the four targeting attributes and a percentage, never a permission, consent or safety rule
 * (Architecture Constitution section 13; FIX-PLAT-007 D-3).
 */

/**
 * The command keys of the flag screen (FIX-PLAT-010 D-10; the page key `feature-flag.read` is in
 * `../access`). The forms are shown only when the server's list holds their key; each route
 * authorises again.
 */
export const FEATURE_FLAG_PROPOSE_PERMISSION = 'feature-flag.propose';
export const FEATURE_FLAG_DECIDE_PERMISSION = 'feature-flag.decide';

/** The targeting attributes, in the resolver's order (`TARGET_ATTRIBUTES`, FIX-PLAT-007 D-3). */
export const TARGET_ATTRIBUTES = ['environment', 'market', 'trade', 'cohort'] as const;
export type TargetAttribute = (typeof TARGET_ATTRIBUTES)[number];

export const TARGET_LABEL: Readonly<Record<TargetAttribute, string>> = Object.freeze({
  environment: 'Environment',
  market: 'Market',
  trade: 'Trade',
  cohort: 'Cohort',
});

/** The server's bounds (`platform/feature-flags`: state and commands). */
export const MAX_TARGET_LENGTH = 64;
export const MAX_RULES = 1000;
export const MAX_REASON_LENGTH = 1000;
const CONTROL = /\p{Cc}/u;

/** One rule as typed: every field is text, so a half-typed rule is kept as typed. */
export interface DraftRule {
  readonly environment: string;
  readonly market: string;
  readonly trade: string;
  readonly cohort: string;
  readonly enabled: boolean;
  /** Blank: every subject the target matches. */
  readonly percentage: string;
}

export const EMPTY_RULE: DraftRule = Object.freeze({
  environment: '',
  market: '',
  trade: '',
  cohort: '',
  enabled: true,
  percentage: '',
});

/** A target value: blank means "any"; otherwise one line of at most 64 characters. */
export function targetProblem(value: string): string | undefined {
  if (value === '') return undefined;
  if (value.trim() === '') return 'Leave it empty for any, or type a value.';
  if (value.length > MAX_TARGET_LENGTH) return `At most ${String(MAX_TARGET_LENGTH)} characters.`;
  if (CONTROL.test(value)) return 'One line, with no control characters.';
  return undefined;
}

/** A percentage: blank (all), or a whole number from 0 to 100, only on a rule that turns it on. */
export function percentageProblem(
  rule: Pick<DraftRule, 'enabled' | 'percentage'>,
): string | undefined {
  if (rule.percentage === '') return undefined;
  if (!rule.enabled) return 'A rule that turns the flag off takes no percentage.';
  if (!/^(0|[1-9][0-9]?|100)$/.test(rule.percentage)) return 'A whole number from 0 to 100.';
  return undefined;
}

export function ruleProblem(rule: DraftRule): string | undefined {
  for (const name of TARGET_ATTRIBUTES) {
    const problem = targetProblem(rule[name]);
    if (problem !== undefined) return `${TARGET_LABEL[name]}: ${problem}`;
  }
  const percentage = percentageProblem(rule);
  return percentage === undefined ? undefined : `Percentage: ${percentage}`;
}

export function rulesProblem(rules: readonly DraftRule[]): string | undefined {
  if (rules.length > MAX_RULES) return `At most ${String(MAX_RULES)} rules.`;
  for (const [index, rule] of rules.entries()) {
    const problem = ruleProblem(rule);
    if (problem !== undefined) return `Rule ${String(index + 1)}: ${problem}`;
  }
  return undefined;
}

/** The server's own reason rule (`readReason`): not blank, at most 1000, one line. */
export function reasonProblem(reason: string): string | undefined {
  if (reason.trim() === '') return 'Give a reason.';
  if (reason.length > MAX_REASON_LENGTH) return `At most ${String(MAX_REASON_LENGTH)} characters.`;
  if (CONTROL.test(reason)) return 'One line, with no control characters.';
  return undefined;
}

/** The contract rule of a typed rule; only valid rules are converted (`rulesProblem` first). */
export function toRule(rule: DraftRule): FeatureFlagRule {
  const target: Partial<Record<TargetAttribute, string>> = {};
  for (const name of TARGET_ATTRIBUTES) if (rule[name] !== '') target[name] = rule[name];
  return rule.enabled
    ? {
        target,
        enabled: true,
        ...(rule.percentage === '' ? {} : { percentage: Number(rule.percentage) }),
      }
    : { target, enabled: false };
}

/** A served rule as a draft, so a change starts from what is in force. */
export function toDraft(rule: FeatureFlagRule): DraftRule {
  return {
    environment: rule.target.environment ?? '',
    market: rule.target.market ?? '',
    trade: rule.target.trade ?? '',
    cohort: rule.target.cohort ?? '',
    enabled: rule.enabled,
    percentage: rule.enabled && rule.percentage !== undefined ? String(rule.percentage) : '',
  };
}

/** Who a rule's target matches, in plain words. */
export function targetText(rule: FeatureFlagRule): string {
  const parts = TARGET_ATTRIBUTES.filter((name) => rule.target[name] !== undefined).map(
    (name) => `${name} ${String(rule.target[name])}`,
  );
  return parts.length === 0 ? 'every request' : parts.join(', ');
}

/** What a rule does, in plain words. */
export function ruleText(rule: FeatureFlagRule): string {
  if (!rule.enabled) return `Off for ${targetText(rule)}`;
  if (rule.percentage === undefined) return `On for ${targetText(rule)}`;
  return `On for ${String(rule.percentage)}% of ${targetText(rule)}`;
}

/** The key of a rule's target, to compare two lists (order of attributes fixed). */
const targetKey = (rule: FeatureFlagRule): string =>
  TARGET_ATTRIBUTES.map((name) => rule.target[name] ?? '\u0000').join('\u0001');

/** What a rule turns on: 0 (off) to 100 (on for all). */
const share = (rule: FeatureFlagRule): number => (rule.enabled ? (rule.percentage ?? 100) : 0);

export interface Effect {
  readonly kind: 'on' | 'off' | 'more' | 'less' | 'moved';
  readonly text: string;
}

/**
 * What a new rule list changes against the one in force (D-5): for each target the first rule for
 * it decides, so the first rule of each target in each list is compared. A target that gains a
 * share is turned on (or on for more), one that loses it is turned off (or on for fewer); a target
 * no rule names stays off (no default exists). A rule whose target is unchanged but whose position
 * changed is reported as moved, because the first matching rule wins.
 */
export function effectsOf(
  before: readonly FeatureFlagRule[],
  after: readonly FeatureFlagRule[],
): readonly Effect[] {
  const first = (rules: readonly FeatureFlagRule[]) => {
    const found = new Map<string, { rule: FeatureFlagRule; at: number }>();
    rules.forEach((rule, at) => {
      const key = targetKey(rule);
      if (!found.has(key)) found.set(key, { rule, at });
    });
    return found;
  };
  const was = first(before);
  const will = first(after);
  const effects: Effect[] = [];
  const keys = [...new Set([...was.keys(), ...will.keys()])];
  for (const key of keys) {
    const a = was.get(key);
    const b = will.get(key);
    const target = targetText((b ?? a)?.rule ?? { target: {}, enabled: false });
    const from = a === undefined ? 0 : share(a.rule);
    const to = b === undefined ? 0 : share(b.rule);
    if (from === to) {
      if (a !== undefined && b !== undefined && a.at !== b.at) {
        effects.push({
          kind: 'moved',
          text: `The rule for ${target} moves from position ${String(a.at + 1)} to ${String(b.at + 1)}; an earlier rule that also matches would now decide first.`,
        });
      }
      continue;
    }
    if (from === 0) {
      effects.push({
        kind: 'on',
        text: to === 100 ? `Turns on for ${target}.` : `Turns on for ${String(to)}% of ${target}.`,
      });
    } else if (to === 0) {
      effects.push({ kind: 'off', text: `Turns off for ${target}.` });
    } else if (to > from) {
      effects.push({
        kind: 'more',
        text: `On for more of ${target}: from ${String(from)}% to ${String(to)}%.`,
      });
    } else {
      effects.push({
        kind: 'less',
        text: `On for fewer of ${target}: from ${String(from)}% to ${String(to)}%.`,
      });
    }
  }
  return effects;
}

export type RolloutView = Pick<FeatureFlagRolloutResponse, 'proposed_by' | 'status'>;

/**
 * Who may decide an open rollout (founder round 27): the proposer may not approve, and may withdraw
 * (decline) their own; another holder of the decide key may approve or decline. Presentation only;
 * the server enforces it (`FEATURE_FLAG_SECOND_PERSON_REQUIRED`).
 */
export function decisionsFor(
  rollout: RolloutView,
  me: string | undefined,
): { readonly approve: boolean; readonly decline: boolean } {
  if (me === undefined || rollout.status !== 'PROPOSED') return { approve: false, decline: false };
  return { approve: rollout.proposed_by !== me, decline: true };
}

/**
 * A rollback restores the rules of the version before the current one (FIX-PLAT-010 D-8), so it is
 * offered only from version 2: version 1 has no earlier rules (the server answers 409).
 */
export const canRollBack = (version: number): boolean => version >= 2;

/** A short form of an identifier for display; the full one stays in its title. */
export const shortId = (id: string): string => id.slice(0, 8);
