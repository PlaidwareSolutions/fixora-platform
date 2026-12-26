/**
 * Rule R-1 (`apps/management/README.md`): said on every data screen, so nobody mistakes the build for
 * a live tool. Quiet, but its summary alone says it. Placeholder text, not for release; removed by
 * the requirement that closes R-1.
 */
export function NotForRealData() {
  return (
    <details className="more test-version" data-testid="r1-notice">
      <summary>Test version: not for real data</summary>
      <p>
        Not released: do not use this with real data. The staff edge binding and its live proof are
        not done yet (rule R-1). Placeholder text, not for release.
      </p>
    </details>
  );
}
