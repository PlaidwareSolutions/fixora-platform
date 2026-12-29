'use client';

import type { ScreenReads } from '@fixora/staff-shell';
import type {
  FeatureFlagResponse,
  FeatureFlagRolloutResponse,
  FeatureFlagRule,
} from '@fixora/api-client';
import type { ReactNode } from 'react';

import { plainName } from '../../lib/plain';
import type { ActionReportNames } from '../../lib/commands/use-action';
import type { ManagementOperation } from '../../lib/commands/power-actions';
import { useDraft } from '../../lib/commands/use-draft';
import {
  FLAGS_SCOPE,
  type FlagProposal,
  type FlagsResult,
  decideRollout,
  proposeRollout,
} from '../../lib/flags/flags-api';
import { type FlagRefusal, flagRefusalCopy } from '../../lib/flags/refusals';
import {
  type DraftRule,
  EMPTY_RULE,
  MAX_REASON_LENGTH,
  MAX_RULES,
  MAX_TARGET_LENGTH,
  TARGET_ATTRIBUTES,
  TARGET_LABEL,
  effectsOf,
  percentageProblem,
  reasonProblem,
  ruleText,
  rulesProblem,
  targetProblem,
  toDraft,
  toRule,
} from '../../lib/flags/rules';
import {
  Command,
  type FormContext as CommonFormContext,
  type Outcome,
  applied,
} from '../common/command';
import { OutcomeNotice } from '../common/outcome';

/**
 * The confirmed commands of the feature flag screen (FIX-MGMT-006 D-4 to D-7): propose a change of
 * the rules, propose a rollback, approve or decline the waiting proposal. Each states what it will
 * change before "Confirm" (the FIX-MGMT-014 pattern: the shared confirmation adds the reason recorded
 * and, for propose and approve, the sign-in rule of a power action) and takes a reason, kept in the
 * audit row. Nothing changes until a second administrator approves (founder round 27). Every
 * proposal is sent with the version the screen read, so a flag that moved since is refused and read
 * again (`VERSION_CONFLICT`).
 */

/** The report names (OD-W9-25 A): section 15's `flag_changed`, closed action names only. */
export const FLAG_REPORTS: ActionReportNames = Object.freeze({
  ok: 'flag_changed',
  failed: 'flag_action',
  route: '/manage/flags',
});

export type FlagFormContext = CommonFormContext<FlagRefusal>;

export const SECOND_PERSON_TEXT =
  'Nothing changes when this is confirmed: it records a proposal, and the flag changes only when another administrator, not the proposer, approves it.';

export function FlagOutcomeView({
  outcome,
  reads,
}: {
  readonly outcome: Outcome<FlagRefusal>;
  readonly reads: ScreenReads;
}) {
  return <OutcomeNotice outcome={outcome} reads={reads} copyOf={flagRefusalCopy} />;
}

/** A rule list in plain words, in the order the server applies it (the first match wins). */
export function RuleList({
  rules,
  testId,
  label,
  empty = 'No rule: the flag is off everywhere.',
}: {
  readonly rules: readonly FeatureFlagRule[];
  readonly testId: string;
  /** The id of the text that names the list (review nit: lists tied to their caption). */
  readonly label?: string | undefined;
  readonly empty?: string;
}) {
  if (rules.length === 0)
    return (
      <p className="help" data-testid={testId}>
        {empty}
      </p>
    );
  return (
    <ol className="rules" data-testid={testId} aria-labelledby={label}>
      {rules.map((rule, index) => (
        // the position is the rule's identity: the server keeps the order
        <li key={index}>{ruleText(rule)}</li>
      ))}
    </ol>
  );
}

/** What a rule list changes against the one in force, as the confirmation states it (D-5). */
export function Effects({
  before,
  after,
  testId,
}: {
  readonly before: readonly FeatureFlagRule[];
  readonly after: readonly FeatureFlagRule[];
  readonly testId: string;
}) {
  const { effects, exact } = effectsOf(before, after);
  return (
    <>
      <p id={`${testId}-label`}>
        What it would change, for each kind of request (a line names the values a rule names; any
        other value of the request is one no rule names):
      </p>
      {effects.length === 0 ? (
        <p data-testid={testId}>Nothing turns on or off.</p>
      ) : (
        <ul data-testid={testId} aria-labelledby={`${testId}-label`}>
          {effects.map((effect) => (
            <li key={effect.text} data-effect={effect.kind}>
              {effect.text}
            </li>
          ))}
        </ul>
      )}
      {exact ? null : (
        <p className="notice" data-testid={`${testId}-partial`}>
          The rules name too many values to compare every kind of request: this compares one request
          per rule only, so a request matching several rules may change in a way not listed. Read
          both rule lists before you confirm.
        </p>
      )}
      <p>
        A request no rule matches stays off: a flag has no default. A change takes effect within
        about 30 seconds, as each service reads the flag again.
      </p>
    </>
  );
}

function ReasonField({
  id,
  label,
  value,
  onChange,
}: {
  readonly id: string;
  readonly label: string;
  readonly value: string;
  readonly onChange: (value: string) => void;
}) {
  const problem = value === '' ? undefined : reasonProblem(value);
  return (
    <>
      <label htmlFor={id}>{label}</label>
      <input
        id={id}
        value={value}
        maxLength={MAX_REASON_LENGTH}
        autoComplete="off"
        aria-invalid={problem === undefined ? undefined : true}
        aria-describedby={problem === undefined ? undefined : `${id}-problem`}
        onChange={(event) => {
          onChange(event.target.value);
        }}
      />
      {problem === undefined ? null : (
        <p className="field-error" id={`${id}-problem`}>
          {problem}
        </p>
      )}
    </>
  );
}

/** One flag command with a reason; the reason is kept in the draft store until it succeeds. */
function ReasonCommand({
  context,
  id,
  reportAs,
  title,
  operation,
  statement,
  ready = true,
  send,
  done,
  reasonLabel,
  level = 3,
  children,
}: {
  readonly context: FlagFormContext;
  readonly level?: 3 | 4;
  readonly id: string;
  readonly reportAs: string;
  readonly title: string;
  readonly operation: ManagementOperation;
  readonly statement: ReactNode;
  readonly ready?: boolean;
  readonly send: (reason: string) => Promise<FlagsResult<FeatureFlagRolloutResponse>>;
  readonly done: (data: FeatureFlagRolloutResponse) => {
    readonly title: string;
    readonly detail: string;
    readonly reset?: () => void;
  };
  readonly reasonLabel: string;
  readonly children?: ReactNode;
}) {
  const [reason, setReason, resetReason] = useDraft(`${FLAGS_SCOPE}:${id}:reason`);
  return (
    <Command<FeatureFlagRolloutResponse, FlagRefusal>
      context={context}
      reports={FLAG_REPORTS}
      id={id}
      reportAs={reportAs}
      operation={operation}
      reason={reason}
      title={title}
      level={level}
      statement={statement}
      valid={ready && reasonProblem(reason) === undefined}
      send={() => send(reason)}
      done={(data, replayed) => {
        resetReason();
        const shown = done(data);
        shown.reset?.();
        return { title: shown.title, detail: `${shown.detail}${applied(replayed)}` };
      }}
    >
      {children}
      <ReasonField id={`${id}-reason`} label={reasonLabel} value={reason} onChange={setReason} />
    </Command>
  );
}

/** The typed rules, kept as text in the draft store (so a step-up sign-in keeps them). */
function parseDraft(text: string): DraftRule[] | undefined {
  try {
    const value: unknown = JSON.parse(text);
    if (!Array.isArray(value)) return undefined;
    return value.map((raw: unknown) => {
      const r = (typeof raw === 'object' && raw !== null ? raw : {}) as Record<string, unknown>;
      const text = (name: string): string => (typeof r[name] === 'string' ? r[name] : '');
      return {
        environment: text('environment'),
        market: text('market'),
        trade: text('trade'),
        cohort: text('cohort'),
        enabled: r.enabled !== false,
        percentage: text('percentage'),
      };
    });
  } catch {
    return undefined;
  }
}

/**
 * Whether two rule lists are the same, independent of the order of a target's keys (review m-2:
 * the server keeps rules as `jsonb`, which does not keep key order).
 */
const canonical = (rules: readonly FeatureFlagRule[]): string =>
  JSON.stringify(rules.map((rule) => toRule(toDraft(rule))));
const sameRules = (a: readonly FeatureFlagRule[], b: readonly FeatureFlagRule[]): boolean =>
  canonical(a) === canonical(b);

function RuleEditor({
  id,
  rules,
  onChange,
}: {
  readonly id: string;
  readonly rules: readonly DraftRule[];
  readonly onChange: (rules: readonly DraftRule[]) => void;
}) {
  const set = (index: number, patch: Partial<DraftRule>): void => {
    onChange(rules.map((rule, at) => (at === index ? { ...rule, ...patch } : rule)));
  };
  /** Keyboard users keep their place (review m-5): focus follows the rule moved or removed. */
  const focusLater = (target: string): void => {
    requestAnimationFrame(() => {
      const element = document.getElementById(target);
      if (element instanceof HTMLButtonElement && !element.disabled) element.focus();
      else document.getElementById(`${id}-add`)?.focus();
    });
  };
  const move = (index: number, by: -1 | 1): void => {
    const next = [...rules];
    const [rule] = next.splice(index, 1);
    if (rule !== undefined) next.splice(index + by, 0, rule);
    onChange(next);
    focusLater(`${id}-rule-${String(index + by + 1)}-${by === -1 ? 'up' : 'down'}`);
  };
  const remove = (index: number): void => {
    onChange(rules.filter((_, at) => at !== index));
    // the rule that takes its place, or the one before it, or "Add a rule"
    const next = index < rules.length - 1 ? index + 1 : index;
    focusLater(next === 0 ? `${id}-add` : `${id}-rule-${String(next)}-remove`);
  };
  return (
    <div data-testid={`${id}-rules`}>
      <p className="help" id={`${id}-rules-hint`}>
        The server applies the rules in this order: the first rule whose every filled value equals
        the request decides. An empty value matches any. Only these four targets and a percentage
        exist: a flag never grants a permission, records consent or replaces a safety rule.
      </p>
      {rules.length === 0 ? (
        <p className="help" data-testid={`${id}-no-rules`}>
          No rule: the flag would be off everywhere.
        </p>
      ) : null}
      {rules.map((rule, index) => {
        const n = String(index + 1);
        const base = `${id}-rule-${n}`;
        const percentage = percentageProblem(rule);
        return (
          // the position is the rule's identity (rules have no id; the server keeps the order)
          <fieldset key={index} data-rule={n}>
            <legend>Rule {n}</legend>
            <div className="fields four">
              {TARGET_ATTRIBUTES.map((name) => {
                const problem = targetProblem(rule[name]);
                const field = `${base}-${name}`;
                return (
                  <div key={name}>
                    <label htmlFor={field}>{TARGET_LABEL[name]} (empty: any)</label>
                    <input
                      id={field}
                      value={rule[name]}
                      maxLength={MAX_TARGET_LENGTH}
                      autoComplete="off"
                      spellCheck={false}
                      aria-invalid={problem === undefined ? undefined : true}
                      aria-describedby={problem === undefined ? undefined : `${field}-problem`}
                      onChange={(event) => {
                        set(index, { [name]: event.target.value });
                      }}
                    />
                    {problem === undefined ? null : (
                      <p className="field-error" id={`${field}-problem`}>
                        {problem}
                      </p>
                    )}
                  </div>
                );
              })}
            </div>
            <label htmlFor={`${base}-enabled`}>For requests this rule matches</label>
            <select
              id={`${base}-enabled`}
              value={rule.enabled ? 'on' : 'off'}
              onChange={(event) => {
                const enabled = event.target.value === 'on';
                set(index, enabled ? { enabled } : { enabled, percentage: '' });
              }}
            >
              <option value="on">Turn the flag on</option>
              <option value="off">Turn the flag off</option>
            </select>
            {rule.enabled ? (
              <>
                <label htmlFor={`${base}-percentage`}>Percentage (empty: all of them)</label>
                <input
                  id={`${base}-percentage`}
                  value={rule.percentage}
                  inputMode="numeric"
                  maxLength={3}
                  autoComplete="off"
                  aria-invalid={percentage === undefined ? undefined : true}
                  aria-describedby={
                    percentage === undefined ? undefined : `${base}-percentage-problem`
                  }
                  onChange={(event) => {
                    set(index, { percentage: event.target.value });
                  }}
                />
                {percentage === undefined ? null : (
                  <p className="field-error" id={`${base}-percentage-problem`}>
                    {percentage}
                  </p>
                )}
              </>
            ) : null}
            <p className="actions">
              <button
                id={`${base}-up`}
                type="button"
                className="secondary"
                disabled={index === 0}
                onClick={() => {
                  move(index, -1);
                }}
              >
                Move rule {n} up
              </button>
              <button
                id={`${base}-down`}
                type="button"
                className="secondary"
                disabled={index === rules.length - 1}
                onClick={() => {
                  move(index, 1);
                }}
              >
                Move rule {n} down
              </button>
              <button
                id={`${base}-remove`}
                type="button"
                className="secondary"
                onClick={() => {
                  remove(index);
                }}
              >
                Remove rule {n}
              </button>
            </p>
          </fieldset>
        );
      })}
      <p>
        <button
          id={`${id}-add`}
          type="button"
          className="secondary"
          disabled={rules.length >= MAX_RULES}
          onClick={() => {
            onChange([...rules, EMPTY_RULE]);
          }}
        >
          Add a rule
        </button>
      </p>
    </div>
  );
}

/** Propose a change: the full ordered rule list, against the version read (D-4, D-5). */
export function ChangeForm({
  context,
  flag,
}: {
  readonly context: FlagFormContext;
  readonly flag: FeatureFlagResponse;
}) {
  const id = `change-${flag.flag_key}`;
  const initial = JSON.stringify(flag.rules.map(toDraft));
  const [text, setText, resetText] = useDraft(`${FLAGS_SCOPE}:${id}:rules`, initial);
  const drafts = parseDraft(text) ?? flag.rules.map(toDraft);
  const problem = rulesProblem(drafts);
  const proposed = problem === undefined ? drafts.map(toRule) : [];
  const unchanged = problem === undefined && sameRules(proposed, flag.rules);
  const next = flag.version + 1;
  return (
    <ReasonCommand
      context={context}
      id={id}
      reportAs="propose_flag_change"
      operation="proposeFeatureFlagRollout"
      title={`Propose a change of ${plainName(flag.flag_key)}`}
      reasonLabel={`Reason to change ${flag.flag_key}`}
      ready={problem === undefined && !unchanged}
      statement={
        <>
          <p>
            This proposes version {String(next)} of {flag.flag_key}, against version{' '}
            {String(flag.version)} as you read it. {SECOND_PERSON_TEXT}
          </p>
          <p id={`${id}-now-label`}>Rules now:</p>
          <RuleList rules={flag.rules} testId={`${id}-now`} label={`${id}-now-label`} />
          <p id={`${id}-after-label`}>Rules after approval:</p>
          <RuleList rules={proposed} testId={`${id}-after`} label={`${id}-after-label`} />
          <Effects before={flag.rules} after={proposed} testId={`${id}-effects`} />
        </>
      }
      send={(reason) => {
        const proposal: FlagProposal = { kind: 'change', rules: proposed };
        return proposeRollout(context.deps, flag.flag_key, flag.version, proposal, reason);
      }}
      done={() => ({
        title: 'The change was proposed',
        detail: `${flag.flag_key}: waiting for another administrator to approve it. Nothing has changed yet.`,
        reset: resetText,
      })}
    >
      <RuleEditor
        id={id}
        rules={drafts}
        onChange={(rules) => {
          setText(JSON.stringify(rules));
        }}
      />
      {problem === undefined ? null : (
        <p className="field-error" data-testid={`${id}-problem`}>
          {problem}
        </p>
      )}
      {unchanged ? (
        <p className="help" data-testid={`${id}-unchanged`}>
          These are the rules in force: change a rule to propose a new version.
        </p>
      ) : null}
    </ReasonCommand>
  );
}

/**
 * Propose a rollback (D-6): the server restores the rules of the version before the current one as
 * a new version (FIX-PLAT-010 D-8). The screen does not hold earlier versions, so it names the
 * version restored; the restored rules are shown with the proposal, before anyone approves it.
 */
export function RollbackForm({
  context,
  flag,
}: {
  readonly context: FlagFormContext;
  readonly flag: FeatureFlagResponse;
}) {
  const id = `rollback-${flag.flag_key}`;
  const restores = flag.version - 1;
  return (
    <ReasonCommand
      context={context}
      id={id}
      reportAs="propose_flag_rollback"
      operation="proposeFeatureFlagRollout"
      title={`Propose a rollback of ${plainName(flag.flag_key)}`}
      reasonLabel={`Reason to roll back ${flag.flag_key}`}
      statement={
        <p>
          This proposes version {String(flag.version + 1)} of {flag.flag_key} with the rules of
          version {String(restores)}, replacing the rules of version {String(flag.version)}. The
          earlier version is not edited: the rollback is a new version. If version{' '}
          {String(flag.version)} was itself a rollback, this puts back the rules it replaced. The
          rules restored are shown with the proposal before anyone approves it. {SECOND_PERSON_TEXT}
        </p>
      }
      send={(reason) =>
        proposeRollout(context.deps, flag.flag_key, flag.version, { kind: 'rollback' }, reason)
      }
      done={(data) => ({
        title: 'The rollback was proposed',
        detail: `${flag.flag_key}: it restores the rules of version ${String(data.restores_version ?? restores)}, waiting for another administrator to approve it. Nothing has changed yet.`,
      })}
    />
  );
}

/** Approve or decline the waiting proposal (D-7). A decline by the proposer is a withdrawal. */
export function DecisionForm({
  context,
  flag,
  rollout,
  decision,
  mine,
}: {
  readonly context: FlagFormContext;
  readonly flag: FeatureFlagResponse;
  readonly rollout: FeatureFlagRolloutResponse;
  readonly decision: 'approve' | 'decline';
  readonly mine: boolean;
}) {
  const id = `${decision}-${rollout.feature_flag_rollout_id}`;
  const approve = decision === 'approve';
  const next = rollout.expected_version + 1;
  const what =
    rollout.kind === 'rollback'
      ? `the rollback of ${flag.flag_key} to the rules of version ${String(rollout.restores_version ?? rollout.expected_version - 1)}`
      : `the change of ${flag.flag_key}`;
  return (
    <ReasonCommand
      context={context}
      id={id}
      reportAs={approve ? 'approve_flag_rollout' : 'decline_flag_rollout'}
      level={4}
      operation={approve ? 'approveFeatureFlagRollout' : 'declineFeatureFlagRollout'}
      title={
        decision === 'approve'
          ? 'Approve and apply this proposal'
          : mine
            ? 'Withdraw this proposal'
            : 'Decline this proposal'
      }
      reasonLabel={`Reason to ${decision === 'approve' ? 'approve' : mine ? 'withdraw' : 'decline'} this proposal`}
      statement={
        decision === 'approve' ? (
          <>
            <p>
              This applies {what} now, as version {String(next)}, with you as the second person.
            </p>
            <p id={`${id}-after-label`}>Rules after approval:</p>
            <RuleList rules={rollout.rules} testId={`${id}-after`} label={`${id}-after-label`} />
            <Effects before={flag.rules} after={rollout.rules} testId={`${id}-effects`} />
          </>
        ) : (
          <p>
            This {mine ? 'withdraws' : 'declines'} {what}. Nothing changes; the proposal is kept as
            history.
          </p>
        )
      }
      send={(reason) => decideRollout(context.deps, decision, rollout, reason)}
      done={(data) =>
        decision === 'approve'
          ? {
              title: 'The proposal was approved and applied',
              detail: `${flag.flag_key} is at version ${String(data.applied_version ?? next)}.`,
            }
          : {
              title: mine ? 'The proposal was withdrawn' : 'The proposal was declined',
              detail: `${flag.flag_key} did not change.`,
            }
      }
    />
  );
}
