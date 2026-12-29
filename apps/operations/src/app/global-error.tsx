'use client';

/**
 * A render error in the root layout itself (FIX-OPSW-001 hand-off M-5). It replaces the layout, so
 * it is outside the access gate: it must show no data and no text about a person or an error.
 */
export default function GlobalError({
  reset,
}: {
  readonly error: Error;
  readonly reset: () => void;
}) {
  return (
    <html lang="en">
      <head>
        <title>Something went wrong - Fixora operations</title>
      </head>
      <body>
        <main>
          <section role="alert" data-state="render-error">
            <h1>Something went wrong</h1>
            <p>Fixora operations could not be shown. Try again.</p>
            <button type="button" onClick={reset}>
              Try again
            </button>
          </section>
        </main>
      </body>
    </html>
  );
}
