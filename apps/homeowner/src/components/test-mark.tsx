import type { ReactNode } from 'react';

/**
 * The mark of undecided wording (FD-14): one quiet line that stays on the page and is announced as a
 * note, the statement itself unchanged one tap inside. The wording a person accepts, approves, pays
 * or signs under shows its own statement in the open instead.
 */
export function TestMark({
  children,
  testId = 'not-for-release',
}: {
  readonly children: ReactNode;
  readonly testId?: string;
}) {
  return (
    <div data-testid={testId} className="test-mark" role="note">
      <details className="more">
        <summary>Test version: do not use with real data</summary>
        <p>{children}</p>
      </details>
    </div>
  );
}
