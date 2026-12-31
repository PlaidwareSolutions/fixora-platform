'use client';

import { StateView } from '@fixora/staff-shell';
import Link from 'next/link';
import { useEffect } from 'react';

import { POLICY_DECISION_READ_PERMISSION, holds } from '../../lib/access';
import { useServices } from '../../lib/app-context';
import { useReadWhenActionsReturn } from '../../lib/commands/use-screen-read';
import { plainName, plainParts } from '../../lib/plain';
import { policyCopy } from '../../lib/policies/refusals';
import {
  type PolicySummary,
  notAuthorableReason,
  usePolicies,
} from '../../lib/policies/use-policies';
import { useShell } from '../../lib/shell-context';
import { RefusalNotice } from '../common/refusal-notice';
import { Empty, Reading, ScreenHead } from '../common/screen';
import { DecisionLookup } from './decision-lookup';

/**
 * `/manage/policies` (FIX-MGMT-004): every policy declared in code or registered, by name, with its
 * owner and active versions (`listPolicies`), each linking to its versions; and the decision lookup
 * for a holder of `policy-decision.read`. Policy is not a feature flag or ordinary configuration: a
 * version changes what the service decides, through the governed lifecycle (Constitution section 13).
 */

export const policyHref = (name: string): string => `/manage/policies/${encodeURIComponent(name)}`;

/** Said only of a policy that takes no new version here. */
const HISTORY_ONLY = Object.freeze({
  not_declared: 'Not known to the service: history only.',
  unknown_kind: 'It holds a kind of setting this screen cannot fill in: history only.',
});

/** The policies under the first part of their name, in the order the server sent them. */
function byArea(policies: readonly PolicySummary[]): readonly [string, readonly PolicySummary[]][] {
  const areas = new Map<string, PolicySummary[]>();
  for (const policy of policies) {
    const { area } = plainParts(policy.name);
    areas.set(area, [...(areas.get(area) ?? []), policy]);
  }
  return [...areas];
}

/** The list knows which versions were activated, not their dates: it never says that one applies now. */
function PolicyRow({ policy }: { readonly policy: PolicySummary }) {
  const closed = notAuthorableReason(policy);
  return (
    <li data-policy={policy.name}>
      <div className="row-text">
        <Link className="row-title" href={policyHref(policy.name)}>
          {plainParts(policy.name).name}
        </Link>
        <span className="row-note">
          Owned by {plainName(policy.owner)}.
          {closed === undefined ? null : ` ${HISTORY_ONLY[closed]}`}
        </span>
      </div>
      {policy.active_versions.length === 0 ? (
        <span className="chip">No active version</span>
      ) : (
        <span className="chip">
          {policy.active_versions.length === 1
            ? `Activated: ${policy.active_versions.join(', ')}`
            : `${String(policy.active_versions.length)} versions activated`}
        </span>
      )}
    </li>
  );
}

export function PoliciesScreen() {
  const shell = useShell();
  const { reporter } = useServices();
  const { state, refresh, reading } = usePolicies();

  useEffect(() => {
    reporter.report({ kind: 'funnel', name: 'policies_opened', route: '/manage/policies' });
  }, [reporter]);
  useReadWhenActionsReturn(shell.actionsAllowed, refresh);

  const refusal = state.phase === 'failed' ? state.refusal : undefined;
  if (refusal?.effect === 'second_factor') {
    return <StateView state="second_factor_required" reference={refusal.reference} />;
  }

  return (
    <>
      <ScreenHead
        title="Policies"
        lead="The rules the service follows. Open one to see which version applies now."
        again={{
          what: 'the policies',
          onClick: refresh,
          reading,
          failed:
            state.phase === 'failed' || (state.phase === 'ready' && state.stale !== undefined),
        }}
        aboutTitle="How a policy changes"
        about={
          <p data-testid="policy-not-config">
            A policy decides what the service allows. A new version is a draft until it is
            validated, approved by someone other than its author (in Development a sole
            administrator may approve with a recorded reason) and activated; no version is ever
            changed in place.
          </p>
        }
      />
      {state.phase === 'loading' ? <Reading>Reading the policies.</Reading> : null}
      {refusal === undefined ? null : (
        <RefusalNotice
          id={refusal.id}
          copy={policyCopy(refusal.id)}
          reference={refusal.reference}
        />
      )}
      {state.phase === 'ready' && state.stale !== undefined ? (
        <RefusalNotice
          id={state.stale.id}
          copy={{
            title: 'The policies could not be read again',
            body: 'What is shown may be out of date.',
          }}
          reference={state.stale.reference}
        />
      ) : null}
      {state.phase === 'ready' && state.data.policies.length === 0 ? (
        <Empty icon="rules" title="No policies.">
          Each policy appears here once the engineers have built it into the service.
        </Empty>
      ) : null}
      {state.phase === 'ready'
        ? byArea(state.data.policies).map(([area, policies]) => (
            <section key={area} aria-label={area === '' ? 'Other policies' : `${area} policies`}>
              <div className="section-title">
                <h2>{area === '' ? 'Other' : area}</h2>
              </div>
              <ul className="rows">
                {policies.map((policy) => (
                  <PolicyRow key={policy.name} policy={policy} />
                ))}
              </ul>
            </section>
          ))
        : null}
      {holds(shell.permissions, POLICY_DECISION_READ_PERMISSION) ? <DecisionLookup /> : null}
    </>
  );
}
