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
import { OfflineNotice } from '../offline-notice';
import { ConfirmButton } from './confirm-button';
import { holdLabels, shortRef, startedBy } from './labels';
import { ReviewNotice } from './review-notice';
import { SafetyAnswerMark } from './safety-answers';
import {
  Cell,
  DoneHere,
  type DoneMessage,
  Empty,
  Loading,
  Records,
  RowHead,
  When,
} from '../blocks';
import { PageHead, RefreshButton } from '../page-head';
import { useSecondFactor } from '../use-second-factor';

/**
 * The AI review queue (FIX-OPSW-005): the open reviews and the held cases waiting to be routed. Read
 * through the API when the screen opens and on focus, reconnect or refresh (no timer). Nothing here
 * is a rule: the columns are the server's closed fields.
 */

/** The statuses the server routes a held case from; another one is listed for its safety answer. */
const ROUTABLE: ReadonlySet<string> = new Set(['MEDIA_PROCESSING', 'PRELIMINARY_RESULT_READY']);

function ReviewRow({
  entry,
  userId,
}: {
  readonly entry: HumanReviewQueueEntry;
  readonly userId: string | undefined;
}) {
  return (
    <tr role="row">
      <RowHead>
        <Link
          href={`/ops/ai-review/${entry.review_id}`}
          aria-label={`Open review ${shortRef(entry.review_id)}`}
        >
          Review {shortRef(entry.review_id)}
        </Link>
        <SafetyAnswerMark item={entry} />
      </RowHead>
      <Cell label="Status">
        <span className="chip">{entry.status === 'REQUESTED' ? 'Waiting' : 'In progress'}</span>
      </Cell>
      <Cell label="Waiting since">
        <When iso={entry.requested_at} />
      </Cell>
      <Cell label="Why it needs a person">{holdLabels(entry)}</Cell>
      <Cell label="Safety escalation">{entry.safety_escalation_recorded ? 'Yes' : 'No'}</Cell>
      <Cell label="Uploads">
        {entry.usable_media_count} usable
        <span className="row-note">{entry.uploads_in_progress_count} arriving</span>
      </Cell>
      <Cell label="Sent back">{entry.evidence_returns_used}</Cell>
      <Cell label="Started by">{startedBy(entry.reviewer_user_id, userId)}</Cell>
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
    <tr role="row">
      <RowHead>
        {shortRef(item.diagnostic_case_id)}
        <SafetyAnswerMark item={item} />
      </RowHead>
      <Cell label="Held since">
        <When iso={item.updated_at} />
      </Cell>
      <Cell label="Why it is held">{holdLabels(item)}</Cell>
      <Cell label="Uploads">
        {item.usable_media_count} usable
        <span className="row-note">{item.uploads_in_progress_count} arriving</span>
      </Cell>
      <Cell label="Action">
        {ROUTABLE.has(item.status) ? (
          <ConfirmButton
            label="Send to review"
            about={`case ${shortRef(item.diagnostic_case_id)}`}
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
        ) : (
          <span data-testid="not-routable">
            It cannot be sent to review yet: Fixora is still working on it.
          </span>
        )}
      </Cell>
    </tr>
  );
}

export function ReviewQueue() {
  const { state, refresh, busy, offline } = useReviewLists();
  const { userId } = useShell();
  const { reporter } = useServices();
  const [routed, setRouted] = useState<
    { readonly done: DoneMessage; readonly reviewId: string } | undefined
  >(undefined);

  const [rowRefusal, setRowRefusal] = useState<Refusal | undefined>(undefined);
  const shell = useShell();
  const code = useSecondFactor(refresh, setRowRefusal);
  useEffect(() => {
    reporter.report({ kind: 'funnel', name: 'queue_opened', route: '/ops/ai-review' });
  }, [reporter]);
  const listRefusal =
    state.phase === 'failed' ? state.refusal : state.phase === 'ready' ? state.stale : undefined;
  const codeNeeded = code.needed(rowRefusal, listRefusal);
  if (codeNeeded !== undefined) return codeNeeded;
  return (
    <>
      <PageHead
        title="AI review"
        lead="Cases held for a person to look at. The person who starts a review is the one who ends it."
      >
        <RefreshButton busy={busy} failed={listRefusal !== undefined} onRefresh={refresh} />
      </PageHead>
      {offline ? (
        <OfflineNotice>
          Sending a case to review is switched off; the lists are read again when you are back
          online.
        </OfflineNotice>
      ) : null}
      {rowRefusal === undefined ? null : (
        <ReviewNotice
          refusal={rowRefusal}
          reads={{ failed: listRefusal !== undefined, running: busy }}
        />
      )}
      {routed === undefined ? null : (
        <div data-testid="routed">
          {/* its row is gone, with the button that was pressed */}
          <DoneHere message={routed.done} settled={!busy} />
          <p>
            <Link href={`/ops/ai-review/${routed.reviewId}`}>Open the review</Link>
          </p>
        </div>
      )}
      {state.phase === 'loading' ? <Loading>Reading the queue.</Loading> : null}
      {state.phase === 'failed' ? <ReviewNotice refusal={state.refusal} reads="unsaid" /> : null}
      {state.phase === 'ready' ? (
        <>
          {state.stale === undefined ? null : <ReviewNotice refusal={state.stale} reads="unsaid" />}
          <section aria-labelledby="queue-title" data-section="queue">
            <h2 id="queue-title">Reviews waiting for a person</h2>
            {state.lists.reviews.length === 0 ? (
              <Empty icon="check" testId="queue-empty">
                Nothing is waiting.
              </Empty>
            ) : (
              <Records
                label="Reviews waiting for a person (list)"
                caption="Open reviews: the ones with a safety answer that needs a person first, then oldest first"
                columns={[
                  'Review',
                  'Status',
                  'Waiting since',
                  'Why it needs a person',
                  'Safety escalation',
                  'Uploads',
                  'Sent back',
                  'Started by',
                ]}
              >
                {state.lists.reviews.map((entry) => (
                  <ReviewRow key={entry.review_id} entry={entry} userId={userId} />
                ))}
              </Records>
            )}
          </section>
          <ShellContext.Provider
            value={{ ...shell, staleLists: state.stale !== undefined || offline || busy }}
          >
            <section aria-labelledby="held-title" data-section="held">
              <h2 id="held-title">Held cases not yet in the queue</h2>
              {state.lists.held.length === 0 ? (
                <p className="nothing" data-testid="held-empty">
                  No case is held.
                </p>
              ) : (
                <Records
                  label="Held cases (list)"
                  caption="Held cases: the ones with a safety answer that needs a person first, then oldest first"
                  columns={['Case', 'Held since', 'Why it is held', 'Uploads', 'Action']}
                >
                  {state.lists.held.map((item) => (
                    <HeldRow
                      key={item.diagnostic_case_id}
                      item={item}
                      onRefusal={setRowRefusal}
                      onRouted={(next) => {
                        if (next !== null)
                          setRouted({
                            done: {
                              text: `Case ${shortRef(next.caseId)} is in the queue. Routing does not clear a refusal and does not start AI analysis.`,
                            },
                            reviewId: next.reviewId,
                          });
                        refresh();
                      }}
                    />
                  ))}
                </Records>
              )}
            </section>
          </ShellContext.Provider>
        </>
      ) : null}
    </>
  );
}
