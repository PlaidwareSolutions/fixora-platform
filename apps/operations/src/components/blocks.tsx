'use client';

import {
  StateView,
  focusIsOwed,
  useAnnounced,
  useFocusIsOwed,
  useGiven,
} from '@fixora/staff-shell';
import { type ReactNode, useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { flushSync } from 'react-dom';

import { readableCode, whenText } from '../lib/words';
import { useShell } from '../lib/shell-context';
import { nothingFocused } from '../lib/use-confirm-focus';

/** The blocks the Operations screens are composed of. Presentation only: no block reads or decides. */

/** A read in flight, announced. */
export function Loading({ children }: { readonly children: ReactNode }) {
  return (
    <p role="status" className="loading">
      {children}
    </p>
  );
}

/** What the last command did, in a new object each time, so the same words twice are two answers. */
export interface DoneMessage {
  readonly text: string;
}

/** What the last command did, announced. */
export function Done({ message }: { readonly message: DoneMessage }) {
  const { text } = message;
  const words = useAnnounced(message);
  return (
    <p role="status" className="done" data-testid="done">
      <span style={words}>{text}</span>
    </p>
  );
}

const inField = (): boolean => document.activeElement?.matches('input, select, textarea') === true;

/**
 * `Done` on the page of one record. The command may have taken its own panel away (a closed case has
 * none), and a person who works by keyboard would be left at the top of the document. So once the
 * record is read again and nothing has the focus, the message takes it. A panel that is still there
 * takes it back, on its button or on its heading (`useConfirmFocus`), and nobody is moved. A panel may
 * wait longer than the record does, for a read of its own; the message waits until that is over.
 *
 * It is said once: by the focus when it takes it, else by the status, whose words are kept from a
 * screen reader until that is known. A person who looks at the page sees them at once.
 */
export function DoneHere({
  message,
  settled,
  far = false,
}: {
  readonly message: DoneMessage;
  /** The record was read again after the command. */
  readonly settled: boolean;
  /** The message takes the focus from the button too, and from nobody who fills in a field. */
  readonly far?: boolean;
}) {
  const { text } = message;
  const box = useRef<HTMLDivElement>(null);
  const words = useId();
  const [said, setSaid] = useState<
    { readonly answer: DoneMessage; readonly by: 'focus' | 'status' } | undefined
  >(undefined);
  const by = said?.answer === message ? said.by : undefined;
  const given = useGiven(by === 'status' ? message : undefined);
  const owed = useFocusIsOwed();
  useEffect(() => {
    if (!settled || by !== undefined || (owed && !far)) return;
    let live = true;
    queueMicrotask(() => {
      // owed since the page was drawn: this runs again when it no longer is
      if (!live || (!far && focusIsOwed())) return;
      const by = (far ? !inField() : nothingFocused()) ? 'focus' : 'status';
      // decided and done in one go: a field that is taken up in between would lose the focus again
      flushSync(() => {
        setSaid({ answer: message, by });
      });
    });
    return () => {
      live = false;
    };
  }, [message, settled, by, far, owed]);
  useLayoutEffect(() => {
    if (by === 'focus') box.current?.focus();
  }, [message, by]);
  return (
    <div
      ref={box}
      tabIndex={-1}
      {...(by === 'focus' ? { role: 'group', 'aria-labelledby': words } : {})}
    >
      <p role={by === 'focus' ? undefined : 'status'} className="done" data-testid="done">
        <span id={words} aria-hidden={by === 'focus' || given ? undefined : true}>
          {text}
        </span>
      </p>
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
