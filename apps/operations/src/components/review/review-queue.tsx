'use client';

import type { HeldCasesResponse, HumanReviewQueueEntry } from '@fixora/api-client';
import Link from 'next/link';
import { useEffect, useState } from 'react';

import { useServices } from '../../lib/app-context';
import type { Refusal } from '../../lib/review/refusals';
import { routeHeldCase } from '../../lib/review/review-api';
import { useAction } from '../../lib/review/use-action';
import { useReviewDeps, useReviewLists } from '../../lib/review/use-review-data';
import { ShellContext, useShell } from '../../lib/shell-context';
import { StateView } from '@fixora/staff-shell';
import { OfflineNotice } from '../offline-notice';
import { ConfirmButton } from './confirm-button';
import { holdLabels, shortRef, startedBy, when } from './labels';
import { NotForRealData } from './not-for-real-data';
import { ReviewNotice } from './review-notice';

/**
 * The AI review queue (FIX-OPSW-005): the open reviews and the held cases waiting to be routed. Read
 * through the API when the screen opens and on focus, reconnect or refresh (no timer). Nothing here
 * is a rule: the columns are the server's closed fields.
 */

function ReviewRow({
  entry,
  userId,
}: {
  readonly entry: HumanReviewQueueEntry;
  readonly userId: string | undefined;
}) {
  return (
    <tr>
      <th scope="row">
        <Link
          href={`/ops/ai-review/${entry.review_id}`}
          aria-label={`Open review ${shortRef(entry.review_id)}`}
        >
          {shortRef(entry.review_id)}
        </Link>
      </th>
      <td>{entry.status === 'REQUESTED' ? 'Waiting' : 'In progress'}</td>
      <td>{when(entry.requested_at)}</td>
      <td>{holdLabels(entry.hold_reasons)}</td>
      <td>{entry.safety_escalation_recorded ? 'Yes' : 'No'}</td>
      <td>{entry.usable_media_count}</td>
      <td>{entry.uploads_in_progress_count}</td>
      <td>{entry.evidence_returns_used}</td>
      <td>{startedBy(entry.reviewer_user_id, userId)}</td>
    </tr>
  );
}

function HeldRow({
  item,
  onRouted,
  onRefusal,
}: {
  readonly item: HeldCasesResponse['cases'][number];
  readonly onRouted: (
    routed: { readonly caseId: string; readonly reviewId: string } | null,
  ) => void;
  /** The queue shows the refusal, so it survives this row leaving the list when the lists are read again. */
  readonly onRefusal: (refusal: Refusal | undefined) => void;
}) {
  const deps = useReviewDeps();
  const action = useAction();
  return (
    <tr>
      <th scope="row">{shortRef(item.diagnostic_case_id)}</th>
      <td>{when(item.updated_at)}</td>
      <td>{holdLabels(item.hold_reasons)}</td>
      <td>{item.usable_media_count}</td>
      <td>{item.uploads_in_progress_count}</td>
      <td>
        <ConfirmButton
          label="Send to review"
          busy={action.busy || deps === undefined}
          statement="This puts the case in the review queue. It does not clear a refusal and does not start AI analysis."
          onConfirm={() => {
            if (deps === undefined) return;
            onRefusal(undefined);
            void action.run(
              'route',
              () => routeHeldCase(deps, item.diagnostic_case_id, item.version),
              {
                onOk: (data) => {
                  onRouted(
                    data.review_id === null
                      ? null
                      : { caseId: item.diagnostic_case_id, reviewId: data.review_id },
                  );
                },
                onRefusal: (refusal) => {
                  onRefusal(refusal);
                  if (refusal.effect === 'refetch') onRouted(null);
                },
              },
            );
          }}
        />
      </td>
    </tr>
  );
}

export function ReviewQueue() {
  const { state, refresh, busy, offline } = useReviewLists();
  const { userId } = useShell();
  const { reporter } = useServices();
  const [routed, setRouted] = useState<
    { readonly caseId: string; readonly reviewId: string } | undefined
  >(undefined);

  const [rowRefusal, setRowRefusal] = useState<Refusal | undefined>(undefined);
  const shell = useShell();
  useEffect(() => {
    reporter.report({ kind: 'funnel', name: 'queue_opened', route: '/ops/ai-review' });
  }, [reporter]);
  const listRefusal =
    state.phase === 'failed' ? state.refusal : state.phase === 'ready' ? state.stale : undefined;
  const blocking = rowRefusal?.effect === 'second_factor' ? rowRefusal : listRefusal;
  if (blocking?.effect === 'second_factor') {
    return (
      <>
        <StateView state="second_factor_required" reference={blocking.reference} />
        {shell.retryAccess === undefined ? null : (
          // HIGH review m-4: the gate's own second-factor flow, not a reload; drafts sit above the gate
          <button type="button" onClick={shell.retryAccess}>
            Enter the code
          </button>
        )}
      </>
    );
  }
  return (
    <>
      <h1>AI review</h1>
      <NotForRealData />
      <p>
        <button type="button" onClick={refresh} disabled={busy}>
          Refresh
        </button>
      </p>
      {offline ? (
        <OfflineNotice>
          Sending a case to review is switched off; the lists are read again when you are back
          online.
        </OfflineNotice>
      ) : null}
      {rowRefusal === undefined ? null : <ReviewNotice refusal={rowRefusal} />}
      {routed === undefined ? null : (
        <p role="status" data-testid="routed">
          Case {shortRef(routed.caseId)} is in the queue.{' '}
          <Link href={`/ops/ai-review/${routed.reviewId}`}>Open the review</Link>. Routing does not
          clear a refusal and does not start AI analysis.
        </p>
      )}
      {state.phase === 'loading' ? <p role="status">Reading the queue.</p> : null}
      {state.phase === 'failed' ? <ReviewNotice refusal={state.refusal} /> : null}
      {state.phase === 'ready' ? (
        <>
          {state.stale === undefined ? null : <ReviewNotice refusal={state.stale} />}
          <section aria-labelledby="queue-title" data-section="queue">
            <h2 id="queue-title">Reviews waiting for a person</h2>
            {state.lists.reviews.length === 0 ? (
              <p data-testid="queue-empty">Nothing is waiting.</p>
            ) : (
              <table>
                <caption>Open reviews, oldest first</caption>
                <thead>
                  <tr>
                    <th scope="col">Review</th>
                    <th scope="col">Status</th>
                    <th scope="col">Waiting since</th>
                    <th scope="col">Why it needs a person</th>
                    <th scope="col">Safety escalation</th>
                    <th scope="col">Usable uploads</th>
                    <th scope="col">Uploads arriving</th>
                    <th scope="col">Sent back</th>
                    <th scope="col">Started by</th>
                  </tr>
                </thead>
                <tbody>
                  {state.lists.reviews.map((entry) => (
                    <ReviewRow key={entry.review_id} entry={entry} userId={userId} />
                  ))}
                </tbody>
              </table>
            )}
          </section>
          <ShellContext.Provider
            value={{ ...shell, staleLists: state.stale !== undefined || offline || busy }}
          >
            <section aria-labelledby="held-title" data-section="held">
              <h2 id="held-title">Held cases not yet in the queue</h2>
              {state.lists.held.length === 0 ? (
                <p data-testid="held-empty">No case is held.</p>
              ) : (
                <table>
                  <caption>Held cases, oldest first</caption>
                  <thead>
                    <tr>
                      <th scope="col">Case</th>
                      <th scope="col">Held since</th>
                      <th scope="col">Why it is held</th>
                      <th scope="col">Usable uploads</th>
                      <th scope="col">Uploads arriving</th>
                      <th scope="col">Action</th>
                    </tr>
                  </thead>
                  <tbody>
                    {state.lists.held.map((item) => (
                      <HeldRow
                        key={item.diagnostic_case_id}
                        item={item}
                        onRefusal={setRowRefusal}
                        onRouted={(next) => {
                          if (next !== null) setRouted(next);
                          refresh();
                        }}
                      />
                    ))}
                  </tbody>
                </table>
              )}
            </section>
          </ShellContext.Provider>
        </>
      ) : null}
    </>
  );
}
