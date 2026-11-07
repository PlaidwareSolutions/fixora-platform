/**
 * Rule R-1 (FIX-OPSW-001 plan): said on the pages, so nobody mistakes the build for a live tool.
 * Placeholder text, not for release; it is removed by the requirement that closes R-1.
 */
export function NotForRealData() {
  return (
    <p className="notice" data-testid="r1-notice">
      Not released: do not use this with real data. Staff multi-factor is not enforced on the review
      routes and the staff session transport is not decided (rule R-1). Placeholder text, not for
      release.
    </p>
  );
}
