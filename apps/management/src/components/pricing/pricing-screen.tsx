'use client';

import { StateView } from '@fixora/staff-shell';
import { type ReactNode, useEffect, useMemo, useRef, useState } from 'react';

import {
  GEOGRAPHY_READ_PERMISSION,
  POLICY_VERSION_CREATE_PERMISSION,
  holds,
} from '../../lib/access';
import { useServices } from '../../lib/app-context';
import { useCommandDeps } from '../../lib/commands/use-command-deps';
import { useDraft } from '../../lib/commands/use-draft';
import { useReadWhenActionsReturn } from '../../lib/commands/use-screen-read';
import { type LifecycleStep, STEP_PERMISSION } from '../../lib/policies/lifecycle';
import { readVersion } from '../../lib/policies/policies-api';
import type { PolicyRefusal } from '../../lib/policies/refusals';
import { useVersionClock } from '../../lib/policies/use-version-clock';
import { instantText } from '../../lib/policies/window';
import {
  PLACEHOLDER_MARK,
  type NextStep,
  type PriceRow,
  type PricedVersion,
  priceView,
  rowsOf,
} from '../../lib/pricing/price-list';
import { priceCopy, priceRefusalCopy } from '../../lib/pricing/price-refusals';
import { usePriceList } from '../../lib/pricing/use-price-list';
import { useShell } from '../../lib/shell-context';
import { type OnePanel, useOpen } from '../../lib/use-open';
import type { FormContext, Outcome } from '../common/command';
import { OutcomeNotice } from '../common/outcome';
import { RefusalNotice } from '../common/refusal-notice';
import { Changes, Empty, Reading, ScreenHead, TableWrap } from '../common/screen';
import {
  Price,
  PriceStepForm,
  RUNNING_JOBS,
  SET_PANEL_ID,
  SetPriceForm,
  fillPrice,
  stepPanelId,
} from './price-forms';

/**
 * `/manage/pricing` (FIX-MGMT-008): the lowest price of a job for each trade and place, in dollars, in
 * one table, with the one next step of each row. The amounts are versions of one policy, so every
 * change is a new version that a second person approves; the policy's own page shows the same versions
 * in full. Every amount entered here is an example (OD-W9-19): Production refuses it.
 */

const NO_VERSIONS: readonly PricedVersion[] = Object.freeze([]);

/** The command behind each next step; `set` is the form, `wait` is nobody's turn. */
const STEP_OF: Readonly<Partial<Record<NextStep, LifecycleStep>>> = Object.freeze({
  ready: 'validate',
  approve: 'approve',
  start: 'activate',
});

const WAITING_WORDS: Readonly<Record<string, string>> = Object.freeze({
  DRAFT: 'Draft',
  VALIDATED: 'Waits for approval',
  APPROVED: 'Approved, not in use yet',
});

function stepLabel(row: PriceRow): string {
  switch (row.next) {
    case 'ready':
      return 'Make ready for approval';
    case 'approve':
      return 'Approve';
    case 'start':
      return 'Start using it';
    case 'wait':
      return 'See the coming price';
    case 'set':
      return row.current === undefined ? 'Set a price' : 'Change the price';
  }
}

const permissionOf = (next: NextStep): string | undefined => {
  if (next === 'set') return POLICY_VERSION_CREATE_PERMISSION;
  const step = STEP_OF[next];
  return step === undefined ? undefined : STEP_PERMISSION[step];
};

/** The panel a next step opens, and the version it is about. */
function panelOf(row: PriceRow): string | undefined {
  const step = STEP_OF[row.next];
  const [version] = row.pending;
  if (step !== undefined && version !== undefined) return stepPanelId(step, version);
  return row.next === 'set' ? SET_PANEL_ID : undefined;
}

function PriceTable({
  rows,
  permissions,
  disabled,
  chosen,
  onChoose,
}: {
  readonly rows: readonly PriceRow[];
  readonly permissions: readonly string[] | undefined;
  readonly disabled: boolean;
  readonly chosen: string;
  readonly onChoose: (row: PriceRow) => void;
}) {
  return (
    <TableWrap stack label="Lowest job prices">
      <table data-testid="price-list">
        <caption>The lowest price of a job, by trade and place</caption>
        <thead>
          <tr>
            <th scope="col">Trade</th>
            <th scope="col">Where</th>
            <th scope="col">Lowest price now</th>
            <th scope="col">New price</th>
            <th scope="col">Next step</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => {
            const [waiting] = row.pending;
            const needed = permissionOf(row.next);
            return (
              <tr key={row.key} data-row={row.key} data-next={row.next}>
                <th scope="row">{row.trade}</th>
                <td data-label="Where">{row.place}</td>
                <td data-label="Lowest price now">
                  {row.current !== undefined ? (
                    <Price version={row.current} />
                  ) : row.wider !== undefined ? (
                    <>
                      <Price version={row.wider.version} />, from {row.wider.from}
                    </>
                  ) : (
                    'No lowest price'
                  )}
                </td>
                <td data-label="New price">
                  {waiting !== undefined ? (
                    <>
                      <Price version={waiting} />
                      <br />
                      {WAITING_WORDS[waiting.state]}
                    </>
                  ) : row.upcoming !== undefined ? (
                    <>
                      <Price version={row.upcoming} />
                      <br />
                      Starts {instantText(row.upcoming.effective_from)}
                    </>
                  ) : (
                    'None'
                  )}
                </td>
                <td data-label="Next step">
                  {needed !== undefined && !holds(permissions, needed) ? (
                    'Waits for an administrator who may do this'
                  ) : (
                    <button
                      type="button"
                      className={
                        row.next === 'set' || row.next === 'wait' ? 'secondary small' : 'small'
                      }
                      disabled={disabled}
                      aria-expanded={row.key === chosen}
                      onClick={() => {
                        onChoose(row);
                      }}
                    >
                      {stepLabel(row)}
                      <span className="unseen">
                        : {row.trade}, {row.place}
                      </span>
                    </button>
                  )}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </TableWrap>
  );
}

/** One price used before: its amount is read when the list is opened. */
function EarlierPrice({
  version,
  onUse,
}: {
  readonly version: PricedVersion;
  /** Absent when no new price may be entered. */
  readonly onUse?: ((typed: string) => void) | undefined;
}) {
  const deps = useCommandDeps();
  const id = version.policy_version_id;
  const [answer, setAnswer] = useState<Awaited<ReturnType<typeof readVersion>> | undefined>(
    undefined,
  );
  useEffect(() => {
    if (deps === undefined) return;
    let live = true;
    void readVersion(deps, id).then((result) => {
      if (live) setAnswer(result);
    });
    return () => {
      live = false;
    };
  }, [deps, id]);
  const view = answer?.ok === true ? priceView(answer.data.values) : undefined;
  return (
    <li data-earlier={version.policy_version}>
      <div className="row-text">
        <span className="row-title">
          {answer === undefined
            ? 'Reading the amount.'
            : view === undefined
              ? 'The amount could not be read. Refresh to try again.'
              : `${view.text}${view.placeholder ? ` ${PLACEHOLDER_MARK}` : ''}`}
        </span>
        <span className="row-note">
          {version.effective_from !== null && version.effective_from === version.effective_to
            ? 'Never in use'
            : `In use from ${instantText(version.effective_from)} to ${instantText(version.effective_to ?? version.retired_at)}`}
        </span>
      </div>
      {view?.typed === undefined || onUse === undefined ? null : (
        <button
          type="button"
          className="secondary small"
          onClick={() => {
            if (view.typed !== undefined) onUse(view.typed);
          }}
        >
          Use {view.text} again
        </button>
      )}
    </li>
  );
}

function EarlierPrices({
  row,
  onUse,
}: {
  readonly row: PriceRow;
  readonly onUse?: ((typed: string) => void) | undefined;
}) {
  const { open, onToggle } = useOpen(`earlier:${row.key}`);
  if (row.earlier.length === 0) return null;
  return (
    <details className="more" data-testid="earlier-prices" open={open} onToggle={onToggle}>
      <summary>Earlier prices</summary>
      <p>Going back to one enters it as a new price, which has to be approved again.</p>
      {open ? (
        <ul className="rows">
          {row.earlier.map((version) => (
            <EarlierPrice key={version.policy_version_id} version={version} onUse={onUse} />
          ))}
        </ul>
      ) : null}
    </details>
  );
}

/** Everything that can be done to one row: its next step first and open, the rest one line each. */
function RowChanges({
  row,
  context,
  versions,
  markets,
  permissions,
  onCreated,
  focusFirst,
  one,
}: {
  readonly row: PriceRow;
  readonly context: FormContext<PolicyRefusal>;
  readonly versions: readonly PricedVersion[];
  readonly markets: Parameters<typeof SetPriceForm>[0]['markets'];
  readonly permissions: readonly string[] | undefined;
  readonly onCreated: (key: string) => void;
  /** The person has just pressed the row's button: its part of the page takes focus. */
  readonly focusFirst: boolean;
  readonly one: OnePanel;
}) {
  const { drafts } = useServices();
  const heading = useRef<HTMLHeadingElement>(null);
  // each fill from an earlier price mounts the form again, so it reads what was written
  const [filled, setFilled] = useState(0);
  useEffect(() => {
    if (filled > 0) document.getElementById(`${SET_PANEL_ID}-amount`)?.focus();
  }, [filled]);
  useEffect(() => {
    if (focusFirst) heading.current?.focus();
  }, [focusFirst]);
  const step = (name: LifecycleStep, version: PricedVersion): ReactNode =>
    holds(permissions, STEP_PERMISSION[name]) ? (
      <PriceStepForm
        key={stepPanelId(name, version)}
        one={one}
        step={name}
        context={context}
        row={row}
        version={version}
        versions={versions}
      />
    ) : null;
  const first = STEP_OF[row.next];
  const [newest] = row.pending;
  const firstId =
    first === undefined || newest === undefined ? undefined : stepPanelId(first, newest);
  // a next step opens when it becomes the next one, and when the row is shown with nothing open: it
  // is the one step the person is here for; what somebody has open when the screen returns stays
  const offered = useRef<string | undefined>(one.open === '' ? undefined : firstId);
  const { choose } = one;
  useEffect(() => {
    if (firstId !== undefined && offered.current !== firstId) choose(firstId);
    offered.current = firstId;
  }, [firstId, choose]);
  const inUse = [row.current, row.upcoming].filter((one) => one !== undefined);
  const mayCreate = holds(permissions, POLICY_VERSION_CREATE_PERMISSION);
  return (
    <section aria-labelledby="price-row-heading" data-testid="price-row">
      <div className="section-title">
        <h2 id="price-row-heading" ref={heading} tabIndex={-1}>
          {row.trade}, {row.place}
        </h2>
      </div>
      <Changes label={`Changes to the lowest price of ${row.trade}, ${row.place}`}>
        {first === undefined || newest === undefined ? null : step(first, newest)}
        {mayCreate ? (
          <SetPriceForm
            key={`set-${String(filled)}`}
            one={one}
            context={context}
            row={row}
            markets={markets}
            onCreated={onCreated}
          />
        ) : null}
        {row.pending.map((version) => step('abandon', version))}
        {inUse.map((version) => step('retire', version))}
      </Changes>
      <EarlierPrices
        row={row}
        onUse={
          mayCreate
            ? (typed) => {
                fillPrice(drafts, row, typed);
                choose(SET_PANEL_ID);
                setFilled((n) => n + 1);
              }
            : undefined
        }
      />
    </section>
  );
}

export function PricingScreen() {
  const deps = useCommandDeps();
  const shell = useShell();
  const { reporter } = useServices();
  const { state, refresh, reading } = usePriceList(
    holds(shell.permissions, GEOGRAPHY_READ_PERMISSION),
  );
  const versions = state.phase === 'ready' ? state.data.versions : NO_VERSIONS;
  const now = useVersionClock(versions);
  const [chosen, setChosen] = useDraft('pricing:row');
  const [panel, setPanel] = useDraft('pricing:panel');
  const one = useMemo((): OnePanel => ({ open: panel, choose: setPanel }), [panel, setPanel]);
  // each press mounts the row's changes again, so the panel it is for is open and in view
  const [presses, setPresses] = useState(0);
  const [outcome, setOutcome] = useState<Outcome<PolicyRefusal> | undefined>(undefined);
  const [blocked, setBlocked] = useState<PolicyRefusal | undefined>(undefined);
  const rows = useMemo(
    () =>
      state.phase === 'ready'
        ? rowsOf(state.data.versions, state.data.trades, state.data.places, now)
        : [],
    [state, now],
  );

  useEffect(() => {
    reporter.report({ kind: 'funnel', name: 'price_list_opened', route: '/manage/pricing' });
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

  const context: FormContext<PolicyRefusal> | undefined =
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
  const row = rows.find((one) => one.key === chosen);

  return (
    <>
      <ScreenHead
        title="Lowest job prices"
        lead="The least a technician may charge for a job. A lower price is refused, and the technician sees the lowest one."
        guard={`These are example amounts for testing ${PLACEHOLDER_MARK}. Nobody has approved a real price yet, and the live service does not accept these.`}
        again={{ what: 'the prices', onClick: refresh, reading }}
        aboutTitle="How a price changes"
        about={
          <>
            <p>
              Somebody enters a new price and makes it ready. A second administrator approves it.
              Then it is started. Until that moment the old price counts.
            </p>
            <p>
              When a job fits more than one row, the price for its own trade and place counts before
              a wider one. {RUNNING_JOBS}
            </p>
          </>
        }
      />
      {outcome === undefined ? null : (
        <OutcomeNotice
          outcome={outcome}
          copyOf={priceRefusalCopy}
          reads={{ failed: listRefusal !== undefined, running: reading }}
        />
      )}
      {state.phase === 'loading' ? <Reading>Reading the prices.</Reading> : null}
      {state.phase === 'failed' ? (
        <RefusalNotice
          id={state.refusal.id}
          copy={priceCopy(state.refusal.id)}
          reference={state.refusal.reference}
        />
      ) : null}
      {state.phase === 'ready' && state.stale !== undefined ? (
        <RefusalNotice
          id={state.stale.id}
          copy={{
            title: 'The prices could not be read again',
            body: 'What is shown may be out of date, so changes are switched off until a read succeeds.',
          }}
          reference={state.stale.reference}
        />
      ) : null}
      {state.phase === 'ready' && state.stale === undefined && state.data.marketsUnread ? (
        <p className="notice" role="status" data-testid="places-unread">
          The names of the places could not be read just now. The prices themselves are up to date.
          Refresh to try again.
        </p>
      ) : null}
      {state.phase === 'ready' && rows.length === 0 ? (
        <Empty icon="wallet" title="No trades yet.">
          Add a trade first. Its lowest price is set here.
        </Empty>
      ) : null}
      {rows.length === 0 ? null : (
        <PriceTable
          rows={rows}
          permissions={shell.permissions}
          disabled={context === undefined}
          chosen={chosen}
          onChoose={(next) => {
            setPanel(panelOf(next) ?? '');
            setOutcome(undefined);
            setChosen(next.key);
            setPresses((n) => n + 1);
          }}
        />
      )}
      {row === undefined || context === undefined || state.phase !== 'ready' ? null : (
        <RowChanges
          key={`${row.key} ${String(presses)}`}
          focusFirst={presses > 0}
          row={row}
          context={context}
          versions={versions}
          markets={state.data.markets}
          permissions={shell.permissions}
          one={one}
          onCreated={(key) => {
            setPanel('');
            setChosen(key);
          }}
        />
      )}
    </>
  );
}
