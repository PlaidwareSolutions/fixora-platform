'use client';

import { PageTitle } from '@fixora/staff-shell';
import Link from 'next/link';
import type { ReactNode } from 'react';

import { NotForRealData } from './review/not-for-real-data';

/**
 * The top of every screen: the way back, the name, the state in one word, one plain sentence, the
 * notice of rule R-1 and what can be done here. Presentation only.
 */
export function PageHead({
  title,
  lead,
  back,
  state,
  children,
}: {
  readonly title: string;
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
          <PageTitle name={title} />
          <h1>{title}</h1>
          {state === undefined ? null : <span className="chip">{state}</span>}
        </div>
        {lead === undefined ? null : <p className="lead">{lead}</p>}
        <NotForRealData />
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
