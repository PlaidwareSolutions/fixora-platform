'use client';

import Link from 'next/link';
import { useEffect, useRef, useState } from 'react';

import { useSessionStatus } from '../lib/app-context';
import { ROUTES } from '../lib/routes';

/**
 * What the app does, in three short pages. It says how Fixora works today and nothing more: offers
 * come one at a time, the homeowner gives the times, the server checks each step. It is opened from a
 * link and never by itself, and nothing remembers that it was seen.
 */
export const TOUR = Object.freeze([
  {
    icon: 'inbox',
    title: 'Welcome',
    lead: 'Work from Fixora reaches you as job offers.',
    points: [
      ['building', 'Your company invites you and is paid for the jobs you complete.'],
      ['shield', 'Fixora reviews your credentials before offers come to you.'],
      ['pin', 'An offer shows the trade, the ZIP code and when the homeowner is free.'],
    ],
  },
  {
    icon: 'calendar',
    title: 'From Offer to Booking',
    lead: 'Accept an offer while it is open, then set the visit time.',
    points: [
      ['clock', 'Each offer says how long it stays open. Declining is final, so you confirm it.'],
      ['calendar', 'You choose an arrival window inside the times the homeowner gave.'],
      ['history', 'Booked visits are on Schedule and Calendar, with a copy for your phone.'],
    ],
  },
  {
    icon: 'tools',
    title: 'Your workspace is ready.',
    lead: 'On the day, each job is a list of steps.',
    points: [
      ['route', 'Tap “On my way” and “Arrived” to keep the homeowner informed.'],
      ['camera', 'Record findings, agree the scope, take photos, then finish the job.'],
      ['sync', 'Findings written without a connection are kept here and sent later.'],
    ],
  },
] as const);

export function TourView({
  at,
  backHref,
  onGo,
  headingRef,
}: {
  readonly at: number;
  /** Where Skip and the last button lead. */
  readonly backHref: string;
  readonly onGo: (to: number) => void;
  readonly headingRef?: React.Ref<HTMLHeadingElement>;
}) {
  const page = TOUR[at] ?? TOUR[0];
  const last = at === TOUR.length - 1;
  return (
    <section className="tour" aria-labelledby="tour-title" data-testid="tour" data-page={at + 1}>
      <span className="tour-art" data-icon={page.icon} aria-hidden="true" />
      <h1 id="tour-title" tabIndex={-1} ref={headingRef}>
        {page.title}
      </h1>
      <p className="lead">{page.lead}</p>
      <ul className="plain tour-points">
        {page.points.map(([icon, text]) => (
          <li key={text}>
            <span className="icon-chip" data-icon={icon} aria-hidden="true" />
            <span>{text}</span>
          </li>
        ))}
      </ul>
      <p className="tour-place">
        <span className="tour-dots" aria-hidden="true">
          {TOUR.map((p, index) => (
            <span key={p.title} data-now={index === at ? 'true' : undefined} />
          ))}
        </span>
        <span className="footnote">
          Page {at + 1} of {TOUR.length}
        </span>
      </p>
      <div className="stacked">
        {last ? (
          <Link className="button" href={backHref} data-testid="tour-done">
            Done
          </Link>
        ) : (
          <button
            type="button"
            onClick={() => {
              onGo(at + 1);
            }}
            data-testid="tour-next"
          >
            Next
          </button>
        )}
        {at === 0 ? null : (
          <button
            type="button"
            className="quiet"
            onClick={() => {
              onGo(at - 1);
            }}
            data-testid="tour-back"
          >
            Back
          </button>
        )}
        {last ? null : (
          <Link className="pill" href={backHref} data-testid="tour-skip">
            Skip
          </Link>
        )}
      </div>
    </section>
  );
}

export function Tour() {
  const status = useSessionStatus();
  const [at, setAt] = useState(0);
  const [moved, setMoved] = useState(0);
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    if (moved > 0) heading.current?.focus();
  }, [moved]);
  const signedIn = status === 'signed_in' || status === 'session_expired';
  return (
    <TourView
      at={at}
      backHref={signedIn ? ROUTES.home : ROUTES.entry}
      headingRef={heading}
      onGo={(to) => {
        setAt(to);
        setMoved((n) => n + 1);
      }}
    />
  );
}
