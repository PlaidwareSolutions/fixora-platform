'use client';

import { StateView } from '@fixora/staff-shell';
import Link from 'next/link';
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
import { shortRef, when } from '../review/labels';
import { NotForRealData } from '../review/not-for-real-data';
import { DispatchCaseLinkSection } from './dispatch-case-link';
import { type DispatchContext, DispatchDecision } from './dispatch-forms';
import { DispatchNotice } from './dispatch-notice';
import { requestStateLabel } from './labels';

/**
 * One request's dispatch workbench (FIX-OPSW-006 D-3 to D-11): the request as the server reads it now,
 * listed as an exception or not, its candidates, its work orders, and the commands its state allows. The
 * offers are a presentation of Fulfillment's state rules; the server decides each command.
 */

function Back() {
  return (
    <p>
      <Link href="/ops/dispatch">Back to the open exceptions</Link>
    </p>
  );
}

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
      <section aria-labelledby="request-title" data-section="request">
        <h2 id="request-title">The request</h2>
        <dl>
          <dt>State</dt>
          <dd data-testid="request-state">{requestStateLabel(request.state)}</dd>
          <dt>In this state since</dt>
          <dd>{when(request.state_changed_at)}</dd>
          <dt>Trade</dt>
          <dd>
            <code>{request.trade_code}</code>
          </dd>
          <dt>ZIP</dt>
          <dd>{request.postal_code ?? 'Not recorded'}</dd>
          <dt>Recorded reason</dt>
          <dd data-testid="request-reason">
            {request.reason === null ? 'None recorded' : <code>{request.reason}</code>}
          </dd>
          <dt>Version</dt>
          <dd data-testid="request-version">{request.version}</dd>
        </dl>
        {/* G-OPSW-006-3: no staff read tells these, so the person is told before a takeover */}
        {request.state === 'ASSIGNED' || request.state === 'SCHEDULED' ? (
          <p className="hint" data-testid="assignment-not-shown">
            This screen cannot show which technician has this request, or whether they are already
            on the way. The recorded reason is the last one saved and can be older than the
            assignment.
          </p>
        ) : null}
      </section>
      <section aria-labelledby="actions-title" data-section="actions">
        <h2 id="actions-title">Actions</h2>
        {notice === undefined ? null : <DispatchNotice refusal={notice} />}
        {throughCase ? (
          <p data-testid="take-over-through-case">
            Take this request over in its case (linked below): propose the dispatch takeover there,
            so that it is recorded on the case. The takeover is not offered here while a case is
            linked.
          </p>
        ) : null}
        {offers.length === 0 && !throughCase ? (
          <p data-testid="no-action">No dispatch action is open for this request now.</p>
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
      <section aria-labelledby="candidates-title" data-section="candidates">
        <h2 id="candidates-title">Candidates</h2>
        {candidates.length === 0 ? (
          <p data-testid="candidates-none">No candidate has been admitted.</p>
        ) : (
          <table>
            <caption>As the server admitted them</caption>
            <thead>
              <tr>
                <th scope="col">Technician</th>
                <th scope="col">Rank</th>
                <th scope="col">Eligibility when admitted</th>
                <th scope="col">Withdrawn</th>
              </tr>
            </thead>
            <tbody>
              {candidates.map((c) => (
                <tr key={c.id} data-candidate={c.technician_id}>
                  <th scope="row">{shortRef(c.technician_id)}</th>
                  <td>{c.rank ?? 'None'}</td>
                  <td>
                    <code>{c.eligibility_result}</code>
                  </td>
                  <td>{c.withdrawn ? 'Yes' : 'No'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>
      <section aria-labelledby="work-orders-title" data-section="work-orders">
        <h2 id="work-orders-title">Work orders</h2>
        {workOrders === 'not_permitted' ? (
          <p data-testid="work-orders-not-permitted">
            Your account may not see the work orders of a request, so this screen cannot say whether
            any exist. Everything else on this page is shown as usual.
          </p>
        ) : workOrders.length === 0 ? (
          <p data-testid="work-orders-none">No work order exists for this request.</p>
        ) : (
          <ul data-testid="work-orders">
            {workOrders.map((w) => (
              <li key={w.id}>
                Work order {shortRef(w.id)}: <code>{w.state}</code> since {when(w.state_changed_at)}
                , version {w.version}.
              </li>
            ))}
          </ul>
        )}
      </section>
      <DispatchCaseLinkSection context={context} />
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
      <h1>Request {shortRef(requestId)}</h1>
      <NotForRealData />
      <Back />
      <p>
        <button
          type="button"
          disabled={busy}
          onClick={() => {
            shell.retryAccess?.();
            // the case shown is what the server last answered here; Refresh asks it again (P2-3)
            setCaseLink(undefined);
            refresh();
          }}
        >
          Refresh
        </button>
      </p>
      {offline ? (
        <p className="notice" role="status" data-testid="offline">
          You are offline. Actions are switched off; the request is read again when you are back
          online. What you typed is kept.
        </p>
      ) : null}
      {done === undefined ? null : (
        <p role="status" data-testid="done">
          {done}
        </p>
      )}
      {!valid ? (
        <p role="status" data-testid="not-found">
          That is not a request identifier.
        </p>
      ) : null}
      {valid && state.phase === 'loading' ? <p role="status">Reading the request.</p> : null}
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
