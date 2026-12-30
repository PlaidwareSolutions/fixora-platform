'use client';

import { useEffect, useRef, useState } from 'react';

import { useServices } from '../../lib/app-context';
import { UUID } from '../../lib/dispatch/bodies';
import type { DispatchCaseLink } from '../../lib/dispatch/case-link';
import { type DispatchDeps, dispatchScope } from '../../lib/dispatch/dispatch-api';
import { dispatchOffer } from '../../lib/dispatch/offer';
import type { DispatchRefusal } from '../../lib/dispatch/refusals';
import {
  type DispatchWorkbenchData,
  useDispatchDeps,
  useDispatchWorkbench,
} from '../../lib/dispatch/use-dispatch-data';
import { ShellContext, useShell } from '../../lib/shell-context';
import { readableCode, readableStatus } from '../../lib/words';
import { shortRef } from '../review/labels';
import { DispatchCaseLinkSection, OPEN_CASE } from './dispatch-case-link';
import {
  type DispatchContext,
  DispatchDecision,
  NOTHING_TOLD,
  type ToldHere,
  panelId,
} from './dispatch-forms';
import {
  AnswerNotice,
  type DispatchAnswer,
  DispatchNotice,
  TECHNICIAN_LIST,
} from './dispatch-notice';
import { CustomerTries } from './customer-tries';
import { dispatchReason, requestStateLabel } from './labels';
import { Cell, Done, Empty, Fact, Loading, Records, RowHead, When } from '../blocks';
import { OfflineNotice } from '../offline-notice';
import { PageHead, RefreshButton } from '../page-head';
import { useSecondFactor } from '../use-second-factor';

/**
 * One request's dispatch workbench (FIX-OPSW-006 D-3 to D-11): the request as the server reads it now,
 * listed as an exception or not, its candidates, its work orders, and the commands its state allows. The
 * offers are a presentation of Fulfillment's state rules; the server decides each command.
 */

/** Who has the request, as far as this screen knows: only the answer to an assign made here tells. */
function WhoHasIt({
  assigned,
  version,
}: {
  readonly assigned: ToldHere['assigned'];
  readonly version: number;
}) {
  if (assigned === undefined) {
    return (
      <>
        This screen cannot show which technician has this request, or whether they are already on
        the way.
      </>
    );
  }
  const technician = `Technician ${shortRef(assigned.technicianId)}`;
  return assigned.version === version ? (
    <>{technician} has this request. This screen cannot show whether they are already on the way.</>
  ) : (
    <>
      {technician} was assigned here, and the request has changed since. This screen cannot show
      whether they still have it, or whether they are already on the way.
    </>
  );
}

/** What the last command did, with the focus: the button that sent it can be far down the page. */
function DoneHere({ message }: { readonly message: { readonly text: string } }) {
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    // whoever went on to fill in something else meanwhile is not taken away from it
    if (document.activeElement?.matches('input, select, textarea') === true) return;
    box.current?.focus();
  }, [message]);
  return (
    <div ref={box} tabIndex={-1}>
      <Done>{message.text}</Done>
    </div>
  );
}

export function DispatchWorkbenchBody({
  data,
  context,
  notice,
}: {
  readonly data: DispatchWorkbenchData;
  readonly context: DispatchContext;
  readonly notice: DispatchAnswer | undefined;
}) {
  const { request, candidates, workOrders } = data;
  const stateOffers = dispatchOffer(request.state);
  const { told = NOTHING_TOLD } = context;
  // G-OPSW-006-5 (option A): with a case linked, the takeover is done in the case, where it is a
  // recorded manual action; the direct takeover is withdrawn so the two cannot disagree
  const throughCase = context.caseLink !== undefined && stateOffers.includes('take_over');
  const offers = throughCase ? stateOffers.filter((a) => a !== 'take_over') : stateOffers;
  // a refusal stands by the button it answers; when that panel is gone, above the actions
  const from = notice?.from;
  const panels = offers.map(panelId);
  if (panels.includes('assign')) panels.push(TECHNICIAN_LIST);
  if (context.caseLink === undefined) panels.push(OPEN_CASE);
  const placed = from !== undefined && panels.includes(from);
  const here: DispatchContext = placed ? { ...context, answer: notice } : context;
  return (
    <>
      <div className="bench">
        <div className="bench-facts">
          <section className="card" aria-labelledby="request-title" data-section="request">
            <h2 id="request-title">The request</h2>
            <dl className="facts">
              <Fact label="State" testId="request-state">
                {requestStateLabel(request.state)}
              </Fact>
              <Fact label="In this state since">
                <When iso={request.state_changed_at} />
              </Fact>
              <Fact label="Trade">{readableCode(request.trade_code)}</Fact>
              <Fact label="ZIP">{request.postal_code ?? 'Not recorded'}</Fact>
              <Fact label="Recorded reason" testId="request-reason">
                {request.reason === null ? 'None recorded' : dispatchReason(request.reason)}
              </Fact>
            </dl>
            {/* G-OPSW-006-3: no staff read tells these, so the person is told before a takeover */}
            {request.state === 'ASSIGNED' || request.state === 'SCHEDULED' ? (
              <p className="hint" data-testid="assignment-not-shown">
                <WhoHasIt assigned={told.assigned} version={request.version} /> The recorded reason
                is the last one saved and can be older than the assignment.
              </p>
            ) : null}
            <details className="support" data-testid="request-support">
              <summary>Details for support</summary>
              <dl className="facts">
                <Fact label="Version" testId="request-version">
                  {request.version}
                </Fact>
                <Fact label="State code">
                  <code>{request.state}</code>
                </Fact>
                <Fact label="Trade code">
                  <code>{request.trade_code}</code>
                </Fact>
                {request.reason === null ? null : (
                  <Fact label="Reason code">
                    <code>{request.reason}</code>
                  </Fact>
                )}
                {workOrders === 'not_permitted'
                  ? null
                  : workOrders.map((w) => (
                      <Fact key={w.id} label={`Work order ${shortRef(w.id)}`}>
                        <code>{w.state}</code>, version {w.version}
                      </Fact>
                    ))}
              </dl>
            </details>
          </section>
        </div>
        <div className="bench-main">
          <section className="card" aria-labelledby="candidates-title" data-section="candidates">
            <h2 id="candidates-title">Candidates</h2>
            {candidates.length === 0 ? (
              <p className="nothing-yet" data-testid="candidates-none">
                No candidate is recorded.
              </p>
            ) : (
              <Records
                label="Candidates"
                caption="In the order they would be offered the job"
                columns={['Technician', 'Rank', 'Eligibility when listed', 'Withdrawn']}
              >
                {candidates.map((c) => (
                  <tr role="row" key={c.id} data-candidate={c.technician_id}>
                    <RowHead>
                      {shortRef(c.technician_id)}
                      {c.assignment_ended_by_takeover ? (
                        <span className="row-note"> Taken off this request</span>
                      ) : null}
                    </RowHead>
                    <Cell label="Rank">{c.rank ?? 'Not ranked'}</Cell>
                    <Cell label="Eligibility when listed">
                      {readableCode(c.eligibility_result)}
                    </Cell>
                    <Cell label="Withdrawn">{c.withdrawn ? 'Yes' : 'No'}</Cell>
                  </tr>
                ))}
              </Records>
            )}
            {candidates.some((c) => c.rank === null) ? (
              <p className="hint" data-testid="not-ranked">
                Not ranked: a person assigned this technician by hand, so they have no place in the
                order of offers.
              </p>
            ) : null}
          </section>
          <section className="card" aria-labelledby="work-orders-title" data-section="work-orders">
            <h2 id="work-orders-title">Work orders</h2>
            {workOrders === 'not_permitted' ? (
              <p data-testid="work-orders-not-permitted">
                Your account may not see the work orders of a request, so this screen cannot say
                whether any exist. Everything else on this page is shown as usual.
              </p>
            ) : workOrders.length === 0 ? (
              <p className="nothing-yet" data-testid="work-orders-none">
                No work order exists for this request.
              </p>
            ) : (
              <ul className="plain-rows" data-testid="work-orders">
                {workOrders.map((w) => (
                  <li key={w.id}>
                    Work order {shortRef(w.id)}: {readableStatus(w.state)} since{' '}
                    <When iso={w.state_changed_at} />.
                  </li>
                ))}
              </ul>
            )}
          </section>
          {/* the tries stay readable after the close; a request that never waited has none to show */}
          {offers.includes('record_contact') ||
          (request.homeowner_contacts ?? []).length > 0 ||
          request.homeowner_question !== undefined ? (
            <CustomerTries
              contacts={request.homeowner_contacts}
              question={request.homeowner_question}
            />
          ) : null}
          <section className="card deeds" aria-labelledby="actions-title" data-section="actions">
            <h2 id="actions-title">Actions</h2>
            {notice === undefined || placed ? null : (
              <AnswerNotice refusal={notice.refusal} focus={from === TECHNICIAN_LIST} />
            )}
            {throughCase ? (
              <p data-testid="take-over-through-case">
                Take this request over in its case (linked below): propose the dispatch takeover
                there, so that it is recorded on the case. The takeover is not offered here while a
                case is linked.
              </p>
            ) : null}
            {offers.length === 0 && !throughCase ? (
              <p className="nothing-yet" data-testid="no-action">
                No dispatch action is open for this request now.
              </p>
            ) : null}
            {offers.map((action) => (
              <DispatchDecision
                key={`${action}:${String(request.version)}:${request.state}`}
                context={here}
                action={action}
                version={request.version}
                candidates={candidates}
                wish={request.homeowner_wish}
                question={request.homeowner_question}
                workOrdersHidden={workOrders === 'not_permitted'}
              />
            ))}
          </section>
        </div>
        <div className="bench-more">
          <DispatchCaseLinkSection context={here} />
        </div>
      </div>
    </>
  );
}

export function DispatchWorkbench({ requestId }: { readonly requestId: string }) {
  const valid = UUID.test(requestId);
  const { state, refresh, busy, offline } = useDispatchWorkbench(valid ? requestId : undefined);
  const deps: DispatchDeps | undefined = useDispatchDeps();
  const shell = useShell();
  const { reporter } = useServices();
  const [notice, setNotice] = useState<DispatchAnswer | undefined>(undefined);
  const [done, setDone] = useState<{ readonly text: string } | undefined>(undefined);
  // the case the server named on this screen (Part 2, P2-3): kept until Refresh or a reload
  const [caseLink, setCaseLink] = useState<DispatchCaseLink | undefined>(undefined);
  const [told, setTold] = useState(NOTHING_TOLD);
  const scope = dispatchScope(requestId);
  // the code entered: only a refusal about the code is over
  const code = useSecondFactor<DispatchRefusal>(refresh, (next) => {
    setNotice((shown) => {
      const refusal = typeof next === 'function' ? next(shown?.refusal) : next;
      return refusal === undefined ? undefined : { ...shown, refusal };
    });
  });

  useEffect(() => {
    reporter.report({ kind: 'funnel', name: 'case_opened', route: '/ops/dispatch' });
  }, [reporter]);

  const readRefusal =
    state.phase === 'failed' ? state.refusal : state.phase === 'ready' ? state.stale : undefined;
  const codeNeeded = code.needed(readRefusal);
  if (codeNeeded !== undefined) return codeNeeded;

  const context: DispatchContext | undefined =
    deps === undefined
      ? undefined
      : {
          deps,
          scope,
          requestId,
          onDone: (message) => {
            setDone({ text: message });
            refresh();
          },
          onRefetch: refresh,
          onBlock: code.onBlock,
          onNotice: (refusal, from) => {
            if (refusal !== undefined) setDone(undefined);
            setNotice(refusal === undefined ? undefined : { refusal, from });
          },
          caseLink,
          onCaseLink: setCaseLink,
          told,
          onTold: setTold,
        };
  // actions wait for a failed re-read, a lost connection and a read in flight (D-3)
  const actionsOff = (state.phase === 'ready' && state.stale !== undefined) || offline;

  return (
    <>
      <PageHead
        title={`Request ${shortRef(requestId)}`}
        lead="Where the request stands, who could take it, and what you can do."
        back={{ href: '/ops/dispatch', label: 'Back to the dispatch exceptions' }}
        state={state.phase === 'ready' ? requestStateLabel(state.data.request.state) : undefined}
      >
        <RefreshButton
          busy={busy}
          onRefresh={() => {
            shell.retryAccess?.();
            // the case shown is what the server last answered here; Refresh asks it again (P2-3)
            setCaseLink(undefined);
            refresh();
          }}
        />
      </PageHead>
      {offline ? (
        <OfflineNotice>
          Actions are switched off; the request is read again when you are back online. What you
          typed is kept.
        </OfflineNotice>
      ) : null}
      {done === undefined ? null : <DoneHere message={done} />}
      {!valid ? (
        <Empty icon="search" testId="not-found" announced>
          That is not a request reference.
        </Empty>
      ) : null}
      {valid && state.phase === 'loading' ? <Loading>Reading the request.</Loading> : null}
      {valid && state.phase === 'failed' ? (
        <DispatchNotice refusal={state.refusal} reads="unsaid" />
      ) : null}
      {state.phase === 'ready' && state.stale !== undefined ? (
        <DispatchNotice refusal={state.stale} reads="unsaid" />
      ) : null}
      {valid && state.phase === 'ready' && context !== undefined ? (
        <ShellContext.Provider
          value={{
            ...shell,
            staleLists: actionsOff,
            readFailed: state.stale !== undefined,
            readingAgain: busy,
          }}
        >
          <DispatchWorkbenchBody data={state.data} context={context} notice={notice} />
        </ShellContext.Provider>
      ) : null}
    </>
  );
}
