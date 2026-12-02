'use client';

import type { PolicyVersionDetailResponse } from '@fixora/api-client';
import { StateView } from '@fixora/staff-shell';
import Link from 'next/link';
import { useEffect, useMemo, useState } from 'react';

import {
  GEOGRAPHY_READ_PERMISSION,
  POLICY_PREVIEW_PERMISSION,
  POLICY_VERSION_CREATE_PERMISSION,
  holds,
} from '../../lib/access';
import { useServices } from '../../lib/app-context';
import { useCommandDeps } from '../../lib/commands/use-command-deps';
import { useReadWhenActionsReturn } from '../../lib/commands/use-screen-read';
import { readMarkets } from '../../lib/geography/geography-api';
import { STEP_PERMISSION, stepsFor } from '../../lib/policies/lifecycle';
import { readVersion } from '../../lib/policies/policies-api';
import { type PolicyRefusal, policyCopy } from '../../lib/policies/refusals';
import { scopeText } from '../../lib/policies/scope';
import { seedFromVersion } from '../../lib/policies/seed';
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
import { LifecycleStepForm } from './lifecycle-forms';
import { PreviewPanel } from './preview-panel';
import { type FormContext, type ScopeOptions, VersionForm, seedVersionDraft } from './version-form';

/**
 * `/manage/policies/{policyName}` (FIX-MGMT-004): the policy's versions in every state with scope and
 * window (`listPolicyVersions`), one version's values on request (`getPolicyVersion`), and the draft
 * form for a holder of `policy-version.create` when the service declares the policy. No control
 * changes an existing version's content: none exists (journey 1, "no silent in-place mutation").
 * FIX-MGMT-005 adds each version's lifecycle steps (validate, approve, activate, retire, abandon) for
 * the holder of each step's permission, and the simulation of the version in force.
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

/** Fills the draft form from a version read here (FIX-MGMT-014 D-5); absent when no draft may be made. */
type StartFrom = (detail: PolicyVersionDetailResponse) => void;

function VersionValues({
  versionId,
  onStartFrom,
}: {
  readonly versionId: string;
  readonly onStartFrom?: StartFrom | undefined;
}) {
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
    <>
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
      {onStartFrom === undefined ? null : (
        <p>
          <button
            type="button"
            data-testid={`start-from-${versionId}`}
            onClick={() => {
              onStartFrom(answer.data);
            }}
          >
            Start a new draft from {answer.data.policy_version}
          </button>
        </p>
      )}
    </>
  );
}

function VersionRow({
  version,
  names,
  onStartFrom,
}: {
  readonly version: VersionSummary;
  readonly names: ReadonlyMap<string, string>;
  readonly onStartFrom?: StartFrom | undefined;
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
        {open ? (
          <VersionValues versionId={version.policy_version_id} onStartFrom={onStartFrom} />
        ) : null}
      </td>
    </tr>
  );
}

const STATE_ORDER = ['DRAFT', 'VALIDATED', 'APPROVED', 'ACTIVE'] as const;

/** Each version that can still move, with the steps this person may take on it (FIX-MGMT-005 D-3). */
function LifecycleSection({
  context,
  policyName,
  versions,
  names,
  permissions,
}: {
  readonly context: FormContext;
  readonly policyName: string;
  readonly versions: readonly VersionSummary[];
  readonly names: ReadonlyMap<string, string>;
  readonly permissions: readonly string[] | undefined;
}) {
  const movable = versions
    .map((version) => ({
      version,
      steps: stepsFor(version.state).filter((step) => holds(permissions, STEP_PERMISSION[step])),
    }))
    .filter(({ steps }) => steps.length > 0)
    .sort(
      (a, b) =>
        STATE_ORDER.indexOf(a.version.state as (typeof STATE_ORDER)[number]) -
        STATE_ORDER.indexOf(b.version.state as (typeof STATE_ORDER)[number]),
    );
  if (movable.length === 0) return null;
  return (
    <section aria-labelledby="lifecycle-heading" data-testid="lifecycle">
      <h2 id="lifecycle-heading">Move a version on</h2>
      <p className="notice">
        A version goes from draft to validated, approved by someone other than its author, and
        active; an active version is retired, and one never active can be abandoned. Each step
        states what it changes before you confirm it.
      </p>
      {movable.map(({ version, steps }) => (
        <section key={version.policy_version_id} data-lifecycle={version.policy_version}>
          <h3>
            {version.policy_version} ({STATE[version.state] ?? version.state})
          </h3>
          {steps.map((step) => (
            <LifecycleStepForm
              key={step}
              step={step}
              context={context}
              policyName={policyName}
              version={version}
              versions={versions}
              names={names}
            />
          ))}
        </section>
      ))}
    </section>
  );
}

export function PolicyScreen({ policyName }: { readonly policyName: string }) {
  const deps = useCommandDeps();
  const shell = useShell();
  const { reporter, drafts } = useServices();
  const { state, refresh, reading } = usePolicy(policyName);
  // each fill from an earlier version mounts the draft form again, so it reads the drafts written
  const [seeded, setSeeded] = useState(0);
  // the source notice takes focus once, after the fill, not on a later remount (offline and back)
  const [focusSeed, setFocusSeed] = useState(false);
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
  // a rollback is a new draft authored from an earlier version (FIX-MGMT-014 D-5; OD-W8-22 A)
  const startFrom: StartFrom | undefined =
    // not while the screen is stale or reading (the draft form's own request may be in flight)
    canCreate && context !== undefined && context.blocked === undefined && parameters !== undefined
      ? (detail) => {
          const offered = {
            markets: new Set((options.markets ?? []).map((market) => market.id)),
            regions: new Set((options.regions ?? []).map((region) => region.id)),
          };
          seedVersionDraft(
            drafts,
            policyName,
            detail.policy_version,
            seedFromVersion(parameters, detail, offered),
          );
          setOutcome(undefined);
          setSeeded((n) => n + 1);
          setFocusSeed(true);
        }
      : undefined;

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
            body: 'What is shown may be out of date, so creating, every step and the simulation are switched off until a read succeeds.',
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
                    onStartFrom={startFrom}
                  />
                ))}
              </tbody>
            </table>
          )}
          {context === undefined ? null : (
            <LifecycleSection
              context={context}
              policyName={policyName}
              versions={state.data.versions.versions}
              names={options.names}
              permissions={shell.permissions}
            />
          )}
          {context !== undefined && holds(shell.permissions, POLICY_PREVIEW_PERMISSION) ? (
            <PreviewPanel context={context} policyName={policyName} />
          ) : null}
          {parameters === undefined ? (
            <p className="notice" data-testid="not-authorable">
              {state.data.policy !== undefined &&
              notAuthorableReason(state.data.policy) === 'unknown_kind'
                ? 'No new version can be created here: the policy uses a parameter kind this screen cannot author.'
                : 'No new version can be created here: the service does not declare this policy.'}
            </p>
          ) : canCreate && context !== undefined ? (
            <VersionForm
              key={seeded}
              focusSource={focusSeed}
              onSourceFocused={() => {
                setFocusSeed(false);
              }}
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
