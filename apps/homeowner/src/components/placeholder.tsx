/** What a person sees where the final wording still waits for the owner or counsel. */
export const PLACEHOLDER = '(Placeholder)';

/**
 * The quiet end of a text whose final wording is not decided (owner decision 2026-12-26): once per
 * card or section, after the sentence it belongs to. `status` is written out at every use because the
 * release gate check finds it there (`scripts/release-gates/register.json`): the wording stays closed
 * for release however quiet the mark is. A text the server sends carries its own mark.
 */
export function Placeholder({
  status,
  testId = 'not-for-release',
}: {
  readonly status: 'not-for-release';
  readonly testId?: string;
}) {
  return (
    <small className="placeholder" data-status={status} data-testid={testId}>
      {PLACEHOLDER}
    </small>
  );
}
