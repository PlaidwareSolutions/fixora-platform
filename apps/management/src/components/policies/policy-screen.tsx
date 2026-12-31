'use client';

import type { PolicyVersionDetailResponse } from '@fixora/api-client';
import { StateView, usePageRead } from '@fixora/staff-shell';
import { usePathname } from 'next/navigation';
import { type ReactNode, useEffect, useMemo, useState } from 'react';

import {
  GEOGRAPHY_READ_PERMISSION,
  POLICY_PREVIEW_PERMISSION,
  POLICY_VERSION_CREATE_PERMISSION,
  TRADE_MANAGE_PERMISSION,
  holds,
} from '../../lib/access';
import { useServices } from '../../lib/app-context';
import { useCommandDeps } from '../../lib/commands/use-command-deps';
import { useReadWhenActionsReturn } from '../../lib/commands/use-screen-read';
import { readMarkets } from '../../lib/geography/geography-api';
import { STEP_PERMISSION, periodOf, stateText, stepsFor } from '../../lib/policies/lifecycle';
import { readVersion } from '../../lib/policies/policies-api';
import { type PolicyRefusal, policyCopy } from '../../lib/policies/refusals';
import { plainName, plainParts, plainSetting } from '../../lib/plain';
import { storedScopeText } from '../../lib/policies/scope';
import { seedFromVersion } from '../../lib/policies/seed';
import {
  type VersionSummary,
  authorableParameters,
  notAuthorableReason,
  usePolicy,
} from '../../lib/policies/use-policies';
import { useVersionClock } from '../../lib/policies/use-version-clock';
import { valueText } from '../../lib/policies/values';
import { instantText } from '../../lib/policies/window';
import { openPanelKey, useOpen } from '../../lib/use-open';
import { useShell } from '../../lib/shell-context';
import { readTrades } from '../../lib/trades/trades-api';
import type { Outcome } from '../common/command';
import { RefusalNotice } from '../common/refusal-notice';
import { Changes, Codes, Empty, Reading, ScreenHead } from '../common/screen';
import { OutcomeView } from './outcome-view';
import { LifecycleStepForm, reasonKey } from './lifecycle-forms';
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

const NO_VERSIONS: readonly VersionSummary[] = Object.freeze([]);

type PlaceOptions = Omit<ScopeOptions, 'trades' | 'trades_state'>;
type TradeOptions = Pick<ScopeOptions, 'names' | 'trades' | 'trades_state'>;

/** Active trades to choose from, and every trade's name (a stored version may name a retired one). */
function useTradeOptions(canRead: boolean, attempt: number): TradeOptions {
  const deps = useCommandDeps();
  const [options, setOptions] = useState<TradeOptions>({
    trades: undefined,
    names: new Map(),
    trades_state: 'reading',
  });
  const [answered, setAnswered] = useState(-1);
  usePageRead(
    canRead && deps !== undefined && answered !== attempt,
    options.trades_state === 'failed',
  );
  useEffect(() => {
    if (!canRead || deps === undefined) return;
    let live = true;
    void readTrades(deps).then((result) => {
      if (!live) return;
      setAnswered(attempt);
      if (!result.ok) {
        setOptions((now) => (now.trades === undefined ? { ...now, trades_state: 'failed' } : now));
        return;
      }
      const all = result.data.trades.map((trade) => ({
        id: trade.id,
        label: plainName(trade.trade_code),
        active: trade.retired_at === null,
      }));
      setOptions({
        trades: all.filter((trade) => trade.active),
        names: new Map(all.map((trade) => [trade.id, trade.label])),
        trades_state: 'ready',
      });
    });
    return () => {
      live = false;
    };
  }, [canRead, deps, attempt]);
  return canRead ? options : { ...options, trades_state: 'not_permitted' };
}

/** Markets and regions for the scope choice and for naming stored scopes; a read only. */
function usePlaceOptions(canRead: boolean, attempt: number): PlaceOptions {
  const deps = useCommandDeps();
  const [options, setOptions] = useState<PlaceOptions>({
    markets: undefined,
    regions: undefined,
    names: new Map(),
    markets_state: 'reading',
  });
  const [answered, setAnswered] = useState(-1);
  usePageRead(
    canRead && deps !== undefined && answered !== attempt,
    options.markets_state === 'failed',
  );
  useEffect(() => {
    if (!canRead || deps === undefined) return;
    let live = true;
    void readMarkets(deps).then((result) => {
      if (!live) return;
      setAnswered(attempt);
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
  if (answer === undefined) return <Reading>Reading the values.</Reading>;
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
      <dl className="pairs" data-testid={`values-${versionId}`}>
        {entries.length === 0 ? (
          <div>
            <dt>Values</dt>
            <dd>none</dd>
          </div>
        ) : (
          entries.map(([name, value]) => (
            <div key={name}>
              <dt>{plainSetting(name)}</dt>
              <dd>{valueText(value)}</dd>
            </div>
          ))
        )}
        <div>
          <dt>Created</dt>
          <dd>{instantText(answer.data.created_at)}</dd>
        </div>
        <div>
          <dt>Approved</dt>
          <dd>{instantText(answer.data.approved_at, 'not approved')}</dd>
        </div>
      </dl>
      {entries.length === 0 ? null : (
        <Codes items={entries.map(([name]) => ({ name: plainSetting(name), code: name }))} />
      )}
      {onStartFrom === undefined ? null : (
        <div className="actions">
          <button
            type="button"
            className="secondary"
            data-testid={`start-from-${versionId}`}
            onClick={() => {
              onStartFrom(answer.data);
            }}
          >
            Start a new draft from {answer.data.policy_version}
          </button>
        </div>
      )}
    </>
  );
}

function VersionRow({
  version,
  now,
  names,
  onStartFrom,
}: {
  readonly version: VersionSummary;
  readonly now: number;
  readonly names: ReadonlyMap<string, string>;
  readonly onStartFrom?: StartFrom | undefined;
}) {
  const [open, setOpen] = useState(false);
  const state = stateText(version, now);
  return (
    <li data-version={version.policy_version}>
      <span className="icon-chip" data-icon="rules" aria-hidden="true" />
      <div className="row-text">
        <span className="row-title">{version.policy_version}</span>
        <span className="row-note">
          {storedScopeText(version.scope, names)}, from{' '}
          {instantText(version.effective_from, 'activation')} to{' '}
          {instantText(version.effective_to, 'no end')}
        </span>
      </div>
      <span
        className="chip"
        data-testid="version-state"
        data-tone={state === 'Active' ? 'good' : undefined}
      >
        {state}
      </span>
      <button
        type="button"
        className="secondary small"
        aria-expanded={open}
        onClick={() => {
          setOpen(!open);
        }}
      >
        {open ? 'Hide' : 'Show'} the values of {version.policy_version}
      </button>
      {open ? (
        <div className="row-more">
          <VersionValues versionId={version.policy_version_id} onStartFrom={onStartFrom} />
        </div>
      ) : null}
    </li>
  );
}

const STATE_ORDER = ['DRAFT', 'VALIDATED', 'APPROVED', 'ACTIVE'] as const;

/** The steps of the versions that apply nowhere any more: closed, but not while one is in use. */
function PastVersions({
  versionIds,
  children,
}: {
  readonly versionIds: readonly string[];
  readonly children: ReactNode;
}) {
  const { drafts } = useServices();
  const inUse = (id: string): boolean => (drafts.get(reasonKey('retire', id)) ?? '') !== '';
  const { open, show, onToggle } = useOpen('past-versions', versionIds.some(inUse));
  // a version that ended since the last read comes in here: one with a reason typed is not hidden
  const [held, setHeld] = useState(versionIds);
  if (held.join() !== versionIds.join()) {
    setHeld(versionIds);
    if (versionIds.some((id) => !held.includes(id) && inUse(id))) show();
  }
  return (
    <details className="more" data-testid="ended-versions" open={open} onToggle={onToggle}>
      <summary>
        {versionIds.length === 1
          ? '1 version that no longer applies'
          : `${String(versionIds.length)} versions that no longer apply`}
      </summary>
      <p>Their period is over or never began. Retiring one only marks it as finished.</p>
      {children}
    </details>
  );
}

/** Each version that can still move, with the steps this person may take on it (FIX-MGMT-005 D-3). */
function LifecycleSection({
  context,
  policyName,
  versions,
  now,
  names,
  permissions,
}: {
  readonly context: FormContext;
  readonly policyName: string;
  readonly versions: readonly VersionSummary[];
  readonly now: number;
  readonly names: ReadonlyMap<string, string>;
  readonly permissions: readonly string[] | undefined;
}) {
  // sorted out once for each read: a version whose period ends while the page is open says so where it
  // is, and its step does not move away from the person who is using it
  const [read, setRead] = useState({ versions, now });
  if (read.versions !== versions) setRead({ versions, now });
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
  // a version whose period is over applies nowhere: its step stays, folded under the ones that matter
  const isPast = ({ version }: (typeof movable)[number]): boolean =>
    version.state === 'ACTIVE' && ['ended', 'never'].includes(periodOf(version, read.now));
  const past = movable.filter(isPast);
  const stepsOf = ({ version, steps }: (typeof movable)[number]) => (
    <section key={version.policy_version_id} data-lifecycle={version.policy_version}>
      <h3>
        {version.policy_version} ({stateText(version, now)})
      </h3>
      <Changes label={`Steps of ${version.policy_version}`}>
        {steps.map((step) => (
          <LifecycleStepForm
            key={step}
            step={step}
            context={context}
            policyName={policyName}
            version={version}
            versions={versions}
            names={names}
            now={now}
          />
        ))}
      </Changes>
    </section>
  );
  return (
    <section aria-labelledby="lifecycle-heading" data-testid="lifecycle">
      <div className="section-title">
        <h2 id="lifecycle-heading">Move a version on</h2>
      </div>
      <p className="help">Each step states what it changes before you confirm it.</p>
      <details className="more" data-about>
        <summary>The steps of a version</summary>
        <p>
          A version goes from draft to validated, approved by someone other than its author, and
          active; an active version is retired, and one never active can be abandoned.
        </p>
      </details>
      {movable.filter((one) => !isPast(one)).map(stepsOf)}
      {past.length === 0 ? null : (
        <PastVersions versionIds={past.map(({ version }) => version.policy_version_id)}>
          {past.map(stepsOf)}
        </PastVersions>
      )}
    </section>
  );
}

export function PolicyScreen({ policyName }: { readonly policyName: string }) {
  const deps = useCommandDeps();
  const shell = useShell();
  const { reporter, drafts } = useServices();
  const { state, refresh, reading } = usePolicy(policyName);
  const now = useVersionClock(state.phase === 'ready' ? state.data.versions.versions : NO_VERSIONS);
  const path = usePathname();
  // each fill from an earlier version mounts the draft form again, so it reads the drafts written
  const [seeded, setSeeded] = useState(0);
  // the source notice takes focus once, after the fill, not on a later remount (offline and back)
  const [focusSeed, setFocusSeed] = useState(false);
  const [outcome, setOutcome] = useState<Outcome<PolicyRefusal> | undefined>(undefined);
  const [blocked, setBlocked] = useState<PolicyRefusal | undefined>(undefined);
  const [marketsAttempt, setMarketsAttempt] = useState(0);
  const [tradesAttempt, setTradesAttempt] = useState(0);
  const places = usePlaceOptions(
    holds(shell.permissions, GEOGRAPHY_READ_PERMISSION),
    marketsAttempt,
  );
  // C-10: the trades are read only for a policy that takes them, or one that holds a version for one
  const takesTrades =
    state.phase === 'ready' &&
    (state.data.policy?.trade_scopes === true ||
      state.data.versions.versions.some((version) => version.scope.trade !== undefined));
  const trades = useTradeOptions(
    takesTrades && holds(shell.permissions, TRADE_MANAGE_PERMISSION),
    tradesAttempt,
  );
  const options = useMemo<ScopeOptions>(
    () => ({ ...places, ...trades, names: new Map([...places.names, ...trades.names]) }),
    [places, trades],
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
  const creates = canCreate && parameters !== undefined;
  const previews = holds(shell.permissions, POLICY_PREVIEW_PERMISSION);
  // a rollback is a new draft authored from an earlier version (FIX-MGMT-014 D-5; OD-W8-22 A)
  const startFrom: StartFrom | undefined =
    // not while the screen is stale or reading (the draft form's own request may be in flight)
    canCreate && context !== undefined && context.blocked === undefined && parameters !== undefined
      ? (detail) => {
          const offered = {
            markets: new Set((options.markets ?? []).map((market) => market.id)),
            regions: new Set((options.regions ?? []).map((region) => region.id)),
            trades: new Set((options.trades ?? []).map((trade) => trade.id)),
          };
          seedVersionDraft(
            drafts,
            policyName,
            detail.policy_version,
            seedFromVersion(parameters, detail, offered),
          );
          // the form it fills is open when it mounts again
          drafts.set(openPanelKey(path, 'create-version'), 'yes');
          setOutcome(undefined);
          setSeeded((n) => n + 1);
          setFocusSeed(true);
        }
      : undefined;

  return (
    <>
      <ScreenHead
        back={{ href: '/manage/policies', label: 'All policies' }}
        kind="Policy"
        title={plainParts(policyName).name}
        code={policyName}
        lead="Its versions, what each one says, and where and when it applies."
        again={{
          what: 'the versions',
          onClick: () => {
            if (options.markets_state === 'failed') setMarketsAttempt((n) => n + 1);
            if (options.trades_state === 'failed') setTradesAttempt((n) => n + 1);
            refresh();
          },
          reading,
        }}
      />
      {outcome === undefined ? null : (
        <OutcomeView
          outcome={outcome}
          reads={{ failed: listRefusal !== undefined, running: reading }}
        />
      )}
      {state.phase === 'loading' ? <Reading>Reading the versions.</Reading> : null}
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
          <dl className="pairs">
            <div>
              <dt>Owner</dt>
              <dd>
                {state.data.policy === undefined ? 'unknown' : plainName(state.data.policy.owner)}
              </dd>
            </div>
            {state.data.policy?.declared === true ? null : (
              <div>
                <dt>Known to the service</dt>
                <dd data-testid="declared">No</dd>
              </div>
            )}
          </dl>
          <div className="section-title">
            <h2>Versions</h2>
            <p className="help" data-testid="history-only">
              Versions are history: none can be edited here. A change is a new version.
            </p>
          </div>
          {state.data.versions.versions.length === 0 ? (
            <Empty icon="rules" title="No versions yet.">
              Nothing is in force for this policy until a version is created, approved and
              activated.
            </Empty>
          ) : (
            <ul className="rows" aria-label="Versions, by number">
              {state.data.versions.versions.map((version) => (
                <VersionRow
                  key={version.policy_version_id}
                  version={version}
                  now={now}
                  names={options.names}
                  onStartFrom={startFrom}
                />
              ))}
            </ul>
          )}
          {context === undefined ? null : (
            <LifecycleSection
              context={context}
              policyName={policyName}
              versions={state.data.versions.versions}
              now={now}
              names={options.names}
              permissions={shell.permissions}
            />
          )}
          {parameters === undefined ? (
            <p className="notice" data-testid="not-authorable">
              {state.data.policy !== undefined &&
              notAuthorableReason(state.data.policy) === 'unknown_kind'
                ? 'No new version can be created here: the policy holds a kind of setting this screen cannot fill in.'
                : 'No new version can be created here: the service does not know this policy.'}
            </p>
          ) : null}
          {context !== undefined && (creates || previews) ? (
            <>
              <div className="section-title">
                <h2>{creates ? 'Change this policy' : 'Try this policy'}</h2>
              </div>
              <Changes label="A new version, and a simulation">
                {creates ? (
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
                    tradeScopes={state.data.policy?.trade_scopes === true}
                  />
                ) : null}
                {previews ? <PreviewPanel context={context} policyName={policyName} /> : null}
              </Changes>
            </>
          ) : null}
        </>
      ) : null}
    </>
  );
}
