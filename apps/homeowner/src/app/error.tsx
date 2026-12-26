'use client';

import { StateView } from '../components/state-view';

/** A page that failed while it was drawn. The error itself is never shown. */
export default function PageError({ reset }: { readonly reset: () => void }) {
  return <StateView state="unexpected" pageHeading="Something went wrong" onRetry={reset} />;
}
