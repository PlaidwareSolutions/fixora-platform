'use client';

import Link from 'next/link';
import { useEffect, useRef, useState } from 'react';

import {
  type CalendarVisit,
  type Day,
  addDays,
  calendarVisits,
  dayOf,
  dayText,
  firstDay,
  isNearDay,
  nextVisitDay,
  todayZone,
  weekOf,
} from '../../lib/calendar/days';
import { isOver } from '../../lib/tracking/appointment-view';
import { calendarFile, calendarFileName } from '../../lib/calendar/file';
import { ROUTES } from '../../lib/routes';
import { statusWords, tradeName } from '../../lib/services/words';
import { windowLabel } from '../booking/booking-views';
import { Protected } from '../protected';
import { ServicesNotRead } from '../services/not-read';
import { ServicesOfHomes } from '../services/of-homes';
import { type Part, StaleParts } from '../stale-parts';

const HEADING = 'Your calendar';
const FULL: Intl.DateTimeFormatOptions = { weekday: 'long', month: 'long', day: 'numeric' };

/** Hands the file to the browser, which asks the person or saves it; the link never enters the page. */
function save(visit: CalendarVisit): void {
  const url = URL.createObjectURL(
    new Blob([calendarFile(visit, new Date())], { type: 'text/calendar;charset=utf-8' }),
  );
  const link = document.createElement('a');
  link.href = url;
  link.download = calendarFileName(visit);
  link.click();
  setTimeout(() => {
    URL.revokeObjectURL(url);
  }, 10_000);
}

function VisitCard({
  visit,
  onSave,
}: {
  readonly visit: CalendarVisit;
  readonly onSave: (visit: CalendarVisit) => void;
}) {
  return (
    <li className="card" data-testid="calendar-visit">
      <h3>{tradeName(visit.row.tradeCode)}</h3>
      <p>
        <span
          className="chip"
          // the good colour is for a visit still to come or under way
          data-tone={visit.row.visit === 'scheduled' && isOver(visit.window) ? undefined : 'good'}
        >
          {statusWords(visit.row)}
        </span>
      </p>
      <p>
        <strong>{windowLabel(visit.window, visit.zone)}</strong>
      </p>
      <p className="help">{visit.row.home.address}</p>
      <p className="actions">
        <Link href={ROUTES.diagnoseRequest(visit.requestId)} className="button">
          View service
        </Link>
        <button
          type="button"
          className="secondary"
          onClick={() => {
            onSave(visit);
          }}
        >
          Save to my own calendar
        </button>
      </p>
      <p className="help">
        A saved copy does not change by itself. This page shows the current time.
      </p>
    </li>
  );
}

/** The week strip, the chosen day and its visits (the founder's mobile calendar). */
export function CalendarView({
  visits,
  today,
  incomplete = false,
  onSave = save,
}: {
  readonly visits: readonly CalendarVisit[];
  readonly today: Day;
  /** Something was not read: a day without a visit is then never said to be free. */
  readonly incomplete?: boolean;
  readonly onSave?: (visit: CalendarVisit) => void;
}) {
  const [chosen, setChosen] = useState<Day | undefined>(undefined);
  // what the date field holds while it is typed; the calendar moves once it is a date that can be meant
  const [typed, setTyped] = useState<string | undefined>(undefined);
  const day = chosen ?? firstDay(visits, today);
  const go = (to: Day) => {
    setChosen(to);
    setTyped(undefined);
  };
  const heading = useRef<HTMLHeadingElement>(null);
  const toHeading = useRef(false);
  useEffect(() => {
    if (!toHeading.current) return;
    toHeading.current = false;
    heading.current?.focus();
  }, [day]);
  const next = nextVisitDay(visits, day);
  const ofDay = visits.filter((visit) => visit.day === day);
  const count = (one: Day) => visits.filter((visit) => visit.day === one).length;
  return (
    <>
      <section className="card" aria-label="Choose a day">
        <div className="calendar-head">
          <button
            type="button"
            className="secondary"
            onClick={() => {
              go(addDays(day, -7));
            }}
          >
            <span aria-hidden="true">‹</span>
            <span className="unseen">Previous week</span>
          </button>
          <strong data-testid="calendar-month">
            {dayText(day, { month: 'long', year: 'numeric' })}
          </strong>
          <button
            type="button"
            className="secondary"
            onClick={() => {
              go(addDays(day, 7));
            }}
          >
            <span aria-hidden="true">›</span>
            <span className="unseen">Next week</span>
          </button>
        </div>
        <ul className="calendar-week">
          {weekOf(day).map((one) => {
            const visitsThen = count(one);
            return (
              <li key={one}>
                <button
                  type="button"
                  className="secondary"
                  aria-pressed={one === day}
                  aria-current={one === today ? 'date' : undefined}
                  data-visits={visitsThen > 0}
                  onClick={() => {
                    go(one);
                  }}
                >
                  <span aria-hidden="true">{dayText(one, { weekday: 'narrow' })}</span>
                  <span aria-hidden="true" className="calendar-day">
                    {dayText(one, { day: 'numeric' })}
                  </span>
                  <span className="unseen">
                    {dayText(one, FULL)}
                    {visitsThen === 0
                      ? ''
                      : `, ${String(visitsThen)} visit${visitsThen === 1 ? '' : 's'}`}
                  </span>
                </button>
              </li>
            );
          })}
        </ul>
        <div className="calendar-jump">
          <p>
            <label htmlFor="calendar-date">Go to a date</label>
            <input
              id="calendar-date"
              type="date"
              value={typed ?? day}
              onChange={(event) => {
                const { value } = event.target;
                setTyped(value);
                if (isNearDay(value, today)) setChosen(value);
              }}
              onBlur={() => {
                setTyped(undefined);
              }}
            />
          </p>
          <p className="actions">
            <button
              type="button"
              className="secondary"
              onClick={() => {
                go(today);
              }}
            >
              Today
            </button>
            {next === undefined ? null : (
              <button
                type="button"
                className="secondary"
                onClick={() => {
                  // the last visit takes this button away: the focus goes to the day it leads to
                  toHeading.current = nextVisitDay(visits, next) === undefined;
                  go(next);
                }}
              >
                Next visit
              </button>
            )}
          </p>
        </div>
      </section>
      <section aria-labelledby="calendar-chosen">
        <h2 id="calendar-chosen" ref={heading} tabIndex={-1} aria-live="polite">
          {dayText(day, FULL)}
        </h2>
        {ofDay.length === 0 ? (
          <div className="empty" data-testid="calendar-empty" role="status">
            <span className="icon-chip" data-icon="calendar" aria-hidden="true" />
            <p>
              {incomplete
                ? 'Not everything could be read, so a visit you booked may be missing on this day.'
                : visits.length === 0
                  ? 'You have not booked a visit that is still open.'
                  : 'No open visit on this day.'}
            </p>
            <p>
              <Link href={ROUTES.services}>See your open services</Link>
            </p>
            <p>
              <Link href={ROUTES.history}>See finished work</Link>
            </p>
          </div>
        ) : (
          <ul className="calendar-visits">
            {ofDay.map((visit) => (
              <VisitCard key={visit.requestId} visit={visit} onSave={onSave} />
            ))}
          </ul>
        )}
      </section>
    </>
  );
}

export function CalendarContent({
  visits,
  today,
  parts,
  notRead,
  mayHaveOlder,
  onRetry,
}: {
  readonly visits: readonly CalendarVisit[];
  readonly today: Day;
  readonly parts: readonly Part[];
  readonly notRead: boolean;
  readonly mayHaveOlder: boolean;
  readonly onRetry?: () => void;
}) {
  return (
    <>
      <div className="page-head">
        <div>
          <h1>{HEADING}</h1>
          <p className="lead">
            The open visits you booked, in all your homes. A visit someone else in your household
            booked is not shown here.
          </p>
        </div>
      </div>
      <StaleParts parts={parts} />
      {notRead ? <ServicesNotRead onRetry={onRetry} /> : null}
      <CalendarView visits={visits} today={today} incomplete={notRead || mayHaveOlder} />
      {mayHaveOlder ? (
        <p>
          This page shows visits for the newest problems of each home. A visit for an older one may
          be missing.
        </p>
      ) : null}
    </>
  );
}

export function CalendarPage() {
  return (
    <Protected>
      <ServicesOfHomes heading={HEADING}>
        {({ view, properties, parts, retry }) => (
          <CalendarContent
            visits={calendarVisits(view)}
            today={dayOf(new Date(), todayZone(properties))}
            parts={parts}
            notRead={view.notRead}
            mayHaveOlder={view.mayHaveOlder}
            onRetry={retry}
          />
        )}
      </ServicesOfHomes>
    </Protected>
  );
}
