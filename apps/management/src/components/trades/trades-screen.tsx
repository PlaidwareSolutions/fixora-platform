'use client';

import { StateView } from '@fixora/staff-shell';
import { useEffect, useState } from 'react';

import { useServices } from '../../lib/app-context';
import { useCommandDeps } from '../../lib/commands/use-command-deps';
import { useReadWhenActionsReturn } from '../../lib/commands/use-screen-read';
import { type TradeRefusal, tradeCopy } from '../../lib/trades/refusals';
import { type Skill, type Trade, useTrades } from '../../lib/trades/use-trades';
import { useShell } from '../../lib/shell-context';
import { NotForRealData } from '../common/not-for-real-data';
import { RefusalNotice } from '../common/refusal-notice';
import {
  CreateSkillForm,
  CreateTradeForm,
  type FormContext,
  type Outcome,
  RetireSkillForm,
  RetireTradeForm,
} from './trade-forms';

/**
 * `/manage/trades` (FIX-MGMT-003): every trade in code order with its skills, retired ones included
 * with the date they were retired (FIX-SUP-007 history), as `listTradesWithSkills` answers, and the
 * four governed commands on them. Every route here needs `trade.manage`, so the page gate is the
 * whole permission check on the client; the server decides each command.
 */

const retiredOn = (at: string): string => at.slice(0, 10);

function OutcomeView({ outcome }: { readonly outcome: Outcome }) {
  if (outcome.kind === 'refused') {
    return (
      <RefusalNotice
        id={outcome.refusal.id}
        copy={tradeCopy(outcome.refusal.id)}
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

function State({
  retiredAt,
  withTrade = false,
}: {
  readonly retiredAt: string | null;
  /** A skill of a retired trade is retired by derivation (contract `retireTrade`; FIX-SUP-007). */
  readonly withTrade?: boolean;
}) {
  if (retiredAt !== null) return <span data-testid="state">Retired on {retiredOn(retiredAt)}</span>;
  if (withTrade) return <span data-testid="state">Retired with its trade</span>;
  return <span data-testid="state">Active</span>;
}

function SkillRow({
  skill,
  tradeRetired,
}: {
  readonly skill: Skill;
  readonly tradeRetired: boolean;
}) {
  return (
    <tr data-skill={skill.skill_code}>
      <td>
        <code>{skill.skill_code}</code>
      </td>
      <td>
        <State retiredAt={skill.retired_at} withTrade={tradeRetired} />
      </td>
    </tr>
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
    <section className="market" aria-labelledby={`trade-${trade.id}`} data-trade={trade.trade_code}>
      <h2 id={`trade-${trade.id}`}>
        Trade: <code>{trade.trade_code}</code>
      </h2>
      <p>
        State: <State retiredAt={trade.retired_at} />
      </p>
      {trade.skills.length === 0 ? (
        <p>No skills.</p>
      ) : (
        <table>
          <caption>Skills of {trade.trade_code}</caption>
          <thead>
            <tr>
              <th scope="col">Skill code</th>
              <th scope="col">State</th>
            </tr>
          </thead>
          <tbody>
            {trade.skills.map((skill) => (
              <SkillRow key={skill.id} skill={skill} tradeRetired={!active} />
            ))}
          </tbody>
        </table>
      )}
      {/* a retired trade's skills are retired with it, so it offers no control */}
      {context === undefined || !active ? null : (
        <>
          <CreateSkillForm key={`s${trade.id}`} context={context} trade={trade} />
          <RetireTradeForm key={`r${trade.id}`} context={context} trade={trade} />
          {trade.skills
            .filter((skill) => skill.retired_at === null)
            .map((skill) => (
              <RetireSkillForm key={skill.id} context={context} trade={trade} skill={skill} />
            ))}
        </>
      )}
    </section>
  );
}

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
      <h1>Trades and skills</h1>
      <NotForRealData />
      <p className="notice" data-testid="codes-only">
        Trades and skills are codes. No list is decided yet, so none is offered here: a code is
        typed exactly, and once created it can only be retired, never renamed or deleted.
      </p>
      <p>
        <button type="button" onClick={refresh} disabled={reading}>
          Read the trades again
        </button>
      </p>
      {outcome === undefined ? null : <OutcomeView outcome={outcome} />}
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
      {state.phase === 'loading' ? <p role="status">Reading the trades.</p> : null}
      {state.phase === 'failed' ? (
        <RefusalNotice
          id={state.refusal.id}
          copy={tradeCopy(state.refusal.id)}
          reference={state.refusal.reference}
        />
      ) : null}
      {context === undefined || state.phase !== 'ready' ? null : (
        <CreateTradeForm context={context} />
      )}
      {state.phase === 'ready' && state.data.trades.length === 0 ? <p>No trades yet.</p> : null}
      {state.phase === 'ready'
        ? state.data.trades.map((trade) => (
            <TradeView key={trade.id} context={context} trade={trade} />
          ))
        : null}
    </>
  );
}
