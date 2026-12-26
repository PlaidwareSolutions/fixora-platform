/**
 * Rule R-1 (FIX-OPSW-001 plan): said on the pages, so nobody mistakes the build for a live tool. The
 * summary says the essential part; the whole text is one press away. Placeholder text, not for
 * release; it is removed by the requirement that closes R-1.
 */
export function NotForRealData() {
  return (
    <details className="more test-version" data-testid="r1-notice">
      <summary>Test version: do not use with real data</summary>
      <p>
        Not released: do not use this with real data. Staff multi-factor is not enforced on the
        review routes and the staff session transport is not decided (rule R-1). Placeholder text,
        not for release.
      </p>
    </details>
  );
}
