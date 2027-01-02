'use client';

import type {
  ReconciliationItemListResponse,
  RecoverPayeeAccountResponse,
  UnreadableProviderEventListResponse,
} from '@fixora/api-client';
import { MoreButton, takeFocus } from '@fixora/staff-shell';
import Link from 'next/link';
import { useEffect, useRef, useState } from 'react';

import { OPS_QUEUE_PERMISSION, holdsAny } from '../../lib/access';
import { useServices } from '../../lib/app-context';
import {
  SHOW_MORE,
  UNMATCHED_DISPUTE_CLOSE_EFFECT,
  beforeClosing,
  itemKind,
} from '../../lib/payments/labels';
import {
  companyItem,
  companyOf,
  isAboutCompany,
  isLostCompanyAccount,
} from '../../lib/payments/lost-records';
import { amountText, isNoAmount } from '../../lib/payments/money';
import {
  ACTION_KEY,
  type UnreadableReport,
  isUnmatched,
  unreadableOf,
} from '../../lib/payments/offer';
import {
  closeUnmatchedItem,
  isUuid,
  readUnreadableReports,
  recoverPayeeAccount,
  unmatchedScope,
} from '../../lib/payments/payment-api';
import type { PaymentRefusal } from '../../lib/payments/refusals';
import { useOpenItems, usePaymentCases, usePaymentDeps } from '../../lib/payments/use-payment-data';
import { caseStateLabel } from '../../lib/queues/filters';
import { ShellContext, useShell } from '../../lib/shell-context';
import { CheckedField, NOT_AN_IDENTIFIER } from '../checked-field';
import { QueueNotice } from '../queues/queue-notice';
import { shortRef, when } from '../review/labels';
import { LostRecord } from './lost-record';
import {
  MOVES_NO_MONEY,
  NEEDS_SIGN_IN,
  PaymentCommand,
  type PaymentContext,
  ReasonField,
  useExceptionReport,
  useReason,
} from './payment-forms';
import { useAnswers } from './payment-frame';
import { PaymentNotice } from './payment-notice';
import { SettleOutside } from './settle-outside';
import { useSetupAddresses } from './setup-address';
import { Cell, Empty, Loading, Records, RowHead } from '../blocks';
import { PageHead, RefreshButton } from '../page-head';

/**
 * The payment exceptions (FIX-OPSW-008 D-1): the open items Commerce holds for a person, the cases of
 * the payments queue, and a payment or payout by its identifier. It lists what the server lists, oldest
 * first; no priority or age is worked out. Two kinds of item are handled here, because no payment page
 * has them: a report that matches no payment (G-COM-004-9) and a company's account whose answer from the
 * provider was lost (G-COM-002-11 b).
 */

const paymentHref = (id: string): string => `/ops/payments/${encodeURIComponent(id)}`;
const payoutHref = (id: string): string => `/ops/payments/payouts/${encodeURIComponent(id)}`;

type OpenItem = ReconciliationItemListResponse['items'][number];

const companyHref = (id: string): string => `/ops/credentials/companies/${encodeURIComponent(id)}`;

const labelOf = (item: OpenItem): string =>
  (isAboutCompany(item) ? companyItem(item) : itemKind(item.kind, item.payout_id !== null)).label;

/** The short reference of an item, as its form and the page of a payment write it too. */
function ItemRef({ item }: { readonly item: OpenItem }) {
  return <span className="hint">(item {shortRef(item.id)})</span>;
}

const NO_PAYMENT = 'Tied to no payment.';

const COMPANIES = 'Company accounts that need a person';

/** What to do with an item that names neither a payment nor a payout. */
function withoutPayment(item: OpenItem, mayClose: boolean, mayOnboard: boolean): string {
  const companyId = companyOf(item);
  if (companyId !== undefined && isAboutCompany(item)) {
    const company = `About company ${shortRef(companyId)}, not about a payment.`;
    return mayClose || (mayOnboard && isLostCompanyAccount(item))
      ? `${company} Handle it below, under “${COMPANIES}”.`
      : `${company} Your account can see it, but not handle it.`;
  }
  if (!isUnmatched(item))
    return `${NO_PAYMENT} It cannot be handled here yet: tell the commerce lead.`;
  const tied =
    companyId === undefined
      ? NO_PAYMENT
      : `${NO_PAYMENT} From the account of company ${shortRef(companyId)}.`;
  return mayClose
    ? `${tied} Close it below, under “Reports that match no payment”.`
    : `${tied} Your account can see it, but not close it.`;
}

const LATER_SAYS = {
  CONFIRMED: 'says that it went through',
  DECLINED: 'says that it did not go through',
  UNKNOWN: 'does not say how it ended',
} as const;

/**
 * Which record at the provider an item's report is about, and the reported amount, so staff can find it
 * there (G-COM-004-9). A reference may name the company's account at the provider before the record.
 */
export function ProviderRecord({ item }: { readonly item: OpenItem }) {
  // an API of the version before this one does not send the field
  const record = item.provider_record as OpenItem['provider_record'] | undefined;
  if (record === null || record === undefined) return null;
  const { reference, amount, occurred_at: at, later } = record;
  const cut = reference?.indexOf('/') ?? -1;
  return (
    <span className="hint" data-provider-record={item.id}>
      {reference === null ? (
        'The provider’s report names no record'
      ) : cut < 1 ? (
        <>
          Look up at the provider: <code>{reference}</code>
        </>
      ) : (
        <>
          Look up at the provider: <code>{reference.slice(cut + 1)}</code>, in the company account{' '}
          <code>{reference.slice(0, cut)}</code>
        </>
      )}
      . {amount === null ? 'It names no amount.' : `Reported amount: ${amountText(amount)}.`}{' '}
      Reported for {when(at)}.
      {reference === null
        ? ` Search at the provider by ${amount === null ? 'the time' : 'the amount and the time'}.`
        : ''}
      {later === undefined ? null : (
        <strong data-later-reports={later.count}>
          {' '}
          {later.count === 1 ? 'Another report' : `${String(later.count)} more reports`} about it
          came since. {later.count === 1 ? 'It' : 'The newest one'} {LATER_SAYS[later.outcome]}
          {later.amount === null ? ', and names no amount' : `: ${amountText(later.amount)}`}.
          Reported for {when(later.occurred_at)}.
        </strong>
      )}
    </span>
  );
}

export function ItemTable({
  data,
  mayClose = false,
  mayOnboard = false,
}: {
  readonly data: ReconciliationItemListResponse;
  readonly mayClose?: boolean;
  readonly mayOnboard?: boolean;
}) {
  if (data.items.length === 0)
    return (
      <Empty icon="wallet" testId="open-items-empty">
        No item is open.
      </Empty>
    );
  return (
    <>
      <Records
        label="Open items (list)"
        caption="Oldest first"
        columns={['What happened', 'Opened', 'Difference', 'Where to handle it']}
      >
        {data.items.map((item: OpenItem) => (
          <tr role="row" key={item.id} data-item={item.id}>
            <RowHead>
              {labelOf(item)} <ItemRef item={item} />
            </RowHead>
            <Cell label="Opened">{when(item.detected_at)}</Cell>
            <Cell label="Difference">
              {isNoAmount(item.difference) ? 'None' : amountText(item.difference)}
            </Cell>
            <Cell label="Where to handle it">
              {item.payment_id === null ? null : (
                <Link href={paymentHref(item.payment_id)}>
                  Open payment {shortRef(item.payment_id)}
                </Link>
              )}{' '}
              {item.payout_id === null ? null : (
                <Link href={payoutHref(item.payout_id)}>
                  Open payout {shortRef(item.payout_id)}
                </Link>
              )}
              {item.payment_id === null && item.payout_id === null
                ? withoutPayment(item, mayClose, mayOnboard)
                : null}{' '}
              <ProviderRecord item={item} />
              {item.waits_for_second_person === true ? (
                <span className="hint" data-testid="waits-for-second-person">
                  {' '}
                  A staff member stated how it ended. Another one must confirm it.
                </span>
              ) : null}
            </Cell>
          </tr>
        ))}
      </Records>
      {data.truncated ? (
        <p data-testid="open-items-truncated">
          {typeof data.next_after === 'string'
            ? `The oldest ${String(data.items.length)} are shown, and more are open. Press “${SHOW_MORE}” to see them.`
            : 'More items are open than are shown; the oldest are listed first.'}
        </p>
      ) : null}
    </>
  );
}

/** Which company a report is about: the one Fixora holds that account for, or how to find it out. */
function ReportCompany({ report }: { readonly report: UnreadableReport }) {
  const companyId = report.payee_organization_id;
  return companyId === null ? (
    <>
      . Fixora holds no company for this account; the account’s name at the provider shows which
      company it is.
    </>
  ) : (
    <>
      , of{' '}
      <Link className="in-text" href={companyHref(companyId)}>
        company {shortRef(companyId)}
      </Link>
      .
    </>
  );
}

/**
 * The reports nobody could read, so that a person can find them at the provider (G-COM-006-3). The list
 * shows some of them and says of how many; every one can be read, a page at a time.
 */
export function UnreadableReports({
  context,
  item,
}: {
  readonly context: PaymentContext;
  readonly item: OpenItem;
}) {
  const listed = unreadableOf(item);
  const [read, setRead] = useState<UnreadableProviderEventListResponse>();
  const [busy, setBusy] = useState(false);
  const [refusal, setRefusal] = useState<PaymentRefusal>();
  const count = useRef<HTMLParagraphElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const asked = useRef(false);
  useEffect(() => {
    if (busy || !asked.current) return;
    asked.current = false;
    // The button was off while it read, which takes the focus from it. A keyboard user goes on there,
    // and the page stays at the new reports. Once everything is shown the button is gone, and they go on
    // at the line that says so. A person who went on to something else, such as the reason, stays there.
    if (button.current === null) takeFocus(count.current);
    else takeFocus(button.current, { preventScroll: true });
  }, [busy]);
  const reports = read?.events ?? listed.reports;
  const total = read?.total ?? listed.total;
  if (reports.length === 0) return null;
  const more = (): void => {
    asked.current = true;
    setBusy(true);
    setRefusal(undefined);
    void readUnreadableReports(context.deps, item.id, read?.next_after ?? null).then((answer) => {
      setBusy(false);
      if (!answer.ok) {
        setRefusal(answer.refusal);
        return;
      }
      setRead({ ...answer.data, events: [...(read?.events ?? []), ...answer.data.events] });
    });
  };
  const all = read === undefined ? reports.length >= total : read.next_after === null;
  return (
    <div data-unreadable-reports={item.id} aria-busy={busy}>
      <p role="status" ref={count} tabIndex={-1}>
        {reports.length} of {total} {total === 1 ? 'report' : 'reports'} shown.
      </p>
      <ul className="plain-rows" aria-label="Reports to look up at the provider">
        {reports.map((report) => (
          <li key={report.event_id}>
            <code>{report.event_id}</code>, type <code>{report.event_type}</code>, account{' '}
            <code>{report.provider_account}</code>
            <ReportCompany report={report} />
          </li>
        ))}
      </ul>
      {all ? null : (
        <p>
          <button type="button" className="secondary" ref={button} onClick={more} disabled={busy}>
            {read === undefined ? 'Show every report' : 'Show more reports'}
          </button>
        </p>
      )}
      {refusal === undefined ? null : <PaymentNotice refusal={refusal} />}
    </div>
  );
}

export function CloseUnmatchedForm({
  context,
  item,
}: {
  readonly context: PaymentContext;
  readonly item: OpenItem;
}) {
  const id = `close-${item.id}`;
  const reason = useReason(unmatchedScope(item.id));
  const settled = useExceptionReport();
  const company = isAboutCompany(item);
  const text = company ? companyItem(item) : itemKind(item.kind);
  const before = company ? text.before : beforeClosing(item);
  const what = (
    <>
      <p>
        Item {shortRef(item.id)}. {before} Write in the reason what you looked at and what you
        found.
        {isNoAmount(item.difference) ? '' : ` Amount: ${amountText(item.difference)}.`}
      </p>
      {/* a report that came since is another version of the item: what was read is then dropped */}
      <UnreadableReports key={item.version} context={context} item={item} />
      <p>
        <ProviderRecord item={item} />
      </p>
    </>
  );
  if (item.outside !== undefined) {
    return (
      <SettleOutside
        context={context}
        item={{ ...item, outside: item.outside }}
        scope={unmatchedScope(item.id)}
        label={`${text.label}, opened ${when(item.detected_at)}`}
      >
        {what}
      </SettleOutside>
    );
  }
  return (
    <PaymentCommand
      context={context}
      id={id}
      reportAs="close_item"
      title={`Close the item: ${text.label}, opened ${when(item.detected_at)}`}
      review={`Review and confirm: Close item ${shortRef(item.id)}`}
      statement={`${before} ${text.dispute ? `${UNMATCHED_DISPUTE_CLOSE_EFFECT} ` : ''}This closes the item under your name and cannot be undone. It changes no payment, no payout and nothing at the provider. ${MOVES_NO_MONEY} ${NEEDS_SIGN_IN}`}
      valid={reason.valid}
      send={() => closeUnmatchedItem(context.deps, item.id, item.version, reason.toSend)}
      onOk={() => {
        reason.set('');
        settled();
        return 'The item is closed.';
      }}
    >
      {what}
      <ReasonField id={id} reason={reason} />
    </PaymentCommand>
  );
}

/** One item, folded away unless it was the only one when it came: a later item never folds it. */
function UnmatchedItem({
  item,
  only,
  context,
}: {
  readonly item: OpenItem;
  readonly only: boolean;
  readonly context: PaymentContext;
}) {
  const [open] = useState(only);
  const companyId = companyOf(item);
  return (
    <details className="fold" open={open} data-unmatched={item.id}>
      <summary>
        {itemKind(item.kind).label} (item {shortRef(item.id)}), opened {when(item.detected_at)}
      </summary>
      {companyId === undefined ? null : (
        <p>
          It came from the account of{' '}
          <Link className="in-text" href={companyHref(companyId)}>
            company {shortRef(companyId)}
          </Link>
          . A member of that company cannot close this item.
        </p>
      )}
      {/* a further report is another version of the item: a step opened before it ends */}
      <CloseUnmatchedForm key={item.version} context={context} item={item} />
    </details>
  );
}

/** What can be done about one company's item: settle a lost answer, and close what has ended. */
export function CompanyItem({
  item,
  companyId,
  only,
  context,
  mayOnboard,
  mayClose,
  onRecorded,
  onSettle,
}: {
  readonly item: OpenItem;
  readonly companyId: string;
  readonly only: boolean;
  readonly context: PaymentContext;
  readonly mayOnboard: boolean;
  readonly mayClose: boolean;
  readonly onRecorded: (answer: RecoverPayeeAccountResponse) => string;
  /** Told of a step that may store the account, before its answer: the answer may be lost. */
  readonly onSettle?: () => void;
}) {
  const [open] = useState(only);
  return (
    <details className="fold" open={open} data-company-item={item.id}>
      <summary>
        {companyItem(item).label}: company {shortRef(companyId)} (item {shortRef(item.id)}), opened{' '}
        {when(item.detected_at)}
      </summary>
      <p>
        Company <code>{companyId}</code>.{' '}
        <Link href={companyHref(companyId)}>Open company {shortRef(companyId)}</Link>
      </p>
      {mayOnboard && isLostCompanyAccount(item) ? (
        <LostRecord
          context={context}
          subject="company"
          id={item.id}
          scope={`${unmatchedScope(item.id)}:lost`}
          opened={item.detected_at}
          send={(recovery, reason) => {
            if (recovery.action !== 'LOOK') onSettle?.();
            return recoverPayeeAccount(context.deps, item.id, item.version, recovery, reason);
          }}
          onRecorded={onRecorded}
        />
      ) : null}
      {mayClose ? <CloseUnmatchedForm key={item.version} context={context} item={item} /> : null}
      {mayClose && (mayOnboard || !isLostCompanyAccount(item)) ? null : (
        <p className="hint" data-testid="not-your-action">
          Some actions are not shown: your account cannot use them.
        </p>
      )}
    </details>
  );
}

function OpenById({ noun }: { readonly noun: 'payment' | 'payout' }) {
  const [value, setValue] = useState('');
  const id = value.trim().toLowerCase();
  const valid = isUuid(id);
  return (
    <form
      aria-label={`Open a ${noun} by identifier`}
      onSubmit={(event) => {
        event.preventDefault();
      }}
    >
      <CheckedField
        id={`open-${noun}-id`}
        label={noun === 'payment' ? 'Payment identifier' : 'Payout identifier'}
        value={value}
        invalid={value !== '' && !valid}
        error={NOT_AN_IDENTIFIER}
        onChange={setValue}
      />
      {valid ? (
        <Link
          href={noun === 'payment' ? paymentHref(id) : payoutHref(id)}
          className="button secondary"
          data-testid={`open-${noun}`}
        >
          Open {noun} {shortRef(id)}
        </Link>
      ) : null}
    </form>
  );
}

function Cases({ cases }: { readonly cases: ReturnType<typeof usePaymentCases> }) {
  const { state } = cases;
  return (
    <>
      {state.phase === 'loading' ? <Loading>Reading the cases.</Loading> : null}
      {state.phase === 'failed' ? <QueueNotice refusal={state.refusal} /> : null}
      {state.phase === 'ready' && state.stale !== undefined ? (
        <QueueNotice refusal={state.stale} />
      ) : null}
      {state.phase === 'ready' && (state.data === null || state.data.cases.length === 0) ? (
        <p className="nothing-yet" data-testid="payment-cases-empty">
          No case is open.
        </p>
      ) : null}
      {state.phase === 'ready' && state.data !== null && state.data.cases.length > 0 ? (
        <>
          <ul className="plain-rows" data-testid="payment-cases">
            {state.data.cases.map((c) => (
              <li key={c.id}>
                <Link className="in-text" href={`/ops/cases/${encodeURIComponent(c.id)}`}>
                  Open case {shortRef(c.id)}
                </Link>
                : {caseStateLabel(c.state)}, opened {when(c.opened_at)}.{' '}
                {c.subject_type === 'PAYMENT' ? (
                  <Link href={paymentHref(c.subject_id)}>
                    Open payment {shortRef(c.subject_id)}
                  </Link>
                ) : null}
                {c.subject_type === 'PAYOUT' ? (
                  <Link href={payoutHref(c.subject_id)}>Open payout {shortRef(c.subject_id)}</Link>
                ) : null}
              </li>
            ))}
          </ul>
          {state.data.has_more ? <p>More cases are open than are shown.</p> : null}
        </>
      ) : null}
    </>
  );
}

export function PaymentList() {
  const shell = useShell();
  const { permissions = [] } = shell;
  const queues = holdsAny(permissions, OPS_QUEUE_PERMISSION);
  const items = useOpenItems();
  const cases = usePaymentCases(queues);
  const deps = usePaymentDeps();
  const { codeNeeded, done, notice, handlers } = useAnswers(items.refresh, () => {
    items.refresh();
    cases.refresh();
  });
  const { take, panels } = useSetupAddresses();
  /** The company whose account somebody here settled last. */
  const [settled, setSettled] = useState<string | undefined>(undefined);
  const { reporter } = useServices();

  useEffect(() => {
    reporter.report({ kind: 'funnel', name: 'queue_opened', route: '/ops/payments' });
  }, [reporter]);

  const refusals = [items.state, cases.state].map((state) =>
    state.phase === 'failed' ? state.refusal : state.phase === 'ready' ? state.stale : undefined,
  );
  const code = codeNeeded(...refusals);
  if (code !== undefined) return code;

  const { state } = items;
  const mayClose = permissions.includes(ACTION_KEY.close);
  const mayOnboard = permissions.includes(ACTION_KEY.onboard);
  const companies =
    state.phase === 'ready' && (mayClose || mayOnboard)
      ? state.data.items.flatMap((item) => {
          const companyId = companyOf(item);
          return companyId !== undefined &&
            isAboutCompany(item) &&
            (mayClose || isLostCompanyAccount(item))
            ? [{ item, companyId }]
            : [];
        })
      : [];
  // its item is gone, so the account may be stored and its setup address missing
  const settledCompany =
    state.phase === 'ready' &&
    settled !== undefined &&
    !state.data.items.some((item) => companyOf(item) === settled)
      ? settled
      : undefined;
  const unmatched = state.phase === 'ready' && mayClose ? state.data.items.filter(isUnmatched) : [];
  const readFailed =
    state.phase === 'failed' || (state.phase === 'ready' && state.stale !== undefined);
  const actionsOff = (state.phase === 'ready' && state.stale !== undefined) || items.offline;
  const around = { ...shell, staleLists: actionsOff, readFailed, readingAgain: items.busy };
  return (
    <>
      <PageHead
        title="Payments"
        lead="Test money only. This page lists the payments and payouts that need a person. It moves no money."
      >
        <RefreshButton
          busy={items.busy}
          onRefresh={() => {
            items.refresh();
            cases.refresh();
          }}
        />
      </PageHead>
      {items.offline ? (
        <p className="notice" role="status" data-testid="offline">
          You are offline. The lists are read again when you are back online.
        </p>
      ) : null}
      <section aria-labelledby="open-items-title" data-section="open-items">
        <h2 id="open-items-title">Open items</h2>
        {state.phase === 'loading' ? <Loading>Reading the open items.</Loading> : null}
        {state.phase === 'failed' ? <PaymentNotice refusal={state.refusal} reads="unsaid" /> : null}
        {state.phase === 'ready' ? (
          <>
            {state.stale === undefined ? null : (
              <PaymentNotice refusal={state.stale} reads="unsaid" />
            )}
            <ItemTable data={state.data} mayClose={mayClose} mayOnboard={mayOnboard} />
            {/* an older server says that more are open, and has no next page to ask for */}
            {state.data.truncated && typeof state.data.next_after !== 'string' ? null : (
              <MoreButton
                more={typeof state.data.next_after === 'string'}
                reading={items.busy}
                failed={state.stale !== undefined}
                off={items.offline}
                onMore={items.more}
              >
                {SHOW_MORE}
              </MoreButton>
            )}
          </>
        ) : null}
      </section>
      <div data-section="actions">
        {done}
        <ShellContext.Provider value={around}>{notice}</ShellContext.Provider>
        {panels}
        {settledCompany === undefined ? null : (
          <p data-testid="company-settled">
            If the account is stored but its setup address is missing or was not handed over, make a
            new one on the company’s page. An address shown here goes when you leave this page.{' '}
            <Link href={companyHref(settledCompany)}>Open company {shortRef(settledCompany)}</Link>
          </p>
        )}
        {deps === undefined ? null : (
          <ShellContext.Provider value={around}>
            {companies.length === 0 ? null : (
              <section
                className="card deeds"
                aria-labelledby="companies-title"
                data-section="companies"
              >
                <h2 id="companies-title">{COMPANIES}</h2>
                {companies.map(({ item, companyId }) => (
                  <CompanyItem
                    key={item.id}
                    item={item}
                    companyId={companyId}
                    only={companies.length === 1}
                    context={{ ...handlers, deps }}
                    mayOnboard={mayOnboard}
                    mayClose={mayClose}
                    onRecorded={take}
                    onSettle={() => {
                      setSettled(companyId);
                    }}
                  />
                ))}
              </section>
            )}
            {unmatched.length === 0 ? null : (
              <section
                className="card deeds"
                aria-labelledby="unmatched-title"
                data-section="unmatched"
              >
                <h2 id="unmatched-title">Reports that match no payment</h2>
                <p>
                  The provider reported something that Fixora cannot tie to a payment, or cannot
                  read. Look it up at the provider first.
                </p>
                {unmatched.map((item) => (
                  <UnmatchedItem
                    key={item.id}
                    item={item}
                    only={unmatched.length === 1}
                    context={{ ...handlers, deps }}
                  />
                ))}
              </section>
            )}
          </ShellContext.Provider>
        )}
      </div>
      <section className="card" aria-labelledby="payment-cases-title" data-section="payment-cases">
        <h2 id="payment-cases-title">Cases about failed charges and payouts</h2>
        {queues ? (
          <Cases cases={cases} />
        ) : (
          <p data-testid="cases-not-yours">Your account cannot see the case queues.</p>
        )}
      </section>
      <section className="card" aria-labelledby="open-by-id-title" data-section="open-by-id">
        <h2 id="open-by-id-title">Open by identifier</h2>
        <div className="fields">
          <OpenById noun="payment" />
          <OpenById noun="payout" />
        </div>
      </section>
    </>
  );
}
