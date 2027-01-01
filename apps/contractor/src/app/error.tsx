'use client';

import Link from 'next/link';

import { ROUTES } from '../lib/routes';

/**
 * A render error in a page: static text, no data, no error message or stack. It sits inside the root
 * layout, so the menu stays (as the staff apps' error page).
 */
export default function ErrorPage({
  reset,
}: {
  readonly error: Error;
  readonly reset: () => void;
}) {
  return (
    <section className="empty" role="alert" data-state="render-error">
      <span className="icon-chip" data-icon="alert" aria-hidden="true" />
      <h1>Something went wrong</h1>
      <p>
        This page could not be shown. Try again. If it keeps happening,{' '}
        <Link className="in-text" href={ROUTES.support}>
          contact Fixora support
        </Link>
        .
      </p>
      <p className="actions">
        <button type="button" onClick={reset}>
          Try again
        </button>
      </p>
    </section>
  );
}
