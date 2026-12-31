'use client';

import { PageTitle } from '@fixora/staff-shell';
import Link from 'next/link';
import type { ReactNode } from 'react';

/**
 * The top of every screen: the way back, the name, the state in one word, one plain sentence
 * and what can be done here. Presentation only.
 */
export function PageHead({
  title,
  reference,
  tab,
  lead,
  back,
  state,
  children,
}: {
  readonly title: string;
  /** The short code of the record, small behind a title that is a name. */
  readonly reference?: string | undefined;
  /** What the browser's tab and history say instead of a title that is a record's own text. */
  readonly tab?: string | undefined;
  readonly lead?: ReactNode;
  readonly back?: { readonly href: string; readonly label: string };
  /** The record's state in the screen's own words, once it is read. */
  readonly state?: string | undefined;
  /** The actions of the page, on the right. */
  readonly children?: ReactNode;
}) {
  return (
    <div className="page-head">
      <div>
        {back === undefined ? null : (
          <p className="crumb">
            <Link href={back.href}>{back.label}</Link>
          </p>
        )}
        <div className="title-line">
          <PageTitle name={tab ?? title} />
          <h1>{title}</h1>
          {reference === undefined ? null : <span className="ref">{reference}</span>}
          {state === undefined ? null : <span className="chip">{state}</span>}
        </div>
        {lead === undefined ? null : <p className="lead">{lead}</p>}
      </div>
      {children === undefined ? null : <div className="actions">{children}</div>}
    </div>
  );
}

export function RefreshButton({
  busy,
  onRefresh,
}: {
  readonly busy: boolean;
  readonly onRefresh: () => void;
}) {
  return (
    <button type="button" className="secondary" disabled={busy} onClick={onRefresh}>
      Refresh
    </button>
  );
}
