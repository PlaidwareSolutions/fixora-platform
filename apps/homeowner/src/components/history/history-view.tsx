'use client';

import Link from 'next/link';

import {
  type HistoryEntry,
  correctedCount,
  correctedSentence,
  currentOf,
  provenanceLabel,
  statesEmpty,
  tradeLabel,
} from '../../lib/history/read';
import { HISTORY_WORDS } from '../../lib/history/words';
import { formatInstant } from '../../lib/property-dashboard/time';
import { ROUTES } from '../../lib/routes';

/**
 * The presentational pieces of the service-history screen (FIX-HO-015 plan D-12 to D-16): props in,
 * markup out. Every sentence comes from `lib/history/words.ts`. Each technician record carries its
 * provenance label as text; only current records are listed (the server's `status`) and the count of
 * corrected ones is said, so nothing is dropped silently. No price, payment, estimate or photo exists
 * here (W7-C10; OD-W7-09 placeholder).
 */

function When({
  label,
  at,
  zone,
}: {
  readonly label: string;
  readonly at: string;
  readonly zone: string | null;
}) {
  return (
    <p className="help">
      {label}: <time dateTime={at}>{formatInstant(at, zone)}</time>
    </p>
  );
}

function RecordText({ text }: { readonly text: string | null }) {
  return text === null ? (
    <p data-testid="history-text-unavailable">{HISTORY_WORDS.textUnavailable}</p>
  ) : (
    <p className="scope-words" data-testid="history-record-text">
      {text}
    </p>
  );
}

/** The label as text, with the FIX-HO-003 border pattern (double for confirmed): never colour alone. */
function Provenance({ sourceType }: { readonly sourceType: string }) {
  const confirmed = sourceType === 'TECHNICIAN_CONFIRMED';
  return (
    <p className="prov">
      <span
        className={`prov-label ${confirmed ? 'prov-confirmed' : 'prov-neutral'}`}
        data-testid="history-provenance"
      >
        {provenanceLabel(sourceType)}
      </span>
    </p>
  );
}

export function HistoryEntryView({
  entry,
  zone,
}: {
  readonly entry: HistoryEntry;
  readonly zone: string | null;
}) {
  const headingId = `history-entry-${entry.workOrderId}`;
  const findings = currentOf(entry.findings);
  const parts = currentOf(entry.parts);
  const [outcome] = currentOf(entry.outcomes);
  const corrected = correctedSentence(correctedCount(entry));
  const completed = formatInstant(entry.completedAt, zone);
  return (
    <li data-testid="history-entry">
      <article aria-labelledby={headingId}>
        <h2 id={headingId}>
          {HISTORY_WORDS.completed} <time dateTime={entry.completedAt}>{completed}</time>
        </h2>
        <Provenance sourceType={entry.sourceType} />
        <p data-testid="history-trade">{tradeLabel(entry.tradeCode)}</p>
        <h3 id={`${headingId}-findings`}>{HISTORY_WORDS.findingsHeading}</h3>
        {findings.length === 0 ? (
          <p>{HISTORY_WORDS.noFindings}</p>
        ) : (
          <ul aria-labelledby={`${headingId}-findings`} className="entries">
            {findings.map((finding) => (
              <li key={finding.id} data-testid="history-finding">
                <RecordText text={finding.text} />
                <Provenance sourceType={finding.sourceType} />
                <When label={HISTORY_WORDS.observed} at={finding.observedAt} zone={zone} />
              </li>
            ))}
          </ul>
        )}
        <h3 id={`${headingId}-parts`}>{HISTORY_WORDS.partsHeading}</h3>
        {parts.length === 0 ? (
          <p>{HISTORY_WORDS.noParts}</p>
        ) : (
          <ul aria-labelledby={`${headingId}-parts`} className="entries">
            {parts.map((part) => (
              <li key={part.id} data-testid="history-part">
                <RecordText text={part.text} />
                <p>
                  {HISTORY_WORDS.quantity}: {part.quantity}
                </p>
                <Provenance sourceType={part.sourceType} />
                <When label={HISTORY_WORDS.installed} at={part.installedAt} zone={zone} />
              </li>
            ))}
          </ul>
        )}
        <h3>{HISTORY_WORDS.outcomeHeading}</h3>
        {outcome === undefined ? (
          <p>{HISTORY_WORDS.noOutcome}</p>
        ) : (
          <div data-testid="history-outcome">
            {outcome.summary === null ? (
              <p>{HISTORY_WORDS.outcomeWithoutSummary}</p>
            ) : (
              <p className="scope-words">{outcome.summary}</p>
            )}
            <When label={HISTORY_WORDS.recorded} at={outcome.recordedAt} zone={zone} />
          </div>
        )}
        {corrected === null ? null : <p data-testid="history-corrected">{corrected}</p>}
        <p>
          <Link
            href={ROUTES.serviceComplete(entry.requestId)}
            data-testid="history-work-link"
            aria-label={`${HISTORY_WORDS.seeWork}, ${HISTORY_WORDS.completed.toLowerCase()} ${completed}`}
          >
            {HISTORY_WORDS.seeWork}
          </Link>
        </p>
      </article>
    </li>
  );
}

export function HistoryList({
  entries,
  zone,
  more,
  onOlder,
}: {
  readonly entries: readonly HistoryEntry[];
  readonly zone: string | null;
  readonly more: boolean;
  readonly onOlder: () => void;
}) {
  return (
    <>
      {entries.length === 0 ? (
        statesEmpty(entries.length, more) ? (
          <section className="empty">
            <span aria-hidden="true" className="icon-chip" data-icon="history" />
            <p data-testid="history-empty">{HISTORY_WORDS.empty}</p>
          </section>
        ) : null
      ) : (
        <ul
          aria-label={HISTORY_WORDS.pageHeading}
          data-testid="history-list"
          className="plain-list"
        >
          {entries.map((entry) => (
            <HistoryEntryView key={entry.workOrderId} entry={entry} zone={zone} />
          ))}
        </ul>
      )}
      {more ? (
        <p>
          <button className="secondary" type="button" data-testid="history-older" onClick={onOlder}>
            {HISTORY_WORDS.showOlder}
          </button>
        </p>
      ) : null}
    </>
  );
}

export function HistoryUnreadable({ onRetry }: { readonly onRetry: () => void }) {
  return (
    <section role="alert" data-testid="history-unreadable">
      <p>{HISTORY_WORDS.unreadable}</p>
      <button className="secondary" type="button" onClick={onRetry}>
        {HISTORY_WORDS.tryAgain}
      </button>
    </section>
  );
}

export function HistoryStale({ onRetry }: { readonly onRetry: () => void }) {
  return (
    <p className="notice stale" role="status" data-testid="history-stale">
      {HISTORY_WORDS.stale}{' '}
      <button className="secondary" type="button" onClick={onRetry}>
        {HISTORY_WORDS.tryAgain}
      </button>
    </p>
  );
}
