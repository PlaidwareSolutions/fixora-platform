'use client';

import type { FeatureFlagListResponse, FeatureFlagResponse } from '@fixora/api-client';
import { StateView, When } from '@fixora/staff-shell';
import { useEffect, useState } from 'react';

import { plainName } from '../../lib/plain';
import { holds } from '../../lib/access';
import { useServices } from '../../lib/app-context';
import { useCommandDeps } from '../../lib/commands/use-command-deps';
import { useReadWhenActionsReturn, useScreenRead } from '../../lib/commands/use-screen-read';
import { readFlags } from '../../lib/flags/flags-api';
import { type FlagRefusal, flagCopy } from '../../lib/flags/refusals';
import {
  FEATURE_FLAG_DECIDE_PERMISSION,
  FEATURE_FLAG_PROPOSE_PERMISSION,
  canRollBack,
  decisionsFor,
  shortId,
} from '../../lib/flags/rules';
import { useShell } from '../../lib/shell-context';
import { whenText } from '../../lib/when';
import type { Outcome } from '../common/command';
import { RefusalNotice } from '../common/refusal-notice';
import { Changes, Codes, Empty, Reading, ScreenHead } from '../common/screen';
import {
  ChangeForm,
  DecisionForm,
  type FlagFormContext,
  FlagOutcomeView,
  RollbackForm,
  RuleList,
} from './flag-forms';

/**
 * `/manage/flags` (FIX-MGMT-006 D-1): the feature flags declared in code, each with its rules in
 * force and its waiting proposal, and the governed commands over the four FIX-PLAT-010 routes. A
 * flag is release control, never authority (Architecture Constitution section 13): the screen
 * offers only the four targeting attributes and a percentage. A flag cannot be created here: flags
 * are declared in code. Exposure is not shown: no read of it exists yet (gap G-MGMT-006-1).
 */

const REPORT = Object.freeze({ name: 'flags_load_failed', route: '/manage/flags' });

const at = (value: string | null): string => whenText(value, 'never');

function Flag({
  flag,
  context,
  canPropose,
  canDecide,
  me,
}: {
  readonly flag: FeatureFlagResponse;
  readonly context: FlagFormContext | undefined;
  readonly canPropose: boolean;
  readonly canDecide: boolean;
  readonly me: string | undefined;
}) {
  const key = flag.flag_key;
  const [rollout] = flag.open_rollouts;
  const moved = rollout !== undefined && rollout.expected_version !== flag.version;
  const allowed = rollout === undefined ? undefined : decisionsFor(rollout, me);
  const mine = rollout !== undefined && rollout.proposed_by === me;
  return (
    <section className="card record" aria-labelledby={`flag-${key}`} data-flag={key}>
      <div className="record-head">
        <div>
          <h2 id={`flag-${key}`}>{plainName(key)}</h2>
        </div>
        {rollout === undefined ? null : <span className="chip">Proposal waiting</span>}
      </div>
      <p>{flag.description}</p>
      <dl className="pairs">
        <div>
          <dt>Owner</dt>
          <dd>{flag.owner}</dd>
        </div>
        <div>
          <dt>Version</dt>
          <dd data-testid={`${key}-version`}>
            {flag.version === 0
              ? 'none yet: it is off everywhere'
              : `${String(flag.version)}, since ${at(flag.updated_at)}`}
          </dd>
        </div>
      </dl>
      <h3>Rules in force</h3>
      <RuleList rules={flag.rules} testId={`${key}-rules`} />
      <Codes title="Its name in the code" items={[{ name: plainName(key), code: key }]} />
      {rollout === undefined ? null : (
        // keyed by the proposal: a confirmation belongs to the proposal it was opened for
        <section
          key={rollout.feature_flag_rollout_id}
          className="part"
          aria-labelledby={`rollout-${key}`}
          data-rollout={rollout.feature_flag_rollout_id}
        >
          <h3 id={`rollout-${key}`}>
            {rollout.kind === 'rollback' ? 'A rollback' : 'A change'} waiting for a second person
          </h3>
          <dl className="pairs">
            <div>
              <dt>Proposed by</dt>
              <dd>
                <span title={rollout.proposed_by}>
                  {mine ? 'you' : `account ${shortId(rollout.proposed_by)}`}
                </span>{' '}
                on <When iso={rollout.proposed_at} none="never" />
              </dd>
            </div>
            <div>
              <dt>Against version</dt>
              <dd>{String(rollout.expected_version)}</dd>
            </div>
            {rollout.kind === 'rollback' ? (
              <>
                <div>
                  <dt>Restores the rules of version</dt>
                  <dd>{String(rollout.restores_version ?? rollout.expected_version - 1)}</dd>
                </div>
              </>
            ) : null}
          </dl>
          <h4 id={`${key}-proposed-label`}>Proposed rules</h4>
          <RuleList
            rules={rollout.rules}
            testId={`${key}-proposed`}
            label={`${key}-proposed-label`}
          />
          {moved ? (
            <p className="notice" data-testid={`${key}-moved`}>
              The flag changed since this was proposed: it can no longer be approved. Decline it,
              and propose again from the rules in force.
            </p>
          ) : null}
          {context === undefined || !canDecide || allowed === undefined ? null : (
            <Changes label={`Decide the proposal for ${plainName(key)}`}>
              {allowed.approve && !moved ? (
                <DecisionForm
                  context={context}
                  flag={flag}
                  rollout={rollout}
                  decision="approve"
                  mine={mine}
                />
              ) : mine ? (
                <p
                  className="help"
                  data-testid={`approve-${rollout.feature_flag_rollout_id}-not-offered`}
                >
                  You proposed this, so you may not approve it: another administrator must.
                </p>
              ) : null}
              {allowed.decline ? (
                <DecisionForm
                  context={context}
                  flag={flag}
                  rollout={rollout}
                  decision="decline"
                  mine={mine}
                />
              ) : null}
            </Changes>
          )}
        </section>
      )}
      {context === undefined || !canPropose ? null : rollout === undefined ? (
        <Changes label={`Change ${plainName(key)}`}>
          {/* keyed by version (review m-1): an untyped draft follows the rules in force; a typed
              one is kept in the draft store across a re-read */}
          <ChangeForm key={flag.version} context={context} flag={flag} />
          {canRollBack(flag.version) ? (
            <RollbackForm key={`rollback:${String(flag.version)}`} context={context} flag={flag} />
          ) : null}
        </Changes>
      ) : (
        <p className="help" data-testid={`${key}-one-at-a-time`}>
          One proposal per flag at a time: a new change can be proposed once this one is decided.
        </p>
      )}
    </section>
  );
}

export function FlagsScreen() {
  const deps = useCommandDeps();
  const shell = useShell();
  const { reporter } = useServices();
  const { state, refresh, reading } = useScreenRead<FeatureFlagListResponse, FlagRefusal>(
    readFlags,
    REPORT,
  );
  const [outcome, setOutcome] = useState<Outcome<FlagRefusal> | undefined>(undefined);
  const [blocked, setBlocked] = useState<FlagRefusal | undefined>(undefined);

  useEffect(() => {
    reporter.report({ kind: 'funnel', name: 'flags_opened', route: '/manage/flags' });
  }, [reporter]);
  useReadWhenActionsReturn(shell.actionsAllowed, refresh);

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

  const context: FlagFormContext | undefined =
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
  const canPropose = holds(shell.permissions, FEATURE_FLAG_PROPOSE_PERMISSION);
  const canDecide = holds(shell.permissions, FEATURE_FLAG_DECIDE_PERMISSION);

  return (
    <>
      <ScreenHead
        title="Feature flags"
        lead="Which of two versions of the code a request gets while a change is rolled out."
        guard="A flag never grants a permission, records consent or replaces a safety or business rule: those stay on the server whatever a flag says."
        again={{ what: 'the flags', onClick: refresh, reading }}
        aboutTitle="What a flag can and cannot do"
        about={
          <>
            <p data-testid="release-control-only">
              A feature flag selects between two versions of the code while a change is rolled out.
              Only flags the engineers have built into the service are listed; a new one is added by
              them, not here.
            </p>
            <p data-testid="no-exposure">
              How many requests each flag turned on is not shown yet: the service does not offer it.
            </p>
          </>
        }
      />
      {outcome === undefined ? null : (
        <FlagOutcomeView
          outcome={outcome}
          reads={{ failed: listRefusal !== undefined, running: reading }}
        />
      )}
      {state.phase === 'loading' ? <Reading>Reading the flags.</Reading> : null}
      {state.phase === 'failed' ? (
        <RefusalNotice
          id={state.refusal.id}
          copy={flagCopy(state.refusal.id)}
          reference={state.refusal.reference}
        />
      ) : null}
      {state.phase === 'ready' && state.stale !== undefined ? (
        <RefusalNotice
          id={state.stale.id}
          copy={{
            title: 'The flags could not be read again',
            body: 'What is shown may be out of date, so every change is switched off until a read succeeds.',
          }}
          reference={state.stale.reference}
        />
      ) : null}
      {state.phase === 'ready' ? (
        state.data.feature_flags.length === 0 ? (
          <div data-testid="no-flags">
            <Empty icon="flag" title="No feature flag yet.">
              A flag appears here once the engineers have built it into the service.
            </Empty>
          </div>
        ) : (
          state.data.feature_flags.map((flag) => (
            <Flag
              key={flag.flag_key}
              flag={flag}
              context={context}
              canPropose={canPropose}
              canDecide={canDecide}
              me={shell.userId}
            />
          ))
        )
      ) : null}
    </>
  );
}
