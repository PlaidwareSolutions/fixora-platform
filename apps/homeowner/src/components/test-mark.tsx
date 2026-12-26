import type { ReactNode } from 'react';

/** A mark a rule keeps on the page: said in a few words, the whole of it one tap away. */
export function TestMark({
  children,
  short = 'Placeholder text, not for release',
}: {
  readonly children: ReactNode;
  readonly short?: string;
}) {
  return (
    <div data-testid="not-for-release" className="test-mark" role="note">
      <details className="more">
        <summary>
          <span className="chip" data-tone="wait">
            {short}
          </span>
        </summary>
        <p>{children}</p>
      </details>
    </div>
  );
}
