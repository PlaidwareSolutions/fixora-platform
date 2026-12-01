'use client';

import { StateView } from '@fixora/staff-shell';
import Link from 'next/link';
import { useEffect } from 'react';

import { POLICY_DECISION_READ_PERMISSION, holds } from '../../lib/access';
import { useServices } from '../../lib/app-context';
import { useReadWhenActionsReturn } from '../../lib/commands/use-screen-read';
import { policyCopy } from '../../lib/policies/refusals';
import { notAuthorableReason, usePolicies } from '../../lib/policies/use-policies';
import { useShell } from '../../lib/shell-context';
import { NotForRealData } from '../common/not-for-real-data';
import { RefusalNotice } from '../common/refusal-notice';
import { DecisionLookup } from './decision-lookup';

/**
 * `/manage/policies` (FIX-MGMT-004): every policy declared in code or registered, by name, with its
 * owner and active versions (`listPolicies`), each linking to its versions; and the decision lookup
 * for a holder of `policy-decision.read`. Policy is not a feature flag or ordinary configuration: a
 * version changes what the service decides, through the governed lifecycle (Constitution section 13).
 */

export const policyHref = (name: string): string => `/manage/policies/${encodeURIComponent(name)}`;

const AUTHORING_TEXT = Object.freeze({
  not_declared: 'Not declared by the service: history only',
  unknown_kind: 'Uses a parameter kind this screen cannot author: history only',
  authorable: 'Can be authored',
});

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
      <h1>Policies</h1>
      <NotForRealData />
      <p className="notice" data-testid="policy-not-config">
        A policy decides what the service allows. A new version is a draft until it is validated,
        approved by someone other than its author (in Development a sole administrator may approve
        with a recorded reason) and activated; no version is ever changed in place.
      </p>
      <p>
        <button type="button" onClick={refresh} disabled={reading}>
          Read the policies again
        </button>
      </p>
      {state.phase === 'loading' ? <p role="status">Reading the policies.</p> : null}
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
      {state.phase === 'ready' && state.data.policies.length === 0 ? <p>No policies.</p> : null}
      {state.phase === 'ready' && state.data.policies.length > 0 ? (
        <table>
          <caption>Policies, by name</caption>
          <thead>
            <tr>
              <th scope="col">Policy</th>
              <th scope="col">Owner</th>
              <th scope="col">Versions in force</th>
              <th scope="col">New versions</th>
            </tr>
          </thead>
          <tbody>
            {state.data.policies.map((policy) => (
              <tr key={policy.name} data-policy={policy.name}>
                <td>
                  <Link href={policyHref(policy.name)}>{policy.name}</Link>
                </td>
                <td>{policy.owner}</td>
                <td>
                  {policy.active_versions.length === 0 ? 'none' : policy.active_versions.join(', ')}
                </td>
                <td>{AUTHORING_TEXT[notAuthorableReason(policy) ?? 'authorable']}</td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : null}
      {holds(shell.permissions, POLICY_DECISION_READ_PERMISSION) ? <DecisionLookup /> : null}
    </>
  );
}
