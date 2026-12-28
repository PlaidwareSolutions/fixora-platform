'use client';

import { useEffect, useState } from 'react';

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
import { readableCode } from '../../lib/words';
import { shortRef } from '../review/labels';
import { DispatchCaseLinkSection } from './dispatch-case-link';
import { type DispatchContext, DispatchDecision } from './dispatch-forms';
import { DispatchNotice } from './dispatch-notice';
import { dispatchReason, requestStateLabel } from './labels';
import {
  Cell,
  Coded,
  Done,
  Empty,
  Fact,
  Loading,
  Records,
  RowHead,
  SecondFactorNeeded,
  When,
} from '../blocks';
import { OfflineNotice } from '../offline-notice';
import { PageHead, RefreshButton } from '../page-head';

/**
 * One request's dispatch workbench (FIX-OPSW-006 D-3 to D-11): the request as the server reads it now,
 * listed as an exception or not, its candidates, its work orders, and the commands its state allows. The
 * offers are a presentation of Fulfillment's state rules; the server decides each command.
 */

export function DispatchWorkbenchBody({
  data,
  context,
  notice,
}: {
  readonly data: DispatchWorkbenchData;
  readonly context: DispatchContext;
  readonly notice: DispatchRefusal | undefined;
}) {
  const { request, candidates, workOrders } = data;
  const stateOffers = dispatchOffer(request.state);
  // G-OPSW-006-5 (option A): with a case linked, the takeover is done in the case, where it is a
  // recorded manual action; the direct takeover is withdrawn so the two cannot disagree
  const throughCase = context.caseLink !== undefined && stateOffers.includes('take_over');
  const offers = throughCase ? stateOffers.filter((a) => a !== 'take_over') : stateOffers;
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
              <Fact label="Trade">
                <Coded code={request.trade_code} />
              </Fact>
              <Fact label="ZIP">{request.postal_code ?? 'Not recorded'}</Fact>
              <Fact label="Recorded reason" testId="request-reason">
                {request.reason === null ? (
                  'None recorded'
                ) : (
                  <Coded code={request.reason} words={dispatchReason(request.reason)} />
                )}
              </Fact>
              <Fact label="Version" testId="request-version">
                {request.version}
              </Fact>
            </dl>
            {/* G-OPSW-006-3: no staff read tells these, so the person is told before a takeover */}
            {request.state === 'ASSIGNED' || request.state === 'SCHEDULED' ? (
              <p className="hint" data-testid="assignment-not-shown">
                This screen cannot show which technician has this request, or whether they are
                already on the way. The recorded reason is the last one saved and can be older than
                the assignment.
              </p>
            ) : null}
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
                columns={['Technician', 'Rank', 'Eligibility when admitted', 'Withdrawn']}
              >
                {candidates.map((c) => (
                  <tr role="row" key={c.id} data-candidate={c.technician_id}>
                    <RowHead>{shortRef(c.technician_id)}</RowHead>
                    <Cell label="Rank">{c.rank ?? 'None'}</Cell>
                    <Cell label="Eligibility when admitted">
                      {readableCode(c.eligibility_result)}
                    </Cell>
                    <Cell label="Withdrawn">{c.withdrawn ? 'Yes' : 'No'}</Cell>
                  </tr>
                ))}
              </Records>
            )}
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
                    Work order {shortRef(w.id)}: <Coded code={w.state} /> since{' '}
                    <When iso={w.state_changed_at} />, version {w.version}.
                  </li>
                ))}
              </ul>
            )}
          </section>
          <section className="card deeds" aria-labelledby="actions-title" data-section="actions">
            <h2 id="actions-title">Actions</h2>
            {notice === undefined ? null : <DispatchNotice refusal={notice} />}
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
                context={context}
                action={action}
                version={request.version}
                candidates={candidates}
                workOrdersHidden={workOrders === 'not_permitted'}
              />
            ))}
          </section>
        </div>
        <div className="bench-more">
          <DispatchCaseLinkSection context={context} />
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
  const [blocked, setBlocked] = useState<DispatchRefusal | undefined>(undefined);
  const [notice, setNotice] = useState<DispatchRefusal | undefined>(undefined);
  const [done, setDone] = useState<string | undefined>(undefined);
  // the case the server named on this screen (Part 2, P2-3): kept until Refresh or a reload
  const [caseLink, setCaseLink] = useState<DispatchCaseLink | undefined>(undefined);
  const scope = dispatchScope(requestId);

  useEffect(() => {
    reporter.report({ kind: 'funnel', name: 'case_opened', route: '/ops/dispatch' });
  }, [reporter]);

  const readRefusal =
    state.phase === 'failed' ? state.refusal : state.phase === 'ready' ? state.stale : undefined;
  const secondFactor =
    blocked ?? (readRefusal?.effect === 'second_factor' ? readRefusal : undefined);
  if (secondFactor !== undefined) {
    return <SecondFactorNeeded reference={secondFactor.reference} />;
  }

  const context: DispatchContext | undefined =
    deps === undefined
      ? undefined
      : {
          deps,
          scope,
          requestId,
          onDone: (message) => {
            setDone(message);
            refresh();
          },
          onRefetch: refresh,
          onBlock: setBlocked,
          onNotice: (refusal) => {
            if (refusal !== undefined) setDone(undefined);
            setNotice(refusal);
          },
          caseLink,
          onCaseLink: setCaseLink,
        };
  // actions wait for a failed re-read, a lost connection and a read in flight (D-3)
  const actionsOff = (state.phase === 'ready' && state.stale !== undefined) || offline;

  return (
    <>
      <PageHead
        title={`Request ${shortRef(requestId)}`}
        lead="Where the request stands, who could take it, and what you can do."
        back={{ href: '/ops/dispatch', label: 'Back to the open exceptions' }}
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
      {done === undefined ? null : <Done>{done}</Done>}
      {!valid ? (
        <Empty icon="search" testId="not-found" announced>
          That is not a request reference.
        </Empty>
      ) : null}
      {valid && state.phase === 'loading' ? <Loading>Reading the request.</Loading> : null}
      {valid && state.phase === 'failed' ? <DispatchNotice refusal={state.refusal} /> : null}
      {state.phase === 'ready' && state.stale !== undefined ? (
        <DispatchNotice refusal={state.stale} />
      ) : null}
      {valid && state.phase === 'ready' && context !== undefined ? (
        <ShellContext.Provider value={{ ...shell, staleLists: actionsOff, readingAgain: busy }}>
          <DispatchWorkbenchBody data={state.data} context={context} notice={notice} />
        </ShellContext.Provider>
      ) : null}
    </>
  );
}
