'use client';

import { StateView } from '@fixora/staff-shell';
import Link from 'next/link';
import { useCallback, useEffect, useState } from 'react';

import { useServices } from '../../lib/app-context';
import { UUID } from '../../lib/dispatch/bodies';
import type { DispatchCaseLink } from '../../lib/dispatch/case-link';
import { type DispatchDeps, dispatchScope } from '../../lib/dispatch/dispatch-api';
import {
  type KeptAnswer,
  answerAfterRead,
  answerOffer,
  dispatchOffer,
} from '../../lib/dispatch/offer';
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
import { type AnsweredRequest, type DispatchContext, DispatchDecision } from './dispatch-forms';
import { DispatchNotice } from './dispatch-notice';
import { requestStateLabel } from './labels';

/**
 * One request's dispatch workbench (FIX-OPSW-006 D-3 to D-11): the request as the open exceptions list
 * it, its candidates and its work orders, and the commands its state allows. Everything is the
 * server's read; the offers are a presentation of Fulfillment's state rules, and the server decides each
 * command. A request the server does not list offers no command (G-OPSW-006-2).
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
  answered,
}: {
  readonly data: DispatchWorkbenchData;
  readonly context: DispatchContext;
  readonly notice: DispatchRefusal | undefined;
  /** The request as the server answered the last command on this screen (D-3), if any. */
  readonly answered?: AnsweredRequest | undefined;
}) {
  const { entry, candidates, workOrders } = data;
  // the state and version are the server's: the list's entry, else its answer to this screen's last
  // command; with neither, no command is offered
  const current: AnsweredRequest | undefined = entry ?? answered;
  // from an answer, never the takeover: it needs the listed state and version (review I-2)
  const stateOffers =
    entry !== undefined
      ? dispatchOffer(entry.state)
      : answered !== undefined
        ? answerOffer(answered.state)
        : [];
  // G-OPSW-006-5 (option A): with a case linked, the takeover is done in the case, where it is a
  // recorded manual action; the direct takeover is withdrawn so the two cannot disagree
  const throughCase = context.caseLink !== undefined && stateOffers.includes('take_over');
  const offers = throughCase ? stateOffers.filter((a) => a !== 'take_over') : stateOffers;
  return (
    <>
      <section aria-labelledby="request-title" data-section="request">
        <h2 id="request-title">The request</h2>
        {entry === undefined && answered !== undefined ? (
          <p data-testid="from-answer">
            This request is not in the open dispatch exceptions now. As the server answered your
            last action on this screen, it is{' '}
            <strong data-testid="request-state">{requestStateLabel(answered.state)}</strong>,
            version <span data-testid="request-version">{answered.version}</span>. The server
            decides each action against its current state.
          </p>
        ) : null}
        {entry === undefined && answered === undefined ? (
          <p data-testid="not-listed">
            This request is not in the open dispatch exceptions now (it may have been placed, or the
            list holds only the first 50). No action is offered here; the staff script stays the
            path for a request the list does not show.
          </p>
        ) : null}
        {entry === undefined ? null : (
          <dl>
            <dt>State</dt>
            <dd data-testid="request-state">{requestStateLabel(entry.state)}</dd>
            <dt>In this state since</dt>
            <dd>{when(entry.state_changed_at)}</dd>
            <dt>Trade</dt>
            <dd>
              <code>{entry.trade_code}</code>
            </dd>
            <dt>ZIP</dt>
            <dd>{entry.postal_code ?? 'Not recorded'}</dd>
            <dt>Recorded reason</dt>
            <dd data-testid="request-reason">
              {entry.reason === null ? 'None recorded' : <code>{entry.reason}</code>}
            </dd>
            <dt>Version</dt>
            <dd data-testid="request-version">{entry.version}</dd>
          </dl>
        )}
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
        {current === undefined
          ? null
          : offers.map((action) => (
              <DispatchDecision
                key={`${action}:${String(current.version)}:${current.state}`}
                context={context}
                action={action}
                version={current.version}
                candidates={candidates}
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
        {workOrders.length === 0 ? (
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
  const [answered, setAnswered] = useState<KeptAnswer | undefined>(undefined);
  // review I-1: every successful read after a command (a refresh, the tab becoming visible, coming
  // back online) either replaces the answer with the list's entry or keeps it only where the list
  // may not show the request
  const onRead = useCallback((data: DispatchWorkbenchData) => {
    setAnswered((previous) => answerAfterRead(previous, data.entry !== undefined));
  }, []);
  const { state, refresh, busy, offline } = useDispatchWorkbench(
    valid ? requestId : undefined,
    onRead,
  );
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
          onDone: (message, request) => {
            setDone(message);
            setAnswered(request);
            refresh();
          },
          onRefetch: () => {
            // the server said the request is not as shown: its last answer is no longer evidence
            setAnswered(undefined);
            refresh();
          },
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
          <DispatchWorkbenchBody
            data={state.data}
            context={context}
            notice={notice}
            answered={answered}
          />
        </ShellContext.Provider>
      ) : null}
    </>
  );
}
