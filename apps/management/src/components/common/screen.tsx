'use client';

import Link from 'next/link';
import type { ReactNode } from 'react';

import { useOpen } from '../../lib/use-open';
import { NotForRealData } from './not-for-real-data';

/** The parts every Management screen is composed of. Presentation only. */

/**
 * The top of a screen: the way back, its name, one sentence about it, the quiet "read again", and
 * two closed disclosures: that this is a test version, and what else there is to know.
 */
export function ScreenHead({
  title,
  kind,
  code,
  lead,
  back,
  again,
  about,
  aboutTitle = 'About this page',
}: {
  readonly title: ReactNode;
  /** What the record is, over its name: "Policy", "Account". */
  readonly kind?: string | undefined;
  /** The record's own name in the system, small under the plain one. */
  readonly code?: string | undefined;
  readonly lead: ReactNode;
  readonly back?: { readonly href: string; readonly label: string } | undefined;
  /** Reads the screen again. */
  readonly again?:
    | { readonly label: string; readonly onClick: () => void; readonly disabled: boolean }
    | undefined;
  /** The explanations not everybody needs. */
  readonly about?: ReactNode;
  readonly aboutTitle?: string;
}) {
  return (
    <>
      {back === undefined ? null : (
        <p className="back">
          <Link href={back.href}>{back.label}</Link>
        </p>
      )}
      <div className="page-head">
        <div>
          {kind === undefined ? null : <p className="kind">{kind}</p>}
          <h1>{title}</h1>
          {code === undefined ? null : <code className="raw">{code}</code>}
          <p className="lead">{lead}</p>
        </div>
        {again === undefined ? null : (
          <div className="actions">
            <button
              type="button"
              className="secondary again"
              onClick={again.onClick}
              disabled={again.disabled}
            >
              {again.label}
            </button>
          </div>
        )}
      </div>
      <div className="head-notes">
        <NotForRealData />
        {about === undefined ? null : (
          <details className="more" data-about>
            <summary>{aboutTitle}</summary>
            {about}
          </details>
        )}
      </div>
    </>
  );
}

/** A read under way: the words for everyone, and the shape of what is coming. */
export function Reading({ children }: { readonly children: ReactNode }) {
  return (
    <>
      <p role="status">{children}</p>
      <div className="waiting" aria-hidden="true">
        <span />
        <span />
        <span />
      </div>
    </>
  );
}

/** Nothing to show: a picture, what it means, and the way on. */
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
    <div className="empty">
      <span className="icon-chip" data-icon={icon} aria-hidden="true" />
      <p className="empty-title">{title}</p>
      {children === undefined ? null : <p>{children}</p>}
    </div>
  );
}

/** A table that may be wider than its place: it scrolls there, by keyboard too. */
export function TableWrap({
  label,
  stack = false,
  children,
}: {
  readonly label: string;
  /** On a phone each row is shown as a small card, every cell under its `data-label`. */
  readonly stack?: boolean;
  readonly children: ReactNode;
}) {
  return (
    <div
      className={stack ? 'table-wrap stack' : 'table-wrap'}
      role="region"
      aria-label={label}
      tabIndex={0}
    >
      {children}
    </div>
  );
}

/** The changes that can be made to one record: one card, one line each until opened. */
export function Changes({
  label,
  children,
}: {
  readonly label: string;
  readonly children: ReactNode;
}) {
  return (
    <div className="changes" role="group" aria-label={label}>
      {children}
    </div>
  );
}

/** One tool that is not a command (a lookup, a simulation): one line until opened. */
export function Fold({
  id,
  title,
  testId,
  children,
}: {
  readonly id: string;
  readonly title: string;
  readonly testId?: string | undefined;
  readonly children: ReactNode;
}) {
  const { open, onToggle } = useOpen(`fold:${id}`);
  return (
    <section className="action" aria-labelledby={`${id}-heading`} data-testid={testId}>
      <details open={open} onToggle={onToggle}>
        <summary>
          <h2 id={`${id}-heading`}>{title}</h2>
        </summary>
        <div className="action-body">{children}</div>
      </details>
    </section>
  );
}
