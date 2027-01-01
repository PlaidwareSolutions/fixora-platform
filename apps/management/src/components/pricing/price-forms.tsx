'use client';

import { ownZone, twiceText } from '@fixora/staff-shell';
import type { PolicyVersionResponse, RetiredPolicyVersionResponse } from '@fixora/api-client';
import { type ReactNode, useState } from 'react';

import type { ActionReportNames } from '../../lib/commands/use-action';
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
  reasonProblem,
  supersededBy,
} from '../../lib/policies/lifecycle';
import {
  POLICIES_SCOPE,
  type PoliciesResult,
  createVersion,
} from '../../lib/policies/policies-api';
import type { PolicyRefusal } from '../../lib/policies/refusals';
import type { ScopeNode } from '../../lib/policies/scope';
import { instantText, windowOf } from '../../lib/policies/window';
import {
  PLACEHOLDER_MARK,
  PRICE_POLICY,
  type PriceRow,
  type PricedVersion,
  parseAmount,
  priceValues,
  priceView,
  rowKey,
} from '../../lib/pricing/price-list';
import { placeProblem } from '../../lib/pricing/price-refusals';
import type { OnePanel } from '../../lib/use-open';
import { Command, type FormContext, type Outcome, applied } from '../common/command';
import { ReasonField, reasonKey } from '../policies/lifecycle-forms';

/**
 * The changes of one row of the price list (FIX-MGMT-008), in plain words over the policy commands of
 * FIX-MGMT-004 and 005: a new price is a new draft version, which is made ready, approved by another
 * person and started; going back is a new version too. No price is ever changed in place.
 */

const REPORTS: ActionReportNames = Object.freeze({
  ok: 'price_list_changed',
  failed: 'price_list_action',
  route: '/manage/pricing',
});

type Context = FormContext<PolicyRefusal>;

/** The panel of one step, so the page can open the one a person came for. */
export const stepPanelId = (step: LifecycleStep, version: PricedVersion): string =>
  `price-${step}-${version.policy_version_id}`;
export const SET_PANEL_ID = 'price-set';

/** A price as every sentence here says it: the dollars, and that they are an example. */
export function Price({ version }: { readonly version: PricedVersion }): ReactNode {
  if (version.values === undefined) return 'an amount not read here';
  const { text, placeholder } = priceView(version.values);
  return (
    <>
      <strong>{text}</strong>
      {placeholder ? <small> {PLACEHOLDER_MARK}</small> : null}
    </>
  );
}

/** What a new lowest price does to jobs that already run: said wherever one starts. */
export const RUNNING_JOBS =
  'A price a customer already agreed to does not change, and nobody is charged. But if the work on a running job changes later, the new price of that job must also be at least this lowest price.';

type Answer = PolicyVersionResponse | RetiredPolicyVersionResponse;

interface StepWords {
  readonly title: string;
  readonly reportAs: string;
  readonly operation:
    | 'validatePolicyVersion'
    | 'approvePolicyVersion'
    | 'activatePolicyVersion'
    | 'retirePolicyVersion';
  readonly statement: ReactNode;
  readonly send: (reason: string) => Promise<PoliciesResult<Answer>>;
  readonly done: string;
  readonly next: string;
  readonly blockedBy?: string | undefined;
}

function wordsFor(
  step: LifecycleStep,
  { deps }: Context,
  row: PriceRow,
  version: PricedVersion,
  versions: readonly PricedVersion[],
): StepWords {
  const id = version.policy_version_id;
  const expected = version.version;
  const price = <Price version={version} />;
  const where = (
    <>
      {row.trade}, {row.place}
    </>
  );
  switch (step) {
    case 'validate':
      return {
        title: 'Make ready for approval',
        reportAs: 'validate_policy_version',
        operation: 'validatePolicyVersion',
        statement: (
          <p>
            {where}: {price}. Fixora checks the amount and locks it, so it cannot be changed any
            more. It is not in use yet. Nobody is told by itself: ask another administrator to open
            this page and approve it.
          </p>
        ),
        send: () => validateVersion(deps, id, expected),
        done: 'The price is ready for approval',
        next: 'Next, another administrator opens this page and approves it.',
      };
    case 'approve':
      return {
        title: 'Approve this price',
        reportAs: 'approve_policy_version',
        operation: 'approvePolicyVersion',
        statement: (
          <p>
            {where}: {price}. Whoever entered this price cannot approve it; a second administrator
            has to. It is not in use until somebody starts it.
          </p>
        ),
        send: (reason) => approveVersion(deps, id, expected, reason),
        done: 'The price was approved',
        next: 'It is not in use yet. Next, start using it.',
      };
    case 'activate': {
      const start = activationStart(version);
      const { replaced, conflicts } = supersededBy(version, versions);
      const from = instantText(start.from, 'the moment you confirm');
      return {
        title: 'Start using this price',
        reportAs: 'activate_policy_version',
        operation: 'activatePolicyVersion',
        blockedBy:
          start.backDated || start.endNotAfterStart
            ? 'The time this price was to start has passed, so it cannot be started any more. Throw it away and enter the price again.'
            : undefined,
        statement: (
          <>
            <p>
              {where}: {price} from {from}. A technician who gives a lower price is refused and told
              the lowest one.
            </p>
            {replaced[0] === undefined ? null : (
              <p data-testid={`${stepPanelId(step, version)}-replaces`}>
                It takes the place of <Price version={replaced[0]} />.
              </p>
            )}
            {conflicts.length === 0 ? null : (
              <p className="notice">
                Another price for the same trade and place covers part of this time, so Fixora will
                refuse. Stop using that one first.
              </p>
            )}
            <p data-testid={`${stepPanelId(step, version)}-running-jobs`}>{RUNNING_JOBS}</p>
          </>
        ),
        send: (reason) => activateVersion(deps, id, expected, reason),
        done: start.from === null ? 'The price is in use' : 'The price will start by itself',
        next:
          start.from === null
            ? 'Technicians cannot give a lower price from now on.'
            : `It starts at ${from}.`,
      };
    }
    case 'retire':
      return {
        title: version === row.upcoming ? 'Cancel the coming price' : 'Stop using this price',
        reportAs: 'retire_policy_version',
        operation: 'retirePolicyVersion',
        statement: (
          <p>
            {where}: {price} stops{' '}
            {version === row.upcoming ? 'before it begins' : 'from the moment you confirm'}.{' '}
            {row.wider === undefined ? (
              'These jobs then have no lowest price.'
            ) : (
              <>
                The price for {row.wider.from} then counts: <Price version={row.wider.version} />.
              </>
            )}{' '}
            A price a customer already agreed to does not change. To use the amount again, it has to
            be entered and approved again.
          </p>
        ),
        send: (reason) => retireVersion(deps, id, expected, reason),
        done: 'The price is no longer in use',
        next: '',
      };
    case 'abandon':
      return {
        title: 'Throw this price away',
        reportAs: 'abandon_policy_version',
        operation: 'retirePolicyVersion',
        statement: (
          <p>
            {where}: {price} was never in use and never will be. Prices in use do not change.
          </p>
        ),
        send: (reason) => retireVersion(deps, id, expected, reason),
        done: 'The price was thrown away',
        next: 'Nothing in use changed.',
      };
  }
}

export function PriceStepForm({
  one,
  step,
  context,
  row,
  version,
  versions,
}: {
  readonly one: OnePanel;
  readonly step: LifecycleStep;
  readonly context: Context;
  readonly row: PriceRow;
  readonly version: PricedVersion;
  readonly versions: readonly PricedVersion[];
}) {
  const id = stepPanelId(step, version);
  const words = wordsFor(step, context, row, version, versions);
  const [reason, setReason, resetReason] = useDraft(reasonKey(step, version.policy_version_id));
  const needsReason = step !== 'validate';
  return (
    <Command<Answer, PolicyRefusal>
      context={context}
      reports={REPORTS}
      id={id}
      reportAs={words.reportAs}
      title={words.title}
      level={3}
      one={one}
      operation={words.operation}
      reason={needsReason ? reason : null}
      statement={words.statement}
      valid={!needsReason || reasonProblem(reason) === undefined}
      blockedBy={words.blockedBy}
      send={() => words.send(reason)}
      done={(_, replayed) => {
        resetReason();
        return {
          title: words.done,
          detail: `${row.trade}, ${row.place}. ${words.next}${applied(replayed)}`,
        };
      }}
    >
      {words.blockedBy === undefined ? null : (
        <p className="notice" data-testid={`${id}-blocked`}>
          {words.blockedBy}
        </p>
      )}
      <p>
        <Price version={version} />
      </p>
      {needsReason ? (
        <ReasonField
          id={`${id}-reason-input`}
          label="Why? (kept in the history)"
          value={reason}
          onChange={setReason}
        />
      ) : null}
    </Command>
  );
}

const setKey = (row: PriceRow, field: string): string =>
  `${POLICIES_SCOPE}:price:${row.key}:${field}`;

/** Fills the form of a row from a price used before; written before the form mounts again. */
export function fillPrice(
  drafts: { readonly set: (key: string, value: string) => void },
  row: PriceRow,
  typed: string,
): void {
  drafts.set(setKey(row, 'amount'), typed);
  drafts.set(setKey(row, 'again'), 'yes');
}

const SAME_PLACE = 'same';
const EVERYWHERE = 'everywhere';

/** Enter a price for the trade of a row: here, everywhere or in one market. */
export function SetPriceForm({
  one,
  context,
  row,
  markets,
  onCreated,
}: {
  readonly one: OnePanel;
  readonly context: Context;
  readonly row: PriceRow;
  readonly markets: readonly { readonly id: string; readonly label: string }[] | undefined;
  /** The row the new price is in. */
  readonly onCreated: (key: string) => void;
}) {
  const id = SET_PANEL_ID;
  const [typed, setTyped, resetTyped] = useDraft(setKey(row, 'amount'));
  const [again, , resetAgain] = useDraft(setKey(row, 'again'));
  const [place, setPlace, resetPlace] = useDraft(setKey(row, 'place'), SAME_PLACE);
  const [from, setFrom, resetFrom] = useDraft(setKey(row, 'from'));
  const [refused, setRefused] = useState<PolicyRefusal | undefined>(undefined);
  const amount = parseAmount(typed);
  const start = windowOf({ from, to: '' });
  const problem = amount.ok || typed === '' ? undefined : amount.problem;
  const { trade } = row.node;
  const forTrade = trade === undefined ? {} : { trade };
  const node: ScopeNode =
    place === SAME_PLACE
      ? row.node
      : place === EVERYWHERE
        ? forTrade
        : { market: place, ...forTrade };
  const placeWords =
    place === SAME_PLACE
      ? row.place
      : place === EVERYWHERE
        ? 'Everywhere'
        : (markets?.find((market) => market.id === place)?.label ?? 'The market you chose');
  const others = (markets ?? []).filter((market) => market.id !== row.node.market);
  const placeRefused =
    refused?.id === 'scope_invalid' ? placeProblem(refused.scopeReason) : undefined;
  const local: Context = {
    ...context,
    onOutcome: (outcome: Outcome<PolicyRefusal>) => {
      setRefused(outcome.kind === 'refused' ? outcome.refusal : undefined);
      context.onOutcome(outcome);
    },
  };
  return (
    <Command<PolicyVersionResponse, PolicyRefusal>
      context={local}
      reports={REPORTS}
      id={id}
      reportAs="create_policy_version"
      operation="createPolicyVersion"
      reason={null}
      title={row.current === undefined ? 'Set a lowest price' : 'Change the lowest price'}
      level={3}
      one={one}
      valid={amount.ok && start.ok}
      statement={
        amount.ok && start.ok ? (
          <>
            <p>
              {row.trade}, {placeWords}:{' '}
              <strong data-testid={`${id}-understood`}>{amount.text}</strong>{' '}
              <small>{PLACEHOLDER_MARK}</small>
              {start.from === null ? null : <>, from {instantText(start.from)}</>}.
            </p>
            <p>
              This only saves a draft. Nothing changes for technicians until it is made ready,
              approved by another administrator and started.
            </p>
          </>
        ) : null
      }
      send={() =>
        createVersion(context.deps, PRICE_POLICY, {
          scope: node,
          values: amount.ok ? priceValues(amount) : {},
          effectiveFrom: start.ok ? start.from : null,
          effectiveTo: null,
        })
      }
      done={(_, replayed) => {
        for (const reset of [resetTyped, resetAgain, resetPlace, resetFrom]) reset();
        onCreated(rowKey(node));
        return {
          title: 'The draft was saved',
          detail: `${row.trade}, ${placeWords}: ${amount.ok ? amount.text : ''} ${PLACEHOLDER_MARK}. Next, make it ready for approval.${applied(replayed)}`,
        };
      }}
    >
      {again === '' ? null : (
        <p className="notice" data-testid={`${id}-again`}>
          Filled in from a price used before. It is a new price: it has to be approved again.
        </p>
      )}
      <label htmlFor={`${id}-amount`}>Lowest price in dollars</label>
      <input
        id={`${id}-amount`}
        value={typed}
        inputMode="decimal"
        autoComplete="off"
        aria-invalid={problem === undefined ? undefined : true}
        aria-describedby={problem === undefined ? `${id}-amount-help` : `${id}-amount-problem`}
        onChange={(event) => {
          setTyped(event.target.value);
        }}
      />
      {problem === undefined ? (
        <p className="help" id={`${id}-amount-help`}>
          For example 95 or 95.50. It is saved as an example amount {PLACEHOLDER_MARK}.
        </p>
      ) : (
        <p className="field-error" id={`${id}-amount-problem`}>
          {problem}
        </p>
      )}
      <label htmlFor={`${id}-place`}>Where it counts</label>
      <select
        id={`${id}-place`}
        value={place}
        aria-invalid={placeRefused === undefined ? undefined : true}
        aria-describedby={placeRefused === undefined ? undefined : `${id}-place-problem`}
        onChange={(event) => {
          setPlace(event.target.value);
          setRefused(undefined);
        }}
      >
        <option value={SAME_PLACE}>{row.place}</option>
        {row.place === 'Everywhere' ? null : <option value={EVERYWHERE}>Everywhere</option>}
        {others.map((market) => (
          <option key={market.id} value={market.id}>
            {market.label}
          </option>
        ))}
      </select>
      {placeRefused === undefined ? null : (
        <p className="field-error" id={`${id}-place-problem`}>
          {placeRefused}
        </p>
      )}
      {markets === undefined ? (
        <p className="notice" data-testid="markets-notice">
          The markets could not be read, so none can be chosen here.
        </p>
      ) : null}
      <label htmlFor={`${id}-from`}>Start later (optional)</label>
      <input
        id={`${id}-from`}
        type="datetime-local"
        value={from}
        aria-invalid={start.ok ? undefined : true}
        aria-describedby={start.ok ? `${id}-from-help` : `${id}-from-problem`}
        onChange={(event) => {
          setFrom(event.target.value);
        }}
      />
      {start.ok ? (
        <p className="help" id={`${id}-from-help`}>
          A time of your computer ({ownZone()}). Leave it empty to start when somebody presses
          start.
          {twiceText(from) === undefined ? null : <> {twiceText(from)}</>}
        </p>
      ) : (
        <p className="field-error" id={`${id}-from-problem`}>
          {start.problem}
        </p>
      )}
    </Command>
  );
}
