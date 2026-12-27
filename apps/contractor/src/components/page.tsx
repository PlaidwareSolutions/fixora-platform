'use client';

import Link from 'next/link';
import type { ReactNode } from 'react';

import { ROUTES } from '../lib/routes';
import { StateView } from './state-view';

/**
 * The parts every screen of the app is composed of: its top, its empty state, an explanation that
 * stays closed until asked for, and the refusal of a whole page. Presentation only (props in, markup
 * out); the look is the design system's `workspace.css` and the app's `screens.css`.
 */

/** A quiet way back, above the name of the page it belongs to. */
export function BackLink({ href, label }: { readonly href: string; readonly label: string }) {
  return (
    <Link href={href} className="back-link action-link">
      {label}
    </Link>
  );
}

/** The top of a screen: its name, one line about it and what can be done here. */
export function PageHead({
  title,
  lead,
  back,
  children,
}: {
  readonly title: ReactNode;
  readonly lead?: ReactNode;
  readonly back?: { readonly href: string; readonly label: string };
  readonly children?: ReactNode;
}) {
  return (
    <>
      {back === undefined ? null : <BackLink {...back} />}
      <div className="page-head">
        <div>
          <h1>{title}</h1>
          {lead === undefined ? null : <p className="lead">{lead}</p>}
        </div>
        {children === undefined ? null : <div className="actions">{children}</div>}
      </div>
    </>
  );
}

/** Nothing to show, as an answer: a picture, what it means and the way on. */
export function Empty({
  icon,
  title,
  children,
}: {
  readonly icon: string;
  readonly title: string;
  readonly children?: ReactNode;
}) {
  return (
    <section className="empty" data-state="empty" role="status" aria-live="polite">
      <span className="icon-chip" data-icon={icon} aria-hidden="true" />
      <h2>{title}</h2>
      {children}
    </section>
  );
}

/**
 * A form that adds to the list above it, closed until asked for, so the list is what the page shows.
 * The form stays mounted and keeps its input when the panel is closed again.
 */
export function AddPanel({
  title,
  headingLevel = 2,
  children,
}: {
  readonly title: string;
  readonly headingLevel?: 2 | 3;
  readonly children: ReactNode;
}) {
  const Heading = headingLevel === 3 ? 'h3' : 'h2';
  return (
    <details className="card add" data-testid="add-panel">
      <summary>
        <span className="icon-chip" data-icon="add" aria-hidden="true" />
        <Heading>{title}</Heading>
      </summary>
      {children}
    </details>
  );
}

/** The form of one renewal, in the place of the closed "Add" panel while it is open. */
export function RenewPanel({
  title,
  headingLevel = 2,
  children,
}: {
  readonly title: string;
  readonly headingLevel?: 2 | 3;
  readonly children: ReactNode;
}) {
  const Heading = headingLevel === 3 ? 'h3' : 'h2';
  return (
    <div className="card" data-testid="renew-panel">
      <Heading>{title}</Heading>
      {children}
    </div>
  );
}

/** The action of a row that opens its renewal. Its id lets Cancel put the focus back on it. */
export function RenewButton({
  recordId,
  name,
  busy,
  onRenew,
}: {
  readonly recordId: string;
  readonly name: string;
  /** A form is being sent: its answer is awaited in sight before another one opens. */
  readonly busy: boolean;
  readonly onRenew: () => void;
}) {
  return (
    <button
      type="button"
      className="secondary"
      id={renewButtonId(recordId)}
      aria-label={`Renew ${name}`}
      aria-disabled={busy ? true : undefined}
      onClick={() => {
        if (!busy) onRenew();
      }}
    >
      Renew
    </button>
  );
}
const renewButtonId = (recordId: string): string => `renew-${recordId}`;
/** Puts the focus back on the button that opened a renewal. */
export function focusRenewButton(recordId: string): void {
  document.getElementById(renewButtonId(recordId))?.focus();
}

/** What was just saved. It takes the focus, since the form that had it is gone. */
export function SavedNote({ name }: { readonly name: string }) {
  return (
    <p className="done" tabIndex={-1} ref={focusOnMount} data-testid="saved">
      {name} is recorded. It has not been reviewed.
    </p>
  );
}

/**
 * Puts the focus on an element when it appears. For a step that takes the place of the button that
 * opened it: without this the focus falls to the page and nothing is announced. Used as a `ref`, so it
 * runs once when the element is mounted.
 */
export function focusOnMount(element: HTMLElement | null): void {
  element?.focus();
}

/** A refusal of a whole page and, under it, the way back. */
export function WithWayBack({ children }: { readonly children: ReactNode }) {
  return (
    <>
      {children}
      <p>
        <Link href={ROUTES.dashboard}>Back to the dashboard</Link>
      </p>
    </>
  );
}

/** A whole page this account may not open: the shared refusal, as the page's name, and the way back. */
export function RefusedPage() {
  return (
    <WithWayBack>
      <StateView state="forbidden" headingLevel={1} />
    </WithWayBack>
  );
}
