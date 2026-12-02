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
  if (rule.percentage === 0) return `On for 0% (so off) of ${targetText(rule)}`;
  return `On for ${String(rule.percentage)}% of ${targetText(rule)}`;
}

/** What a rule turns on: 0 (off) to 100 (on for all). */
const share = (rule: FeatureFlagRule): number => (rule.enabled ? (rule.percentage ?? 100) : 0);

/** A request's targeting values; `undefined` stands for a value no rule names. */
type Probe = Readonly<Partial<Record<TargetAttribute, string>>>;

/** The resolver's match (FIX-PLAT-007): every attribute the rule names equals the request's. */
const matches = (rule: FeatureFlagRule, probe: Probe): boolean =>
  TARGET_ATTRIBUTES.every(
    (name) => rule.target[name] === undefined || rule.target[name] === probe[name],
  );

/** The share the first matching rule gives a request; no match is off (no default). */
const resolve = (rules: readonly FeatureFlagRule[], probe: Probe): number => {
  const rule = rules.find((candidate) => matches(candidate, probe));
  return rule === undefined ? 0 : share(rule);
};

const probeText = (probe: Probe): string => {
  const named = TARGET_ATTRIBUTES.filter((name) => probe[name] !== undefined);
  return named.length === 0
    ? 'requests no rule names a value of'
    : named.map((name) => `${name} ${String(probe[name])}`).join(', ');
};

/** The most kinds of request compared one by one; above it, one per target (and it says so). */
export const MAX_PROBES = 4096;

export interface Effect {
  readonly kind: 'on' | 'off' | 'more' | 'less';
  readonly text: string;
}

export interface Effects {
  readonly effects: readonly Effect[];
  /** Every kind of request was compared; false when the lists name too many values. */
  readonly exact: boolean;
}

/**
 * What a new rule list changes against the one in force (D-5; review M-1): the resolver is run on
 * both lists for each kind of request, so overlapping rules are judged as the server applies them
 * (the first rule whose every named value matches decides; nothing matching is off). A kind of
 * request is one value per attribute, from the values the rules name or "a value no rule names".
 * When there are more kinds than `MAX_PROBES`, one request per target (and the no-value request)
 * is compared instead, and `exact` is false so the statement says so.
 */
export function effectsOf(
  before: readonly FeatureFlagRule[],
  after: readonly FeatureFlagRule[],
): Effects {
  const rules = [...before, ...after];
  const values = TARGET_ATTRIBUTES.map((name) => [
    undefined,
    ...new Set(
      rules.flatMap((rule) => (rule.target[name] === undefined ? [] : [rule.target[name]])),
    ),
  ]);
  const count = values.reduce((product, list) => product * list.length, 1);
  const exact = count <= MAX_PROBES;
  let probes: Probe[];
  if (exact) {
    probes = [{}];
    TARGET_ATTRIBUTES.forEach((name, index) => {
      probes = probes.flatMap((probe) =>
        (values[index] ?? [undefined]).map((value) =>
          value === undefined ? probe : { ...probe, [name]: value },
        ),
      );
    });
  } else {
    const seen = new Map<string, Probe>([['', {}]]);
    for (const rule of rules) seen.set(JSON.stringify(probeText(rule.target)), rule.target);
    probes = [...seen.values()];
  }
  const effects: Effect[] = [];
  for (const probe of probes) {
    const from = resolve(before, probe);
    const to = resolve(after, probe);
    if (from === to) continue;
    const who = probeText(probe);
    if (from === 0) {
      effects.push({
        kind: 'on',
        text: to === 100 ? `Turns on for ${who}.` : `Turns on for ${String(to)}% of ${who}.`,
      });
    } else if (to === 0) {
      effects.push({ kind: 'off', text: `Turns off for ${who}.` });
    } else {
      effects.push({
        kind: to > from ? 'more' : 'less',
        text: `On for ${to > from ? 'more' : 'fewer'} of ${who}: from ${String(from)}% to ${String(to)}%.`,
      });
    }
  }
  return { effects, exact };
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
