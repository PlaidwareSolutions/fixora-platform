'use client';

import type { PolicyVersionDetailResponse } from '@fixora/api-client';
import { StateView } from '@fixora/staff-shell';
import Link from 'next/link';
import { useEffect, useMemo, useState } from 'react';

import {
  GEOGRAPHY_READ_PERMISSION,
  POLICY_VERSION_CREATE_PERMISSION,
  holds,
} from '../../lib/access';
import { useServices } from '../../lib/app-context';
import { useCommandDeps } from '../../lib/commands/use-command-deps';
import { useReadWhenActionsReturn } from '../../lib/commands/use-screen-read';
import { readMarkets } from '../../lib/geography/geography-api';
import { readVersion } from '../../lib/policies/policies-api';
import { type PolicyRefusal, policyCopy } from '../../lib/policies/refusals';
import { scopeText } from '../../lib/policies/scope';
import {
  type VersionSummary,
  authorableParameters,
  notAuthorableReason,
  usePolicy,
} from '../../lib/policies/use-policies';
import { valueText } from '../../lib/policies/values';
import { instantText } from '../../lib/policies/window';
import { useShell } from '../../lib/shell-context';
import type { Outcome } from '../common/command';
import { NotForRealData } from '../common/not-for-real-data';
import { RefusalNotice } from '../common/refusal-notice';
import { OutcomeView } from './outcome-view';
import { type FormContext, type ScopeOptions, VersionForm } from './version-form';

/**
 * `/manage/policies/{policyName}` (FIX-MGMT-004): the policy's versions in every state with scope and
 * window (`listPolicyVersions`), one version's values on request (`getPolicyVersion`), and the draft
 * form for a holder of `policy-version.create` when the service declares the policy. No control
 * changes an existing version: none exists (journey 1, "no silent in-place mutation"). Validating,
 * approving, activating and retiring are FIX-MGMT-005.
 */

const STATE: Readonly<Record<string, string>> = Object.freeze({
  DRAFT: 'Draft',
  VALIDATED: 'Validated',
  APPROVED: 'Approved',
  ACTIVE: 'Active',
  RETIRED: 'Retired',
});

/** Markets and regions for the scope choice and for naming stored scopes; a read only. */
function useScopeOptions(canRead: boolean, attempt: number): ScopeOptions {
  const deps = useCommandDeps();
  const [options, setOptions] = useState<ScopeOptions>({
    markets: undefined,
    regions: undefined,
    names: new Map(),
    markets_state: 'reading',
  });
  useEffect(() => {
    if (!canRead || deps === undefined) return;
    let live = true;
    void readMarkets(deps).then((result) => {
      if (!live) return;
      if (!result.ok) {
        setOptions((now) =>
          now.markets === undefined ? { ...now, markets_state: 'failed' } : now,
        );
        return;
      }
      const names = new Map<string, string>();
      const markets = result.data.markets.map((market) => {
        names.set(market.market_id, market.display_name);
        return { id: market.market_id, label: market.display_name };
      });
      const regions = result.data.markets.flatMap((market) =>
        market.service_regions.map((region) => {
          names.set(region.service_region_id, region.display_name);
          return {
            id: region.service_region_id,
            label: `${region.display_name} (${market.display_name})`,
          };
        }),
      );
      setOptions({ markets, regions, names, markets_state: 'ready' });
    });
    return () => {
      live = false;
    };
  }, [canRead, deps, attempt]);
  return canRead ? options : { ...options, markets_state: 'not_permitted' };
}

function VersionValues({ versionId }: { readonly versionId: string }) {
  const deps = useCommandDeps();
  const [answer, setAnswer] = useState<
    | { readonly ok: true; readonly data: PolicyVersionDetailResponse }
    | { readonly ok: false; readonly refusal: PolicyRefusal }
    | undefined
  >(undefined);
  useEffect(() => {
    if (deps === undefined) return;
    let live = true;
    void readVersion(deps, versionId).then((result) => {
      if (live) setAnswer(result);
    });
    return () => {
      live = false;
    };
  }, [deps, versionId]);
  if (answer === undefined) return <p role="status">Reading the values.</p>;
  if (!answer.ok) {
    return (
      <RefusalNotice
        id={answer.refusal.id}
        copy={policyCopy(answer.refusal.id)}
        reference={answer.refusal.reference}
      />
    );
  }
  const entries = Object.entries(answer.data.values);
  return (
    <dl data-testid={`values-${versionId}`}>
      {entries.length === 0 ? (
        <div>
          <dt>Values</dt>
          <dd>none</dd>
        </div>
      ) : (
        entries.map(([name, value]) => (
          <div key={name}>
            <dt>
              <code>{name}</code>
            </dt>
            <dd>{valueText(value)}</dd>
          </div>
        ))
      )}
      <dt>Created</dt>
      <dd>{instantText(answer.data.created_at)}</dd>
      <dt>Approved</dt>
      <dd>{instantText(answer.data.approved_at, 'not approved')}</dd>
    </dl>
  );
}

function VersionRow({
  version,
  names,
}: {
  readonly version: VersionSummary;
  readonly names: ReadonlyMap<string, string>;
}) {
  const [open, setOpen] = useState(false);
  return (
    <tr data-version={version.policy_version}>
      <th scope="row">{version.policy_version}</th>
      <td data-testid="version-state">{STATE[version.state] ?? version.state}</td>
      <td>{scopeText(version.scope.geography, names)}</td>
      <td>
        {instantText(version.effective_from, 'on activation')} to{' '}
        {instantText(version.effective_to, 'no end')}
      </td>
      <td>
        <button
          type="button"
          aria-expanded={open}
          onClick={() => {
            setOpen(!open);
          }}
        >
          {open ? 'Hide' : 'Show'} the values of {version.policy_version}
        </button>
        {open ? <VersionValues versionId={version.policy_version_id} /> : null}
      </td>
    </tr>
  );
}

export function PolicyScreen({ policyName }: { readonly policyName: string }) {
  const deps = useCommandDeps();
  const shell = useShell();
  const { reporter } = useServices();
  const { state, refresh, reading } = usePolicy(policyName);
  const [outcome, setOutcome] = useState<Outcome<PolicyRefusal> | undefined>(undefined);
  const [blocked, setBlocked] = useState<PolicyRefusal | undefined>(undefined);
  const [marketsAttempt, setMarketsAttempt] = useState(0);
  const options = useScopeOptions(
    holds(shell.permissions, GEOGRAPHY_READ_PERMISSION),
    marketsAttempt,
  );

  useEffect(() => {
    reporter.report({ kind: 'funnel', name: 'policy_opened', route: '/manage/policies/[policy]' });
  }, [reporter]);
  useReadWhenActionsReturn(shell.actionsAllowed, refresh);

  const parameters = useMemo(
    () =>
      state.phase === 'ready' && state.data.policy !== undefined
        ? authorableParameters(state.data.policy)
        : undefined,
    [state],
  );

  const listRefusal =
    state.phase === 'failed' ? state.refusal : state.phase === 'ready' ? state.stale : undefined;
  const secondFactor =
    blocked ?? (listRefusal?.effect === 'second_factor' ? listRefusal : undefined);
  if (secondFactor !== undefined) {
    return (
      <>
        <StateView state="second_factor_required" reference={secondFactor.reference} />
        {shell.retryAccess === undefined ? null : (
          <button type="button" onClick={shell.retryAccess}>
            Enter the code
          </button>
        )}
      </>
    );
  }

  // the form is not rendered at all while actions are not allowed (specification section 11)
  const context: FormContext | undefined =
    deps === undefined || !shell.actionsAllowed
      ? undefined
      : {
          deps,
          blocked:
            state.phase === 'ready' && state.stale !== undefined
              ? 'stale'
              : reading
                ? 'reading'
                : undefined,
          onOutcome: setOutcome,
          refresh,
          onBlock: setBlocked,
        };
  const canCreate = holds(shell.permissions, POLICY_VERSION_CREATE_PERMISSION);

  return (
    <>
      <p>
        <Link href="/manage/policies">All policies</Link>
      </p>
      <h1>
        Policy <code>{policyName}</code>
      </h1>
      <NotForRealData />
      <p>
        <button
          type="button"
          onClick={() => {
            if (options.markets_state === 'failed') setMarketsAttempt((n) => n + 1);
            refresh();
          }}
          disabled={reading}
        >
          Read the versions again
        </button>
      </p>
      {outcome === undefined ? null : <OutcomeView outcome={outcome} />}
      {state.phase === 'loading' ? <p role="status">Reading the versions.</p> : null}
      {state.phase === 'failed' ? (
        <RefusalNotice
          id={state.refusal.id}
          copy={policyCopy(state.refusal.id)}
          reference={state.refusal.reference}
        />
      ) : null}
      {state.phase === 'ready' && state.stale !== undefined ? (
        <RefusalNotice
          id={state.stale.id}
          copy={{
            title: 'The versions could not be read again',
            body: 'What is shown may be out of date, so creating is switched off until a read succeeds.',
          }}
          reference={state.stale.reference}
        />
      ) : null}
      {state.phase === 'ready' ? (
        <>
          <dl>
            <dt>Owner</dt>
            <dd>{state.data.policy?.owner ?? 'unknown'}</dd>
            <dt>Declared by the service</dt>
            <dd data-testid="declared">{state.data.policy?.declared === true ? 'Yes' : 'No'}</dd>
          </dl>
          <h2>Versions</h2>
          <p className="notice" data-testid="history-only">
            Versions are history: none can be edited here. A change is a new version.
          </p>
          {state.data.versions.versions.length === 0 ? (
            <p>No versions yet.</p>
          ) : (
            <table>
              <caption>Versions of {policyName}, by number</caption>
              <thead>
                <tr>
                  <th scope="col">Version</th>
                  <th scope="col">State</th>
                  <th scope="col">Scope</th>
                  <th scope="col">In force</th>
                  <th scope="col">Values</th>
                </tr>
              </thead>
              <tbody>
                {state.data.versions.versions.map((version) => (
                  <VersionRow
                    key={version.policy_version_id}
                    version={version}
                    names={options.names}
                  />
                ))}
              </tbody>
            </table>
          )}
          {parameters === undefined ? (
            <p className="notice" data-testid="not-authorable">
              {state.data.policy !== undefined &&
              notAuthorableReason(state.data.policy) === 'unknown_kind'
                ? 'No new version can be created here: the policy uses a parameter kind this screen cannot author.'
                : 'No new version can be created here: the service does not declare this policy.'}
            </p>
          ) : canCreate && context !== undefined ? (
            <VersionForm
              context={context}
              policyName={policyName}
              parameters={parameters}
              options={options}
            />
          ) : null}
        </>
      ) : null}
    </>
  );
}
