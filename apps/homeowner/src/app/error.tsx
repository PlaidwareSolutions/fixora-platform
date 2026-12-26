'use client';

import { useEffect } from 'react';

import { StateView } from '../components/state-view';
import { useServices } from '../lib/app-context';

/**
 * A page that failed while it was drawn. The error itself is never shown and never reported: Next
 * raises the window's `error` event only for its own error page, so this page sends the same report
 * (`lib/telemetry/field-telemetry.ts`), the code only, once for each failure.
 */
export default function PageError({
  error,
  reset,
}: {
  readonly error: Error & { readonly digest?: string };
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
    <StateView
      state="unexpected"
      pageHeading="This page could not be shown"
      onRetry={reset}
      {...(error.digest === undefined ? {} : { reference: error.digest })}
    />
  );
}
