'use client';

import { PageTitle, RefreshButton } from '@fixora/staff-shell';
import Link from 'next/link';
import type { ReactNode } from 'react';

import { useOpen } from '../../lib/use-open';

/** The parts every Management screen is composed of. Presentation only. */

/**
 * The top of a screen: the way back, its name, one sentence about it, the quiet "Refresh", and what
 * else there is to know, closed. That this is a test version is said once, by the shell.
 */
export function ScreenHead({
  title,
  tab,
  kind,
  code,
  lead,
  guard,
  back,
  again,
  about,
  aboutTitle = 'About this page',
}: {
  readonly title: string;
  /** The browser's title, where the name on the page is a record's own text. */
  readonly tab?: string;
  /** What the record is, over its name: "Policy", "Account". */
  readonly kind?: string | undefined;
  /** The record's own name in the system, small under the plain one. */
  readonly code?: string | undefined;
  readonly lead: ReactNode;
  /** A warning that protects someone: always open, never in the disclosure. */
  readonly guard?: ReactNode;
  readonly back?: { readonly href: string; readonly label: string } | undefined;
  /** Reads the screen again: "Refresh", named for who only hears it ("Refresh the policies"). */
  readonly again?:
    | {
        readonly what: string;
        readonly onClick: () => void;
        readonly reading: boolean;
        /** The last read failed; the screen says why. */
        readonly failed: boolean;
      }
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
          <PageTitle name={tab ?? title} />
          <h1>{title}</h1>
          {code === undefined ? null : <code className="raw">{code}</code>}
          <p className="lead">{lead}</p>
          {guard === undefined ? null : (
            <p className="guard" data-testid="guard">
              {guard}
            </p>
          )}
        </div>
        {again === undefined ? null : (
          <div className="actions">
            <RefreshButton
              className="secondary again"
              label={`Refresh ${again.what}`}
              busy={again.reading}
              failed={again.failed}
              onRefresh={again.onClick}
            />
          </div>
        )}
      </div>
      {about === undefined ? null : (
        <details className="more about" data-about>
          <summary>{aboutTitle}</summary>
          {about}
        </details>
      )}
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

/** The system's own codes behind the plain names of one record, for who needs them: closed. */
export function Codes({
  title = 'Codes',
  items,
}: {
  readonly title?: string;
  readonly items: readonly { readonly name: string; readonly code: string }[];
}) {
  const once = items.filter(
    (item, index) => items.findIndex((other) => other.code === item.code) === index,
  );
  return (
    <details className="more codes" data-codes>
      <summary>{title}</summary>
      <ul>
        {once.map(({ name, code }) => (
          <li key={code}>
            {name}: <code>{code}</code>
          </li>
        ))}
      </ul>
    </details>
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
