/**
 * Rule R-1: nobody may take this build for a live tool. As the owner decided on 2026-12-26 it is said once,
 * small, at the sign-in and under "About this app" at the end of every page, and on no page of work itself.
 * Removed by the requirement that closes R-1.
 */
export function TestVersionNote() {
  return (
    <p className="help" data-testid="r1-notice">
      Test version: do not use with real data. Enter made-up people, homes and jobs only.{' '}
      <small>(Placeholder)</small>
    </p>
  );
}

export function AboutThisApp() {
  return (
    <details className="more" data-testid="about-app">
      <summary>About this app</summary>
      <TestVersionNote />
    </details>
  );
}
