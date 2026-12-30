'use client';

import { useEffect } from 'react';

import { useServices } from '../lib/app-context';

/**
 * A page that failed while it was drawn. It sits inside the root layout, so the menu stays. The error
 * itself is never shown and never reported: Next raises the window's `error` event only for its own
 * error page, so this page sends the same report (`lib/telemetry/field-telemetry.ts`), the code only,
 * once for each failure.
 */
export default function PageError({
  error,
  reset,
}: {
  readonly error: Error;
  readonly reset: () => void;
}) {
  const { reporter } = useServices();
  useEffect(() => {
    reporter.report({
      kind: 'error',
      name: 'runtime_error',
      code: 'uncaught_error',
      route: window.location.pathname,
    });
  }, [error, reporter]);
  return (
    <section className="state" role="alert" data-state="render-error">
      <h1>This page could not be shown</h1>
      <p>Try again. If it keeps happening, contact your company or Fixora.</p>
      <button type="button" onClick={reset}>
        Try again
      </button>
    </section>
  );
}
