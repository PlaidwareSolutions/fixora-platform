'use client';

import Link from 'next/link';
import { type RefObject, useCallback, useEffect, useRef, useState } from 'react';

import { useServices } from '../lib/app-context';
import { calendarFile } from '../lib/calendar-file';
import { ROUTES } from '../lib/routes';
import { useVisits } from '../lib/use-visits';
import {
  type BookedVisit,
  type CopiedVisit,
  type VisitsAnswer,
  COPY_WARNING,
  bookedVisits,
  entryOf,
  stillBooked,
  tradeText,
} from '../lib/visits';
import {
  addDays,
  addMonths,
  dayNumber,
  dayTitle,
  monthOf,
  monthTitle,
  nextDay,
  weekOf,
  weekdayName,
} from '../lib/week';
import { clockRangeIn, localDateKey } from '../lib/zoned-time';
import { ScheduleBlocked, StateChip, VisitsFreshness, VisitsNote } from './appointments';
import { Sheet } from './sheet';
import { StateView } from './state-view';
import { TimeRange } from './time-range';

const tradeOf = (visit: BookedVisit): string =>
  visit.tradeCode === null ? 'Visit' : tradeText(visit.tradeCode);

/**
 * One week of days, or the whole month once the month's name is tapped: a dot under each day with a
 * visit, and what each day is called aloud.
 */
export function WeekStrip({
  selected,
  today,
  busy,
  onSelect,
}: {
  readonly selected: string;
  readonly today: string;
  readonly busy: ReadonlySet<string>;
  readonly onSelect: (day: string) => void;
}) {
  const [whole, setWhole] = useState(false);
  const step = (way: 1 | -1): void => {
    onSelect(whole ? addMonths(selected, way) : addDays(selected, 7 * way));
  };
  const span = whole ? 'month' : 'week';
  return (
    <section className="card week" aria-label={whole ? 'Month' : 'Week'}>
      <div className="week-head">
        <button
          type="button"
          className="quiet round"
          data-way="back"
          onClick={() => {
            step(-1);
          }}
        >
          <span className="hidden-words">{`Previous ${span}`}</span>
        </button>
        <button
          type="button"
          className="plain-button"
          data-testid="month"
          aria-expanded={whole}
          onClick={() => {
            setWhole(!whole);
          }}
        >
          {monthTitle(selected)}
          <span className="hidden-words">, {whole ? 'show one week' : 'show the whole month'}</span>
        </button>
        <button
          type="button"
          className="quiet round"
          data-way="on"
          onClick={() => {
            step(1);
          }}
        >
          <span className="hidden-words">{`Next ${span}`}</span>
        </button>
      </div>
      <ul className="plain week-days" data-testid="week-days">
        {(whole ? monthOf(selected) : weekOf(selected)).map((day) => (
          <li key={day}>
            <button
              type="button"
              aria-pressed={day === selected}
              data-day={day}
              data-other={day.slice(0, 7) !== selected.slice(0, 7)}
              data-busy={busy.has(day)}
              data-today={day === today}
              onClick={() => {
                onSelect(day);
              }}
            >
              <span>{weekdayName(day)}</span> <strong>{dayNumber(day)}</strong>{' '}
              <span className="hidden-words">{`${monthTitle(day)}${day === today ? ', today' : ''}${busy.has(day) ? ', visit booked' : ''}`}</span>
            </button>
          </li>
        ))}
      </ul>
      <p className="week-foot">
        <button
          type="button"
          className="plain-button"
          onClick={() => {
            onSelect(today);
          }}
        >
          Today
        </button>
      </p>
    </section>
  );
}

/** One visit of the chosen day. No address, name or amount: the list reads carry none. */
export function VisitCard({
  visit,
  onCopy,
}: {
  readonly visit: BookedVisit;
  readonly onCopy: (visit: BookedVisit, from: HTMLElement) => void;
}) {
  const heading = `visit-${visit.appointment.id}`;
  return (
    <article className="profile" aria-labelledby={heading} data-testid="calendar-visit">
      <h3 id={heading}>{clockRangeIn(visit.startsAt, visit.endsAt, visit.zone)}</h3>
      <p>
        {tradeOf(visit)}
        {visit.postalCode === null ? '' : ` • ZIP ${visit.postalCode}`}
      </p>
      <p className="job-status">
        <StateChip state={visit.appointment.state} />
      </p>
      <div className="stacked">
        <Link
          className="button"
          href={`${ROUTES.schedule}/${encodeURIComponent(visit.appointment.id)}`}
          data-testid="view-visit"
        >
          View service
        </Link>
        <button
          type="button"
          className="quiet"
          data-testid="copy-visit"
          onClick={(event) => {
            onCopy(visit, event.currentTarget);
          }}
        >
          Add to phone calendar
        </button>
      </div>
    </article>
  );
}

/** Hands a file to the browser, which saves it or opens it in the phone's calendar. */
function saveFile(name: string, content: string): void {
  const url = URL.createObjectURL(new Blob([content], { type: 'text/calendar;charset=utf-8' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = name;
  link.click();
  // the browser has taken the file by the next turn or soon after; a minute is far beyond that
  setTimeout(() => {
    URL.revokeObjectURL(url);
  }, 60_000);
}

const VISIT_CHANGED = 'This visit changed. Check it here before you copy it.';

function CopySheet({
  visit,
  onClose,
  onDone,
  focusRef,
}: {
  /** The visit as last read; undefined when it changed meanwhile, and then no copy is made. */
  readonly visit: BookedVisit | undefined;
  readonly onClose: () => void;
  readonly onDone: (message: string) => void;
  readonly focusRef: RefObject<HTMLElement | null>;
}) {
  return (
    <Sheet
      state="copy_visit"
      titleId="copy-visit"
      title="Copy to phone calendar?"
      onDismiss={onClose}
      focusRef={focusRef}
    >
      <p role="status">
        {visit === undefined ? (
          VISIT_CHANGED
        ) : (
          <>
            <strong>Fixora • {tradeOf(visit)}</strong>
            <br />
            <TimeRange startsAt={visit.startsAt} endsAt={visit.endsAt} zone={visit.zone} />
          </>
        )}
      </p>
      <p>{COPY_WARNING}</p>
      <p className="stacked">
        <button
          type="button"
          data-testid="save-copy"
          onClick={() => {
            const now = Date.now();
            const file = visit === undefined ? undefined : calendarFile(entryOf(visit, now), now);
            if (visit === undefined || file === undefined) {
              onDone(VISIT_CHANGED);
              return;
            }
            saveFile(`fixora-visit-${visit.day}.ics`, file);
            onDone(
              'The calendar file is on its way to this device. Open it to add the visit to your calendar.',
            );
          }}
        >
          Get the calendar file
        </button>
        <button type="button" className="quiet" onClick={onClose}>
          Cancel
        </button>
      </p>
    </Sheet>
  );
}

/** The calendar of one answer: the week, the chosen day and its visits. */
export function WeekCalendar({
  answer,
  nowMs,
}: {
  readonly answer: Extract<VisitsAnswer, { kind: 'visits' }>;
  readonly nowMs: number;
}) {
  const [chosen, setChosen] = useState<string | undefined>(undefined);
  /** Which visit is being copied; what is shown and saved of it is the latest answer's. */
  const [copying, setCopying] = useState<CopiedVisit | undefined>(undefined);
  const [message, setMessage] = useState('');
  const focusRef = useRef<HTMLElement>(null);
  const openedBy = useRef<HTMLElement | null>(null);
  const dayRef = useRef<HTMLHeadingElement>(null);

  const booked = bookedVisits(answer.visits);
  const busy = new Set(booked.map((v) => v.day));
  const today = localDateKey(nowMs, answer.zone.id);
  // until the person picks a day: the next one with a visit, else today
  const selected = chosen ?? nextDay(busy, today, true) ?? today;
  const next = nextDay(busy, selected);
  const visits = booked.filter((v) => v.day === selected);

  const open = useCallback((visit: BookedVisit, from: HTMLElement) => {
    // the button itself: some browsers do not focus a button that is tapped
    openedBy.current = from;
    setMessage('');
    setCopying({ id: visit.appointment.id, startsAt: visit.startsAt, endsAt: visit.endsAt });
  }, []);
  const close = useCallback(() => {
    setCopying(undefined);
    // the button is gone with a visit that moved away or was cancelled: then the day it was on
    const from = openedBy.current;
    (from?.isConnected === true ? from : dayRef.current)?.focus();
  }, []);
  const select = useCallback((day: string) => {
    setMessage('');
    setChosen(day);
  }, []);
  useEffect(() => {
    if (copying !== undefined) focusRef.current?.focus();
  }, [copying]);

  return (
    <>
      <p className="footnote" data-testid="calendar-zone">
        Booked visits • {answer.zone.label}
      </p>
      <div className="split">
        <div>
          <WeekStrip selected={selected} today={today} busy={busy} onSelect={select} />
          {next === undefined ? null : (
            <p>
              <button
                type="button"
                className="quiet"
                data-testid="next-visit"
                onClick={() => {
                  select(next);
                }}
              >
                Jump to next visit
              </button>
            </p>
          )}
        </div>
        <section aria-labelledby="calendar-day-heading">
          <h2
            id="calendar-day-heading"
            aria-live="polite"
            data-testid="calendar-day-heading"
            tabIndex={-1}
            ref={dayRef}
          >
            {dayTitle(selected)}
          </h2>
          {visits.length === 0 ? (
            <p data-testid="calendar-empty">No visits booked on this day.</p>
          ) : (
            visits.map((visit) => (
              <VisitCard key={visit.appointment.id} visit={visit} onCopy={open} />
            ))
          )}
          <p role="status" className="footnote" data-testid="copy-message">
            {message}
          </p>
        </section>
      </div>
      {copying === undefined ? null : (
        <CopySheet
          visit={stillBooked(copying, booked)}
          onClose={close}
          onDone={(text) => {
            close();
            setMessage(text);
          }}
          focusRef={focusRef}
        />
      )}
    </>
  );
}

/** The week calendar: the same polled visits as the schedule. */
export function WeekCalendarScreen() {
  const { reporter } = useServices();
  const read = useVisits('/calendar');
  const { view } = read;

  const viewed = view.phase === 'ready';
  useEffect(() => {
    if (viewed) reporter.report({ kind: 'funnel', name: 'calendar_viewed', route: '/calendar' });
  }, [viewed, reporter]);

  if (view.phase === 'loading') return <StateView state="loading" />;
  if (view.phase === 'error') {
    return (
      <StateView state={view.state} reference={view.reference} onRetry={read.refresh} alwaysRetry />
    );
  }
  if (view.answer.kind === 'refused') {
    return (
      <>
        <ScheduleBlocked />
        <VisitsFreshness read={read} />
      </>
    );
  }
  return (
    <>
      <VisitsFreshness read={read} />
      <WeekCalendar answer={view.answer} nowMs={Math.max(read.updatedAt, read.failedAt ?? 0)} />
      <VisitsNote jobs={view.answer.jobs} />
    </>
  );
}
