'use client';

import Link from 'next/link';
import { useEffect, useRef } from 'react';

import { useServices } from '../lib/app-context';
import {
  type BriefAnswer,
  type BriefView,
  type Fact,
  type MediaItem,
  isRequestId,
  loadBrief,
} from '../lib/brief';
import { ROUTES, findingsPath } from '../lib/routes';
import { useLoad } from '../lib/use-load';
import { codeWords } from '../lib/words';
import { JobSteps } from './job-steps';
import { StateView } from './state-view';

/**
 * The diagnostic brief screen (FIX-TECH-006 Part B). Read-only: it holds no input and sends no
 * write. Every sentence comes from a server code that proves it or is the server's own governed
 * wording; the non-assignee refusal is one neutral line that claims no reason. The brief lives in
 * component memory only and is read again on every visit (plan D6).
 */

const BACK = (
  <p>
    <Link href={ROUTES.schedule} data-testid="back-to-schedule">
      Back to the schedule
    </Link>
  </p>
);

const SUBJECT_WORDS: Readonly<Record<Fact['subject'], string>> = Object.freeze({
  property: 'Property',
  system: 'System',
  equipment: 'Equipment',
});

/** A code in capitals as words; any other text of the server is shown exactly as it came. */
const asWords = (text: string): string => (/^[A-Z][A-Z0-9_]*$/.test(text) ? codeWords(text) : text);

function Safety({ notice }: { readonly notice: string }) {
  const ref = useRef<HTMLElement>(null);
  // the safety text takes focus on arrival and describes itself, so it is read first
  useEffect(() => {
    ref.current?.focus();
  }, []);
  return (
    <section
      className="state"
      data-state="safety"
      data-testid="safety"
      role="group"
      aria-labelledby="safety-heading"
      aria-describedby="safety-notice"
      tabIndex={-1}
      ref={ref}
    >
      <h2 id="safety-heading">Safety</h2>
      <p id="safety-notice" data-testid="safety-notice">
        {notice}
      </p>
    </section>
  );
}

function Tile({ item, index }: { readonly item: MediaItem; readonly index: number }) {
  if (item.kind === 'video') {
    return (
      <video src={item.url} controls preload="none">
        <track kind="captions" />
      </video>
    );
  }
  if (item.kind === 'audio') return <audio src={item.url} controls preload="none" />;
  return (
    // eslint-disable-next-line @next/next/no-img-element -- a short-lived signed link must not pass an image optimizer
    <img src={item.url} alt={`Homeowner photo ${String(index + 1)}`} referrerPolicy="no-referrer" />
  );
}

function Media({ items }: { readonly items: NonNullable<BriefView['media']> }) {
  return (
    <section className="profile" aria-labelledby="media-heading" data-testid="media">
      <h2 id="media-heading">Media from the homeowner</h2>
      <ul className="plain">
        {items.map((item, index) => (
          <li key={`${String(index)}-${item.contentType}`}>
            <Tile item={item} index={index} />
          </li>
        ))}
      </ul>
    </section>
  );
}

/** The ready brief: safety first, then the preliminary result, then the context. */
export function BriefContent({ brief }: { readonly brief: BriefView }) {
  const { presentation, recommendations, equipment, postalCode, systems, facts, media } = brief;
  const hasContext =
    equipment !== null || postalCode !== null || systems.length > 0 || facts.length > 0;
  return (
    <>
      <Safety notice={brief.safetyNotice} />
      <div className="split">
        <section className="profile" aria-labelledby="result-heading" data-testid="result">
          <h2 id="result-heading">Preliminary result</h2>
          <p data-testid="preliminary">
            Preliminary: this is not a confirmed finding and not a scope of work.
          </p>
          {presentation === null ? null : (
            <>
              <p data-testid="preliminary-label">{presentation.preliminaryLabel}</p>
              {recommendations.length > 0 ? (
                <ul data-testid="recommendations">
                  {recommendations.map((item, index) => (
                    <li key={`${String(index)}-${item.text}`}>{item.text}</li>
                  ))}
                </ul>
              ) : null}
              <p data-testid="confidence-notice">{presentation.confidenceNotice}</p>
              <p data-testid="limitations-notice">{presentation.limitationsNotice}</p>
              {presentation.reviewedNotice === null ? null : (
                <p data-testid="reviewed-notice">{presentation.reviewedNotice}</p>
              )}
            </>
          )}
        </section>
        <div>
          {hasContext ? (
            <section className="profile" aria-labelledby="context-heading" data-testid="context">
              <h2 id="context-heading">Property context</h2>
              <dl className="facts">
                {equipment === null ? null : (
                  <>
                    <div className="fact" data-icon="tools">
                      <dt>Equipment category</dt>
                      <dd data-testid="equipment-category">{asWords(equipment.category)}</dd>
                    </div>
                    {equipment.model === null ? null : (
                      <div className="fact" data-icon="tools">
                        <dt>Model</dt>
                        <dd data-testid="equipment-model">{equipment.model}</dd>
                      </div>
                    )}
                    {equipment.serial === null ? null : (
                      <div className="fact" data-icon="tools">
                        <dt>Serial</dt>
                        <dd data-testid="equipment-serial">{equipment.serial}</dd>
                      </div>
                    )}
                  </>
                )}
                {postalCode === null ? null : (
                  <div className="fact" data-icon="pin">
                    <dt>Area</dt>
                    <dd data-testid="area">{postalCode}</dd>
                  </div>
                )}
                {systems.length > 0 ? (
                  <div className="fact" data-icon="tools">
                    <dt>Systems</dt>
                    <dd data-testid="systems">{systems.map(asWords).join(', ')}</dd>
                  </div>
                ) : null}
              </dl>
              {facts.length > 0 ? (
                <ul className="plain" data-testid="facts">
                  {facts.map((fact, index) => (
                    <li key={`${String(index)}-${fact.subject}-${fact.attribute}`}>
                      {SUBJECT_WORDS[fact.subject]}: {fact.attribute}: {fact.value ?? 'Not stated'}{' '}
                      ({fact.status})
                    </li>
                  ))}
                </ul>
              ) : null}
            </section>
          ) : null}
          {media === null ? null : <Media items={media} />}
        </div>
      </div>
    </>
  );
}

function NoticeState({
  kind,
  title,
  children,
}: {
  readonly kind: string;
  readonly title: string;
  readonly children: React.ReactNode;
}) {
  return (
    <section className="state" data-state={kind} data-icon="file" role="status" aria-live="polite">
      <h2>{title}</h2>
      {children}
    </section>
  );
}

/**
 * FIX-TECH-007 D-1: from the brief to the technician's own findings of the same job. The id is the
 * route's, UUID-validated by `findingsPath`; the findings screen decides what the person may do.
 */
function FindingsLink({
  requestId,
  main = false,
}: {
  readonly requestId: string;
  /** The one main action of a ready brief; beside "Try again" it is the quieter way on. */
  readonly main?: boolean;
}) {
  const findingsHref = findingsPath(requestId);
  if (findingsHref === undefined) return null;
  if (main) {
    return (
      <Link href={findingsHref} className="button" data-testid="brief-findings">
        Record findings
      </Link>
    );
  }
  return (
    <p>
      <Link href={findingsHref} data-testid="brief-findings">
        Record findings
      </Link>
    </p>
  );
}

/** The presentational body of the screen (static-markup testable). */
export function BriefBody({
  answer,
  onRetry,
  requestId = '',
}: {
  readonly answer: BriefAnswer;
  readonly onRetry: () => void;
  /** The route's request id, for the link to its findings (FIX-TECH-007 D-1); no link when not a UUID. */
  readonly requestId?: string;
}) {
  switch (answer.kind) {
    case 'stopped':
      // the safety notice alone: no result, no context, no media, no other control
      return (
        <>
          <Safety notice={answer.notice} />
          {BACK}
        </>
      );
    case 'ready':
      return (
        <>
          <BriefContent brief={answer.brief} />
          {/* after the safety text, and never beside a brief that says stop */}
          <JobSteps requestId={requestId} current="brief" />
          <div className="actions">
            <FindingsLink requestId={requestId} main />
            <button type="button" className="quiet" onClick={onRetry} data-testid="refresh-brief">
              Check for an update
            </button>
          </div>
          {BACK}
        </>
      );
    case 'not_ready':
      return (
        <>
          <NoticeState kind="brief_not_ready" title="The brief is not ready yet">
            <p>There is nothing to show yet. Please check again a little later.</p>
            <div className="actions">
              <button type="button" onClick={onRetry} data-testid="retry-brief">
                Try again
              </button>
            </div>
          </NoticeState>
          <FindingsLink requestId={requestId} />
          {BACK}
        </>
      );
    case 'refused':
      return (
        <>
          <NoticeState kind="brief_unavailable" title="This brief is not available to you">
            <p>Fixora is not showing this brief to you.</p>
          </NoticeState>
          {BACK}
        </>
      );
    case 'unreadable':
      return (
        <>
          <NoticeState kind="brief_unreadable" title="The brief could not be shown">
            <p>Fixora sent an answer this app cannot show safely. Nothing from it is displayed.</p>
            <div className="actions">
              <button type="button" onClick={onRetry} data-testid="retry-brief">
                Try again
              </button>
            </div>
          </NoticeState>
          {BACK}
        </>
      );
  }
}

/** The brief of one request, read from the server on every visit. */
export function BriefScreen({ requestId }: { readonly requestId: string }) {
  const { api } = useServices();
  const valid = isRequestId(requestId);
  const { result, retry } = useLoad(
    (correlationId) =>
      valid
        ? loadBrief(api, requestId, correlationId)
        : Promise.resolve({
            ok: true as const,
            status: 200,
            replayed: false,
            correlationId,
            data: { kind: 'refused' } satisfies BriefAnswer,
          }),
    `brief:${requestId}`,
  );
  if (result.phase === 'loading') return <StateView state="loading" />;
  if (result.phase === 'error') {
    return (
      <>
        <StateView
          state={result.state}
          reference={result.failure.correlationId}
          onRetry={retry}
          alwaysRetry
        />
        {BACK}
      </>
    );
  }
  return <BriefBody answer={result.data} onRetry={retry} requestId={requestId} />;
}
