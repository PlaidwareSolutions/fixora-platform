'use client';

import { PageTitle } from '@fixora/staff-shell';

/**
 * A render error in a page (FIX-OPSW-001 hand-off M-5): static text, no data, no error message or
 * stack. It sits inside the root layout, so the access gate still wraps it.
 */
export default function ErrorPage({
  reset,
}: {
  readonly error: Error;
  readonly reset: () => void;
}) {
  return (
    <section className="state" role="alert" data-state="render-error">
      <span className="icon-chip" data-icon="alert" aria-hidden="true" />
      <PageTitle name="Something went wrong" />
      <h1>Something went wrong</h1>
      <p>
        This page could not be shown. Try again. If it keeps happening, contact your administrator.
      </p>
      <button type="button" onClick={reset}>
        Try again
      </button>
    </section>
  );
}
