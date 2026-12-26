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

/** An explanation not everybody needs; its summary already says the essential part. */
export function More({
  summary,
  testId,
  children,
}: {
  readonly summary: string;
  readonly testId?: string;
  readonly children: ReactNode;
}) {
  return (
    <details className="more" data-testid={testId}>
      <summary>{summary}</summary>
      {children}
    </details>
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

/** A whole page this account may not open: the shared refusal, as the page's name, and the way back. */
export function RefusedPage() {
  return (
    <>
      <StateView state="forbidden" headingLevel={1} />
      <p>
        <Link href={ROUTES.dashboard}>Back to the dashboard</Link>
      </p>
    </>
  );
}
