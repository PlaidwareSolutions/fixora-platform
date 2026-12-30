/**
 * Rule R-1 (`apps/management/README.md`): said once on every screen, by the shell, so nobody mistakes
 * the build for a live tool: under the brand in the side menu, or above the page where the menu is a
 * button (`screens.css` shows the one that fits). Quiet, but its summary alone says it. Placeholder text,
 * not for release; removed by the requirement that closes R-1.
 */
export function NotForRealData({ place }: { readonly place: 'menu' | 'page' }) {
  return (
    <details className="more test-version" data-testid="r1-notice" data-place={place}>
      <summary>Test version: not for real data</summary>
      <p>
        This version is still being tested, so do not use this with real data. Enter made-up people,
        homes and jobs only. (Placeholder)
      </p>
    </details>
  );
}
