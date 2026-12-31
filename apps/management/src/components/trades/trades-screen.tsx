'use client';

import type { ScreenReads } from '@fixora/staff-shell';
import { StateView } from '@fixora/staff-shell';
import { useEffect, useState } from 'react';

import { useServices } from '../../lib/app-context';
import { useCommandDeps } from '../../lib/commands/use-command-deps';
import { useReadWhenActionsReturn } from '../../lib/commands/use-screen-read';
import { type TradeRefusal, tradeCopy } from '../../lib/trades/refusals';
import { type Skill, type Trade, useTrades } from '../../lib/trades/use-trades';
import { plainName } from '../../lib/plain';
import { dayText } from '../../lib/when';
import { useShell } from '../../lib/shell-context';
import { OutcomeNotice } from '../common/outcome';
import { RefusalNotice } from '../common/refusal-notice';
import { Changes, Codes, Empty, Reading, ScreenHead } from '../common/screen';
import {
  CreateSkillForm,
  CreateTradeForm,
  type FormContext,
  type Outcome,
  RetireSkillForm,
  RetireTradeForm,
} from './trade-forms';

/**
 * `/manage/trades` (FIX-MGMT-003): every trade in code order with its skills, retired ones last and
 * with the date they were retired (FIX-SUP-007 history), as `listTradesWithSkills` answers, and the
 * four governed commands on them. Every route here needs `trade.manage`, so the page gate is the
 * whole permission check on the client; the server decides each command.
 */

function OutcomeView({
  outcome,
  reads,
}: {
  readonly outcome: Outcome;
  readonly reads: ScreenReads;
}) {
  return (
    <OutcomeNotice outcome={outcome} reads={reads} copyOf={(refusal) => tradeCopy(refusal.id)} />
  );
}

function State({
  retiredAt,
  withTrade = false,
}: {
  readonly retiredAt: string | null;
  /** A skill of a retired trade is retired by derivation (contract `retireTrade`; FIX-SUP-007). */
  readonly withTrade?: boolean;
}) {
  const words =
    retiredAt !== null
      ? `Retired on ${dayText(retiredAt)}`
      : withTrade
        ? 'Retired with its trade'
        : undefined;
  return (
    <span className="chip" data-tone={words === undefined ? 'good' : undefined} data-testid="state">
      {words ?? 'Active'}
    </span>
  );
}

function SkillRow({
  context,
  trade,
  skill,
}: {
  readonly context: FormContext | undefined;
  readonly trade: Trade;
  readonly skill: Skill;
}) {
  const tradeRetired = trade.retired_at !== null;
  return (
    <li data-skill={skill.skill_code}>
      <div className="row-text">
        <span className="row-title">{plainName(skill.skill_code)}</span>
      </div>
      <State retiredAt={skill.retired_at} withTrade={tradeRetired} />
      {/* a retired trade's skills are retired with it, so they offer no control */}
      {context === undefined || tradeRetired || skill.retired_at !== null ? null : (
        <div className="row-more">
          <RetireSkillForm context={context} trade={trade} skill={skill} />
        </div>
      )}
    </li>
  );
}

function TradeView({
  context,
  trade,
}: {
  readonly context: FormContext | undefined;
  readonly trade: Trade;
}) {
  const active = trade.retired_at === null;
  return (
    <section
      className="card record"
      aria-labelledby={`trade-${trade.id}`}
      data-trade={trade.trade_code}
    >
      <div className="record-head">
        <div>
          <h2 id={`trade-${trade.id}`}>{plainName(trade.trade_code)}</h2>
        </div>
        <State retiredAt={trade.retired_at} />
      </div>
      {trade.skills.length === 0 ? (
        <p className="help">No skills.</p>
      ) : (
        <ul className="rows" aria-label={`Skills of ${plainName(trade.trade_code)}`}>
          {activeFirst(trade.skills).map((skill) => (
            <SkillRow key={skill.id} context={context} trade={trade} skill={skill} />
          ))}
        </ul>
      )}
      <Codes
        items={[
          { name: plainName(trade.trade_code), code: trade.trade_code },
          ...trade.skills.map((skill) => ({
            name: plainName(skill.skill_code),
            code: skill.skill_code,
          })),
        ]}
      />
      {context === undefined || !active ? null : (
        <Changes label={`Change ${plainName(trade.trade_code)}`}>
          <CreateSkillForm key={`s${trade.id}`} context={context} trade={trade} />
          <RetireTradeForm key={`r${trade.id}`} context={context} trade={trade} />
        </Changes>
      )}
    </section>
  );
}

/** Those still in use first, each part in the server's order. */
export const activeFirst = <T extends { readonly retired_at: string | null }>(
  items: readonly T[],
): readonly T[] => [
  ...items.filter((item) => item.retired_at === null),
  ...items.filter((item) => item.retired_at !== null),
];

export function TradesScreen() {
  const deps = useCommandDeps();
  const shell = useShell();
  const { reporter } = useServices();
  const { state, refresh, reading } = useTrades();
  const [outcome, setOutcome] = useState<Outcome | undefined>(undefined);
  const [blocked, setBlocked] = useState<TradeRefusal | undefined>(undefined);

  useEffect(() => {
    reporter.report({ kind: 'funnel', name: 'trades_opened', route: '/manage/trades' });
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

  // mutation controls are not rendered at all while actions are not allowed (specification section 11)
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

  return (
    <>
      <ScreenHead
        title="Trades and skills"
        lead="The kinds of work the service knows, and the skills under each."
        guard="A trade or skill is a code. Once created it can only be retired, never renamed or deleted."
        again={{ what: 'the trades', onClick: refresh, reading, failed: listRefusal !== undefined }}
        aboutTitle="How codes work"
        about={
          <p data-testid="codes-only">
            No list of trades and skills is decided yet, so none is offered here: a code is typed
            exactly.
          </p>
        }
      />
      {outcome === undefined ? null : (
        <OutcomeView
          outcome={outcome}
          reads={{ failed: listRefusal !== undefined, running: reading }}
        />
      )}
      {state.phase === 'ready' && state.stale !== undefined ? (
        <RefusalNotice
          id={state.stale.id}
          copy={{
            title: 'The trades could not be read again',
            body: 'What is shown may be out of date, so changes are switched off until a read succeeds.',
          }}
          reference={state.stale.reference}
        />
      ) : null}
      {state.phase === 'loading' ? <Reading>Reading the trades.</Reading> : null}
      {state.phase === 'failed' ? (
        <RefusalNotice
          id={state.refusal.id}
          copy={tradeCopy(state.refusal.id)}
          reference={state.refusal.reference}
        />
      ) : null}
      {state.phase === 'ready' && state.data.trades.length === 0 ? (
        <Empty icon="tools" title="No trades yet." />
      ) : null}
      {state.phase === 'ready'
        ? activeFirst(state.data.trades).map((trade) => (
            <TradeView key={trade.id} context={context} trade={trade} />
          ))
        : null}
      {context === undefined || state.phase !== 'ready' ? null : (
        <Changes label="Add a trade">
          <CreateTradeForm context={context} />
        </Changes>
      )}
    </>
  );
}
