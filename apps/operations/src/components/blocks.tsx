'use client';

import { StateView, useAnnounced } from '@fixora/staff-shell';
import { type ReactNode, useEffect, useRef } from 'react';

import { readableCode, whenText } from '../lib/words';
import { useShell } from '../lib/shell-context';
import { takeFocus } from '../lib/use-confirm-focus';

/** The blocks the Operations screens are composed of. Presentation only: no block reads or decides. */

/** A read in flight, announced. */
export function Loading({ children }: { readonly children: ReactNode }) {
  return (
    <p role="status" className="loading">
      {children}
    </p>
  );
}

/** What the last command did, announced. */
export function Done({ children }: { readonly children: string }) {
  const words = useAnnounced();
  return (
    <p role="status" className="done" data-testid="done">
      <span style={words}>{children}</span>
    </p>
  );
}

/** What the last command did, in a new object each time, so the same words twice are two answers. */
export interface DoneMessage {
  readonly text: string;
}

/**
 * `Done` on the page of one record. The command may have taken its own button away (a closed case
 * has none), and a person who works by keyboard would be left at the top of the document. So once the
 * record is read again and nothing has the focus, the message takes it. A button that is still there
 * has taken it back by then (`useConfirmFocus`), and nobody is moved away from where they are.
 */
export function DoneHere({
  message,
  settled,
}: {
  readonly message: DoneMessage;
  /** The record was read again after the command. */
  readonly settled: boolean;
}) {
  const box = useRef<HTMLDivElement>(null);
  const answered = useRef<DoneMessage | undefined>(undefined);
  useEffect(() => {
    if (!settled || answered.current === message) return;
    answered.current = message;
    takeFocus(box.current);
  }, [message, settled]);
  return (
    <div ref={box} tabIndex={-1}>
      <Done>{message.text}</Done>
    </div>
  );
}

/** Nothing to show: a picture, what it means, and the way on. */
export function Empty({
  icon,
  testId,
  announced = false,
  more,
  children,
}: {
  readonly icon: string;
  readonly testId?: string;
  /** The text answers what the person just did, so it is said when it appears. */
  readonly announced?: boolean;
  readonly more?: ReactNode;
  readonly children: ReactNode;
}) {
  return (
    <div className="empty">
      <span className="icon-chip" data-icon={icon} aria-hidden="true" />
      <p data-testid={testId} role={announced ? 'status' : undefined}>
        {children}
      </p>
      {more}
    </div>
  );
}

/** A time as a person writes it; the machine's own value stays on the element. */
export function When({ iso }: { readonly iso: string }) {
  return <time dateTime={iso}>{whenText(iso)}</time>;
}

/** A closed value of the server in plain words, with the code beside it for search and support. */
export function Coded({
  code,
  words = readableCode(code),
}: {
  readonly code: string;
  /** The screen's own words for the code, when the code alone says too little. */
  readonly words?: string;
}) {
  // a value that is no code, or an abbreviation, is said once
  if (words === code) return <code>{code}</code>;
  return (
    <span className="coded">
      {words} <code>{code}</code>
    </span>
  );
}

/** One fact of a record: a quiet label over its value. */
export function Fact({
  label,
  testId,
  children,
}: {
  readonly label: string;
  readonly testId?: string;
  readonly children: ReactNode;
}) {
  return (
    <div>
      <dt>{label}</dt>
      <dd data-testid={testId}>{children}</dd>
    </div>
  );
}

/**
 * A list of records with real columns. On a phone each row is one card with its labels, so the roles
 * are written out: a changed `display` must not cost the table its meaning.
 */
export function Records({
  label,
  caption,
  columns,
  testId,
  children,
}: {
  /** The accessible name of the scrolling region. */
  readonly label: string;
  readonly caption?: string;
  readonly columns: readonly string[];
  readonly testId?: string;
  readonly children: ReactNode;
}) {
  return (
    <div className="table-wrap records" role="region" tabIndex={0} aria-label={label}>
      <table role="table" data-testid={testId}>
        {caption === undefined ? null : <caption>{caption}</caption>}
        <thead role="rowgroup">
          <tr role="row">
            {columns.map((column) => (
              <th key={column} scope="col" role="columnheader">
                {column}
              </th>
            ))}
          </tr>
        </thead>
        <tbody role="rowgroup">{children}</tbody>
      </table>
    </div>
  );
}

/** The cell that names the row. */
export function RowHead({ children }: { readonly children: ReactNode }) {
  return (
    <th scope="row" role="rowheader">
      {children}
    </th>
  );
}

export function Cell({
  label,
  children,
}: {
  readonly label: string;
  readonly children: ReactNode;
}) {
  return (
    <td role="cell" data-label={label}>
      {children}
    </td>
  );
}

/** The missing second factor in place of a page, with the gate's own way to enter the code. */
export function SecondFactorNeeded({
  reference,
  onRetry,
}: {
  readonly reference: string;
  /** Reads the page again beside the gate's question: the code may have been entered elsewhere. */
  readonly onRetry?: () => void;
}) {
  const { retryAccess } = useShell();
  return (
    <>
      <StateView state="second_factor_required" reference={reference} />
      {retryAccess === undefined ? null : (
        // HIGH review m-4: the gate's own second-factor flow, not a reload; drafts sit above the gate
        <button
          type="button"
          onClick={() => {
            onRetry?.();
            retryAccess();
          }}
        >
          Enter the code
        </button>
      )}
    </>
  );
}

/**
 * The page of one record: its facts beside the work on a wide window, before it on a phone (and in
 * the order a screen reader meets them), and what else belongs to it last.
 */
export function Bench({
  facts,
  more,
  children,
}: {
  readonly facts: ReactNode;
  readonly more?: ReactNode;
  readonly children: ReactNode;
}) {
  return (
    <div className="bench">
      <div className="bench-facts">{facts}</div>
      <div className="bench-main">{children}</div>
      {more === undefined ? null : <div className="bench-more">{more}</div>}
    </div>
  );
}
