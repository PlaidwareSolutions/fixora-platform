/**
 * Rule R-1 (the staff apps are not for real data yet), said twice in a build and never on a page of
 * work (owner decision 2026-12-26, placeholder wording, rule 6): small under the sign-in form, and
 * under "About this app" at the foot of the application. Presentation only: what refuses real use is
 * the server and the release gates, not this line. It goes with the requirement that closes R-1.
 */
export const TEST_VERSION_TEXT = 'Test version: do not use with real data.';

export function TestVersionLine() {
  return (
    <p className="help" data-testid="r1-notice">
      {TEST_VERSION_TEXT}
    </p>
  );
}

/** The foot of a staff application, on every page: closed until somebody asks. */
export function AboutThisApp({ brand }: { readonly brand: string }) {
  return (
    <footer>
      <details className="more about-app" data-testid="about-app">
        <summary>About this app</summary>
        <p>{brand}</p>
        <TestVersionLine />
      </details>
    </footer>
  );
}
