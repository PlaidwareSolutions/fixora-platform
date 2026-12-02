'use client';

import type { AiRolloutResponse } from '@fixora/api-client';
import type { ReactNode } from 'react';

import {
  AI_SCOPE,
  type AiResult,
  type AiView,
  decideAiRollout,
  proposeAiRollout,
  registerModel,
  registerPrompt,
  registerRule,
} from '../../lib/ai/ai-api';
import { type AiRefusal, aiCopy } from '../../lib/ai/refusals';
import {
  type ContentDraft,
  KIND_LABEL,
  MAX_REASON_LENGTH,
  type VersionSet,
  changeLines,
  contentProblem,
  contentProblems,
  evidenceProblem,
  modelProblem,
  modelProblems,
  nameSet,
  promptLabel,
  proposedSet,
  reasonProblem,
  rolloutProblem,
  ruleLabel,
  shortId,
} from '../../lib/ai/versions';
import type { ManagementOperation } from '../../lib/commands/power-actions';
import type { ActionReportNames } from '../../lib/commands/use-action';
import { useDraft } from '../../lib/commands/use-draft';
import {
  Command,
  type FormContext as CommonFormContext,
  type Outcome,
  applied,
} from '../common/command';
import { RefusalNotice } from '../common/refusal-notice';

/**
 * The confirmed commands of the AI versions screen (FIX-MGMT-007 D-5 to D-10): propose a prompt or
 * rule change, propose a rollback, approve or decline the waiting proposal, and register a version.
 * Each states what it will change before "Confirm" (the FIX-MGMT-014 pattern) and takes a reason,
 * kept in the audit row. Nothing that runs changes until a second administrator approves (founder
 * round 27). No form holds a control for the model that runs, the provider or the switch-off
 * (AC-3): the model is the active one, and the provider of a model registration is the active
 * model's, shown and never typed.
 */

/** The report names (OD-W9-25 A): closed action names only. */
export const AI_REPORTS: ActionReportNames = Object.freeze({
  ok: 'ai_rollout_changed',
  failed: 'ai_rollout_action',
  route: '/manage/ai',
});

export type AiFormContext = CommonFormContext<AiRefusal>;

export const SECOND_PERSON_TEXT =
  'Nothing changes when this is confirmed: it records a proposal, and the versions that run change only when another administrator, not the proposer, approves it.';
export const SAFETY_TEXT =
  'Whatever versions run, a person still reviews the result where review is required and the deterministic safety rules still apply: a rollout removes neither.';

export function AiOutcomeView({ outcome }: { readonly outcome: Outcome<AiRefusal> }) {
  if (outcome.kind === 'refused') {
    return (
      <RefusalNotice
        id={outcome.refusal.id}
        copy={aiCopy(outcome.refusal.id)}
        reference={outcome.refusal.reference}
      />
    );
  }
  return (
    <section className="notice-box" role="status" data-testid="outcome">
      <h2>{outcome.title}</h2>
      {typeof outcome.detail === 'string' ? <p>{outcome.detail}</p> : outcome.detail}
    </section>
  );
}

/** A version set in words: one line per kind. */
export function SetView({
  set,
  view,
  testId,
}: {
  readonly set: VersionSet;
  readonly view: AiView;
  readonly testId: string;
}) {
  const named = nameSet(set, view.versions);
  return (
    <dl data-testid={testId}>
      <dt>{KIND_LABEL.model}</dt>
      <dd title={set.model_version_id}>{named.model}</dd>
      <dt>{KIND_LABEL.prompt}</dt>
      <dd title={set.prompt_version_id}>{named.prompt}</dd>
      <dt>{KIND_LABEL.rule}</dt>
      <dd title={set.rule_version_id}>{named.rule}</dd>
    </dl>
  );
}

/** What a set changes and keeps against the one that runs, as a confirmation states it. */
function Changes({
  active,
  next,
  view,
  testId,
}: {
  readonly active: VersionSet;
  readonly next: VersionSet;
  readonly view: AiView;
  readonly testId: string;
}) {
  return (
    <ul data-testid={testId}>
      {changeLines(active, next, view.versions).map((line) => (
        <li key={line.kind} data-change={line.changes ? 'changes' : 'stays'}>
          {line.text}
        </li>
      ))}
    </ul>
  );
}

function TextField({
  id,
  label,
  value,
  onChange,
  problem,
  maxLength,
  hint,
}: {
  readonly id: string;
  readonly label: string;
  readonly value: string;
  readonly onChange: (value: string) => void;
  readonly problem: string | undefined;
  readonly maxLength: number;
  readonly hint?: string;
}) {
  // a field nobody typed in yet shows its rule as a hint, not as an error
  const shown = value === '' ? undefined : problem;
  const described = [
    hint === undefined ? undefined : `${id}-hint`,
    shown === undefined ? undefined : `${id}-problem`,
  ].filter((part) => part !== undefined);
  return (
    <>
      <label htmlFor={id}>{label}</label>
      <input
        id={id}
        value={value}
        maxLength={maxLength}
        autoComplete="off"
        spellCheck={false}
        aria-invalid={shown === undefined ? undefined : true}
        aria-describedby={described.length === 0 ? undefined : described.join(' ')}
        onChange={(event) => {
          onChange(event.target.value);
        }}
      />
      {hint === undefined ? null : (
        <p className="hint" id={`${id}-hint`}>
          {hint}
        </p>
      )}
      {shown === undefined ? null : (
        <p className="field-error" id={`${id}-problem`}>
          {shown}
        </p>
      )}
    </>
  );
}

/** One command with a reason; the reason is kept in the draft store until it succeeds. */
function ReasonCommand<T>({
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
  readonly context: AiFormContext;
  readonly level?: 3 | 4;
  readonly id: string;
  readonly reportAs: string;
  readonly title: string;
  readonly operation: ManagementOperation;
  readonly statement: ReactNode;
  readonly ready?: boolean;
  readonly send: (reason: string) => Promise<AiResult<T>>;
  readonly done: (data: T) => {
    readonly title: string;
    readonly detail: string;
    readonly reset?: () => void;
  };
  readonly reasonLabel: string;
  readonly children?: ReactNode;
}) {
  const [reason, setReason, resetReason] = useDraft(`${AI_SCOPE}:${id}:reason`);
  return (
    <Command<T, AiRefusal>
      context={context}
      reports={AI_REPORTS}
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
      <TextField
        id={`${id}-reason`}
        label={reasonLabel}
        value={reason}
        onChange={setReason}
        problem={reasonProblem(reason)}
        maxLength={MAX_REASON_LENGTH}
      />
    </Command>
  );
}

/**
 * Propose a prompt or rule change (D-5). The model is the one that runs: it is shown, not chosen,
 * because the server refuses every model switch until the owner's approval can be recorded (D-6).
 */
export function RolloutForm({
  context,
  view,
  active,
}: {
  readonly context: AiFormContext;
  readonly view: AiView;
  readonly active: AiRolloutResponse;
}) {
  const id = 'propose-rollout';
  // the choices are kept per active set (review m-1): a choice made against one set is never
  // carried to the next; the evidence reference and the reason are
  const [draftPrompt, setPrompt, resetPrompt] = useDraft(
    `${AI_SCOPE}:${id}:prompt:${active.ai_rollout_id}`,
    active.prompt_version_id,
  );
  const [draftRule, setRule, resetRule] = useDraft(
    `${AI_SCOPE}:${id}:rule:${active.ai_rollout_id}`,
    active.rule_version_id,
  );
  // a drafted version that is no longer among those read falls back to what runs (review m-2)
  const promptVersionId = view.versions.prompts.some((v) => v.prompt_version_id === draftPrompt)
    ? draftPrompt
    : active.prompt_version_id;
  const ruleVersionId = view.versions.rules.some((v) => v.rule_version_id === draftRule)
    ? draftRule
    : active.rule_version_id;
  const [evidence, setEvidence, resetEvidence] = useDraft(`${AI_SCOPE}:${id}:evidence`);
  const chosen = { promptVersionId, ruleVersionId };
  const problem = rolloutProblem(active, chosen, view.versions);
  const next = proposedSet(active, chosen);
  // the active versions stay choosable even when they are not among the 100 newest read
  const prompts = view.versions.prompts.some(
    (v) => v.prompt_version_id === active.prompt_version_id,
  )
    ? []
    : [active.prompt_version_id];
  const rules = view.versions.rules.some((v) => v.rule_version_id === active.rule_version_id)
    ? []
    : [active.rule_version_id];
  return (
    <ReasonCommand<AiRolloutResponse>
      context={context}
      id={id}
      reportAs="propose_ai_rollout"
      operation="proposeAiRollout"
      title="Propose a prompt or rule change"
      reasonLabel="Reason for this change"
      ready={problem === undefined && evidenceProblem(evidence) === undefined}
      statement={
        <>
          <p>
            This proposes the versions {view.rollouts.environment} runs, against the set you read.{' '}
            {SECOND_PERSON_TEXT}
          </p>
          <Changes active={active} next={next} view={view} testId={`${id}-changes`} />
          <p data-testid={`${id}-evidence-stated`}>
            Evidence reference recorded with it: {evidence}. It is recorded as typed; nothing checks
            that it exists or what it says.
          </p>
          <p>{SAFETY_TEXT}</p>
        </>
      }
      send={(reason) =>
        proposeAiRollout(
          context.deps,
          active.ai_rollout_id,
          { kind: 'rollout', set: next, evidenceReference: evidence },
          reason,
        )
      }
      done={() => ({
        title: 'The change was proposed',
        detail: 'It is waiting for another administrator to approve it. Nothing has changed yet.',
        reset: () => {
          resetPrompt();
          resetRule();
          resetEvidence();
        },
      })}
    >
      <p data-testid={`${id}-model`}>
        Model: {nameSet(active, view.versions).model}. It stays as it is: a model change is not
        proposed here.
      </p>
      <label htmlFor={`${id}-prompt`}>Prompt version</label>
      <select
        id={`${id}-prompt`}
        value={promptVersionId}
        aria-describedby={problem === undefined ? undefined : `${id}-problem`}
        onChange={(event) => {
          setPrompt(event.target.value);
        }}
      >
        {prompts.map((unlisted) => (
          <option key={unlisted} value={unlisted}>
            {shortId(unlisted)}… (running now)
          </option>
        ))}
        {view.versions.prompts.map((v) => (
          <option key={v.prompt_version_id} value={v.prompt_version_id}>
            {promptLabel(v)}
            {v.prompt_version_id === active.prompt_version_id ? ' (running now)' : ''}
          </option>
        ))}
      </select>
      <label htmlFor={`${id}-rule`}>Rule version</label>
      <select
        id={`${id}-rule`}
        value={ruleVersionId}
        aria-describedby={problem === undefined ? undefined : `${id}-problem`}
        onChange={(event) => {
          setRule(event.target.value);
        }}
      >
        {rules.map((unlisted) => (
          <option key={unlisted} value={unlisted}>
            {shortId(unlisted)}… (running now)
          </option>
        ))}
        {view.versions.rules.map((v) => (
          <option key={v.rule_version_id} value={v.rule_version_id}>
            {ruleLabel(v)}
            {v.rule_version_id === active.rule_version_id ? ' (running now)' : ''}
          </option>
        ))}
      </select>
      {problem === undefined ? null : (
        <p className="notice" id={`${id}-problem`} data-testid={`${id}-problem`}>
          {problem}
        </p>
      )}
      <TextField
        id={`${id}-evidence`}
        label="Evidence reference"
        value={evidence}
        onChange={setEvidence}
        problem={evidenceProblem(evidence)}
        maxLength={200}
        hint="The document or ticket that holds the evaluation the approver should read, for example EVAL-123 or docs/evals/2026-12.md. A reference only: no free text and no personal data."
      />
    </ReasonCommand>
  );
}

/** Propose a return to an earlier rollout (D-8): a new record, never an edit of history. */
export function RollbackForm({
  context,
  view,
  active,
  targets,
}: {
  readonly context: AiFormContext;
  readonly view: AiView;
  readonly active: AiRolloutResponse;
  readonly targets: readonly AiRolloutResponse[];
}) {
  const id = 'propose-rollback';
  const [first] = targets;
  const [targetId, setTarget, resetTarget] = useDraft(
    `${AI_SCOPE}:${id}:target:${active.ai_rollout_id}`,
    first?.ai_rollout_id ?? '',
  );
  const target = targets.find((rollout) => rollout.ai_rollout_id === targetId) ?? first;
  if (target === undefined) return null;
  const when = (rollout: AiRolloutResponse): string =>
    `${rollout.decided_at?.slice(0, 10) ?? rollout.proposed_at.slice(0, 10)}, rollout ${shortId(rollout.ai_rollout_id)}`;
  return (
    <ReasonCommand<AiRolloutResponse>
      context={context}
      id={id}
      reportAs="propose_ai_rollback"
      operation="proposeAiRollout"
      title="Propose a rollback"
      reasonLabel="Reason for this rollback"
      statement={
        <>
          <p>
            This proposes that {view.rollouts.environment} returns to the versions of the rollout
            approved on {when(target)}. The earlier rollout is not edited: the rollback is a new
            record. {SECOND_PERSON_TEXT}
          </p>
          <Changes active={active} next={target} view={view} testId={`${id}-changes`} />
          <p>{SAFETY_TEXT}</p>
        </>
      }
      send={(reason) =>
        proposeAiRollout(
          context.deps,
          active.ai_rollout_id,
          { kind: 'rollback', toRolloutId: target.ai_rollout_id },
          reason,
        )
      }
      done={() => ({
        title: 'The rollback was proposed',
        detail: 'It is waiting for another administrator to approve it. Nothing has changed yet.',
        reset: resetTarget,
      })}
    >
      <label htmlFor={`${id}-target`}>Return to the versions of</label>
      <select
        id={`${id}-target`}
        value={target.ai_rollout_id}
        onChange={(event) => {
          setTarget(event.target.value);
        }}
      >
        {targets.map((rollout) => {
          const named = nameSet(rollout, view.versions);
          return (
            <option key={rollout.ai_rollout_id} value={rollout.ai_rollout_id}>
              {when(rollout)}: {named.prompt}; {named.rule}
            </option>
          );
        })}
      </select>
    </ReasonCommand>
  );
}

/** Approve or decline the waiting proposal (D-9). A decline by the proposer is a withdrawal. */
export function DecisionForm({
  context,
  view,
  rollout,
  active,
  decision,
  mine,
}: {
  readonly context: AiFormContext;
  readonly view: AiView;
  readonly rollout: AiRolloutResponse;
  readonly active: AiRolloutResponse | null;
  readonly decision: 'approve' | 'decline';
  readonly mine: boolean;
}) {
  const id = `${decision}-${rollout.ai_rollout_id}`;
  const approve = decision === 'approve';
  const what = rollout.kind === 'ROLLBACK' ? 'rollback' : 'change';
  const verb = approve ? 'approve' : mine ? 'withdraw' : 'decline';
  return (
    <ReasonCommand<AiRolloutResponse>
      context={context}
      id={id}
      reportAs={approve ? 'approve_ai_rollout' : 'decline_ai_rollout'}
      operation={approve ? 'approveAiRollout' : 'declineAiRollout'}
      title={
        approve
          ? 'Approve and apply this proposal'
          : mine
            ? 'Withdraw this proposal'
            : 'Decline this proposal'
      }
      reasonLabel={`Reason to ${verb} this proposal`}
      statement={
        approve ? (
          <>
            <p>
              This applies the {what} now, with you as the second person:{' '}
              {view.rollouts.environment} runs the proposed versions from the next analysis on.
            </p>
            {active === null ? (
              <SetView set={rollout} view={view} testId={`${id}-after`} />
            ) : (
              <Changes active={active} next={rollout} view={view} testId={`${id}-changes`} />
            )}
            <p>
              Evidence reference recorded with it: {rollout.evidence_reference}. Read it before you
              approve: nothing here checks it.
            </p>
            <p>{SAFETY_TEXT}</p>
          </>
        ) : (
          <p>
            This {mine ? 'withdraws' : 'declines'} the {what}. Nothing changes; the proposal is kept
            as history.
          </p>
        )
      }
      send={(reason) => decideAiRollout(context.deps, decision, rollout, reason)}
      done={() =>
        approve
          ? {
              title: 'The proposal was approved and applied',
              detail: `${view.rollouts.environment} now runs the proposed versions.`,
            }
          : {
              title: mine ? 'The proposal was withdrawn' : 'The proposal was declined',
              detail: 'The versions that run did not change.',
            }
      }
    />
  );
}

const CONTENT_HINT =
  'Only the checksum is sent: the content itself never leaves the repository it is reviewed in.';

/** Register a prompt or a rule version (D-10). A registration changes nothing that runs. */
export function RegisterContentForm({
  context,
  kind,
}: {
  readonly context: AiFormContext;
  readonly kind: 'prompt' | 'rule';
}) {
  const id = `register-${kind}`;
  const [key, setKey, resetKey] = useDraft(`${AI_SCOPE}:${id}:key`);
  const [number, setNumber, resetNumber] = useDraft(`${AI_SCOPE}:${id}:number`);
  const [checksum, setChecksum, resetChecksum] = useDraft(`${AI_SCOPE}:${id}:checksum`);
  const draft: ContentDraft = { key, number, checksum };
  const problems = contentProblems(draft);
  const problem = contentProblem(draft);
  const name = `${key} version ${number}`;
  const reset = (): void => {
    resetKey();
    resetNumber();
    resetChecksum();
  };
  const fields = (
    <>
      <TextField
        id={`${id}-key`}
        label={`${kind === 'prompt' ? 'Prompt' : 'Rule'} key`}
        value={key}
        onChange={setKey}
        problem={problems.key}
        maxLength={64}
      />
      <TextField
        id={`${id}-number`}
        label="Version number"
        value={number}
        onChange={setNumber}
        problem={problems.number}
        maxLength={9}
      />
      <TextField
        id={`${id}-checksum`}
        label="SHA-256 checksum of the content"
        value={checksum}
        onChange={setChecksum}
        problem={problems.checksum}
        maxLength={64}
        hint={CONTENT_HINT}
      />
    </>
  );
  const statement = (
    <p>
      This registers {kind} {name} with checksum {checksum}. A registered version is never changed
      or removed. Registering changes nothing that runs: a version runs only after a rollout is
      proposed and approved.
    </p>
  );
  const done = (created: boolean) => ({
    title: created ? 'The version was registered' : 'That version was registered already',
    detail: created
      ? `${name} can now be chosen in a proposal.`
      : `${name} is registered with this checksum. Nothing was changed.`,
    reset,
  });
  return kind === 'prompt' ? (
    <ReasonCommand
      context={context}
      id={id}
      reportAs="register_prompt_version"
      operation="registerPromptVersion"
      title="Register a prompt version"
      reasonLabel="Reason to register this prompt version"
      ready={problem === undefined}
      statement={statement}
      send={(reason) => registerPrompt(context.deps, draft, reason)}
      done={(data) => done(data.created)}
    >
      {fields}
    </ReasonCommand>
  ) : (
    <ReasonCommand
      context={context}
      id={id}
      reportAs="register_rule_version"
      operation="registerRuleVersion"
      title="Register a rule version"
      reasonLabel="Reason to register this rule version"
      ready={problem === undefined}
      statement={statement}
      send={(reason) => registerRule(context.deps, draft, reason)}
      done={(data) => done(data.created)}
    >
      {fields}
    </ReasonCommand>
  );
}

/**
 * Register a model version of the provider that runs now (D-10; AC-3): the provider is shown, never
 * typed. Registering does not switch the model: a switch needs the owner's approval (D-6).
 */
export function RegisterModelForm({
  context,
  provider,
}: {
  readonly context: AiFormContext;
  readonly provider: string;
}) {
  const id = 'register-model';
  const [modelKey, setModelKey, resetModelKey] = useDraft(`${AI_SCOPE}:${id}:key`);
  const [label, setLabel, resetLabel] = useDraft(`${AI_SCOPE}:${id}:label`);
  const draft = { modelKey, label };
  const problems = modelProblems(draft);
  const problem = modelProblem(draft);
  return (
    <ReasonCommand
      context={context}
      id={id}
      reportAs="register_model_version"
      operation="registerModelVersion"
      title="Register a model version"
      reasonLabel="Reason to register this model version"
      ready={problem === undefined}
      statement={
        <p>
          This registers model {modelKey}, label {label}, of the provider {provider}. Registering
          changes nothing that runs, and it does not switch the model: a model change needs the
          owner&rsquo;s approval, which cannot be recorded here yet.
        </p>
      }
      send={(reason) => registerModel(context.deps, provider, draft, reason)}
      done={(data) => ({
        title: data.created ? 'The version was registered' : 'That version was registered already',
        detail: `${modelKey}, label ${label}. The model that runs did not change.`,
        reset: () => {
          resetModelKey();
          resetLabel();
        },
      })}
    >
      <p data-testid={`${id}-provider`}>
        Provider: {provider}, the provider of the model that runs now. It is not chosen here.
      </p>
      <TextField
        id={`${id}-key`}
        label="Model key"
        value={modelKey}
        onChange={setModelKey}
        problem={problems.modelKey}
        maxLength={128}
      />
      <TextField
        id={`${id}-label`}
        label="Version label"
        value={label}
        onChange={setLabel}
        problem={problems.label}
        maxLength={64}
      />
    </ReasonCommand>
  );
}
