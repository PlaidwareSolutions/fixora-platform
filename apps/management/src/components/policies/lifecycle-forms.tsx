'use client';

import type { PolicyVersionResponse, RetiredPolicyVersionResponse } from '@fixora/api-client';
import type { ReactNode } from 'react';

import type { ManagementOperation } from '../../lib/commands/power-actions';
import { useDraft } from '../../lib/commands/use-draft';
import {
  activateVersion,
  approveVersion,
  retireVersion,
  validateVersion,
} from '../../lib/policies/lifecycle-api';
import {
  type LifecycleStep,
  activationStart,
  periodOf,
  reasonProblem,
  supersededBy,
} from '../../lib/policies/lifecycle';
import { POLICIES_SCOPE, type PoliciesResult } from '../../lib/policies/policies-api';
import type { PolicyRefusal } from '../../lib/policies/refusals';
import { storedScopeText } from '../../lib/policies/scope';
import type { VersionSummary } from '../../lib/policies/use-policies';
import { instantText } from '../../lib/policies/window';
import { Command, applied } from '../common/command';
import { type FormContext, POLICY_REPORTS } from './version-form';

/**
 * The lifecycle steps of one version (FIX-MGMT-005 D-3 to D-5): validate, approve, activate, retire
 * and abandon, each a confirmed command at the version the screen read, each stating what it will
 * change before "Confirm". Approve, activate, retire and abandon take a reason and are staff power
 * actions (a sign-in from the last 15 minutes, offered in place by the shared command). Who may
 * approve is the server's: the screen says the rule and shows the server's refusal.
 */

const APPROVER_RULE =
  'A version is approved by an administrator other than its author. In Staging and Production the author is always refused; in Development an administrator who is the only one allowed to approve may approve their own version, and the reason is recorded.';

const DONE_TITLE: Readonly<Record<LifecycleStep, string>> = Object.freeze({
  validate: 'The version was validated',
  approve: 'The version was approved',
  activate: 'The version was activated',
  retire: 'The version was retired',
  abandon: 'The version was abandoned',
});

export function ReasonField({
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
        maxLength={1000}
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

interface StepProps {
  readonly context: FormContext;
  readonly policyName: string;
  readonly version: VersionSummary;
  readonly versions: readonly VersionSummary[];
  readonly names: ReadonlyMap<string, string>;
  /** The page's one clock (`useVersionClock`): what is said here agrees with the list. */
  readonly now: number;
}

type Answer = PolicyVersionResponse | RetiredPolicyVersionResponse;

interface StepSpec {
  readonly title: string;
  readonly reportAs: string;
  readonly operation: ManagementOperation;
  readonly statement: (reason: string) => ReactNode;
  readonly send: (reason: string) => Promise<PoliciesResult<Answer>>;
  readonly done: (data: Answer) => string;
  readonly blockedBy?: string | undefined;
}

function specFor(step: LifecycleStep, props: StepProps): StepSpec {
  const { context, policyName, version, versions, names, now } = props;
  const label = `${policyName} ${version.policy_version}`;
  const scope = storedScopeText(version.scope, names);
  const id = version.policy_version_id;
  const expected = version.version;
  switch (step) {
    case 'validate':
      return {
        title: `Validate ${version.policy_version}`,
        reportAs: 'validate_policy_version',
        operation: 'validatePolicyVersion',
        statement: () => (
          <p>
            This checks the values of the draft <strong>{label}</strong> against the policy as the
            service declares it. If they match, it becomes <strong>validated</strong> and its
            content is fixed: no value can change afterwards. It is not approved or in force.
          </p>
        ),
        send: () => validateVersion(context.deps, id, expected),
        done: (data) => `${label} is ${data.state === 'VALIDATED' ? 'validated' : data.state}.`,
      };
    case 'approve':
      return {
        title: `Approve ${version.policy_version}`,
        reportAs: 'approve_policy_version',
        operation: 'approvePolicyVersion',
        statement: (reason) => (
          <>
            <p>
              This approves <strong>{label}</strong> for <strong>{scope}</strong> with the reason{' '}
              <q data-testid={`approve-${id}-reason`}>{reason}</q>. An approved version is not in
              force until it is activated.
            </p>
            <p>{APPROVER_RULE}</p>
          </>
        ),
        send: (reason) => approveVersion(context.deps, id, expected, reason),
        done: () => `${label} is approved. It is not in force until it is activated.`,
      };
    case 'activate': {
      const start = activationStart(version);
      const { replaced, conflicts } = supersededBy(version, versions);
      const from = instantText(start.from, 'the moment you confirm');
      const labels = (list: readonly VersionSummary[]): string =>
        list.map((other) => other.policy_version).join(', ');
      return {
        title: `Activate ${version.policy_version}`,
        reportAs: 'activate_policy_version',
        operation: 'activatePolicyVersion',
        blockedBy: start.backDated
          ? `Its stored start, ${instantText(start.from)}, is in the past, and a version is never back-dated: activation would be refused. Create a new version with a period that starts now or later.`
          : start.endNotAfterStart
            ? `Its stored end, ${instantText(version.effective_to)}, is not after the moment it would start: activation would be refused. Create a new version with a period that ends later.`
            : undefined,
        statement: (reason) => (
          <>
            <p>
              This puts <strong>{label}</strong> in force, with the reason{' '}
              <q data-testid={`activate-${id}-reason`}>{reason}</q>.
            </p>
            <dl className="pairs">
              <div>
                <dt>Scope</dt>
                <dd data-testid={`activate-${id}-scope`}>{scope}</dd>
              </div>
              <div>
                <dt>In force from</dt>
                <dd data-testid={`activate-${id}-from`}>{from}</dd>
              </div>
              <div>
                <dt>Until</dt>
                <dd>{instantText(version.effective_to, 'no end')}</dd>
              </div>
              <div>
                <dt>Replaces</dt>
                <dd data-testid={`activate-${id}-replaces`}>
                  {replaced.length === 0
                    ? 'No open-ended active version at this scope: nothing is replaced.'
                    : `${labels(replaced)}, active at the same scope, stops applying from ${from}: its end is set to that moment.`}
                </dd>
              </div>
            </dl>
            {conflicts.length === 0 ? null : (
              <p className="notice" data-testid={`activate-${id}-conflicts`}>
                {labels(conflicts)}, also active at this scope, overlaps this period and cannot be
                closed by it: the server will refuse the activation and nothing will change.
              </p>
            )}
            <p>
              Decisions from then on use these values for this scope, except where a more specific
              active version applies.
            </p>
          </>
        ),
        send: (reason) => activateVersion(context.deps, id, expected, reason),
        done: (data) =>
          `${label} is active from ${instantText(data.effective_from)} to ${instantText(data.effective_to, 'no end')}.`,
      };
    }
    case 'retire': {
      const period = periodOf(version, now);
      return {
        title: `Retire ${version.policy_version}`,
        reportAs: 'retire_policy_version',
        operation: 'retirePolicyVersion',
        statement: (reason) => (
          <>
            <p>
              This retires <strong>{label}</strong> for{' '}
              <strong data-testid={`retire-${id}-scope`}>{scope}</strong>, with the reason{' '}
              <q data-testid={`retire-${id}-reason`}>{reason}</q>.
            </p>
            <p data-testid={`retire-${id}-stops`}>
              {period === 'ended'
                ? `Its period ended at ${instantText(version.effective_to)}. By this device's clock it already applies nowhere, so nothing in force changes; the server decides by its own.`
                : period === 'never'
                  ? 'Another version with the same start replaced it before it began: it never applies, so nothing in force changes.'
                  : period === 'not_started'
                    ? `Its period has not begun (it starts at ${instantText(version.effective_from)}): retiring it stops it from ever applying; nothing in force now changes.`
                    : 'What stops applying, from the moment you confirm: its values for that scope. Requests there are then decided by the most specific other active version that covers them; if none does, the policy is unresolved there and what it governs is refused (it fails closed).'}{' '}
              A retired version cannot be activated again: going back means a new version with these
              values.
            </p>
          </>
        ),
        send: (reason) => retireVersion(context.deps, id, expected, reason),
        done: (data) =>
          'operation' in data && data.operation === 'abandon'
            ? `${label} was abandoned (it was never active).`
            : `${label} is retired.`,
      };
    }
    case 'abandon':
      return {
        title: `Abandon ${version.policy_version}`,
        reportAs: 'abandon_policy_version',
        operation: 'retirePolicyVersion',
        statement: (reason) => (
          <p>
            This abandons <strong>{label}</strong>, which was never in force, with the reason{' '}
            <q data-testid={`abandon-${id}-reason`}>{reason}</q>. It is kept as history and cannot
            be used again; nothing in force changes.
          </p>
        ),
        send: (reason) => retireVersion(context.deps, id, expected, reason),
        done: (data) =>
          'operation' in data && data.operation === 'retire'
            ? `${label} is retired.`
            : `${label} is abandoned. Nothing in force changed.`,
      };
  }
}

/** Where the reason typed for a step is kept while the page is away. */
export const reasonKey = (step: LifecycleStep, versionId: string): string =>
  `${POLICIES_SCOPE}:${step}:${versionId}:reason`;

export function LifecycleStepForm(props: StepProps & { readonly step: LifecycleStep }) {
  const { step, version, context } = props;
  const spec = specFor(step, props);
  const id = `${step}-${version.policy_version_id}`;
  const [reason, setReason, resetReason] = useDraft(reasonKey(step, version.policy_version_id));
  const needsReason = step !== 'validate';
  const valid = !needsReason || reasonProblem(reason) === undefined;
  return (
    <Command<Answer, PolicyRefusal>
      context={context}
      reports={POLICY_REPORTS}
      id={id}
      reportAs={spec.reportAs}
      title={spec.title}
      level={4}
      operation={spec.operation}
      reason={needsReason ? reason : null}
      statement={spec.statement(reason)}
      valid={valid}
      blockedBy={spec.blockedBy}
      send={() => spec.send(reason)}
      done={(data, replayed) => {
        resetReason();
        return { title: DONE_TITLE[step], detail: `${spec.done(data)}${applied(replayed)}` };
      }}
    >
      {spec.blockedBy === undefined ? null : (
        <p className="notice" data-testid={`${id}-blocked`}>
          {spec.blockedBy}
        </p>
      )}
      {needsReason ? (
        <ReasonField
          id={`${id}-reason-input`}
          label={`Reason for this step on ${version.policy_version}`}
          value={reason}
          onChange={setReason}
        />
      ) : null}
    </Command>
  );
}
