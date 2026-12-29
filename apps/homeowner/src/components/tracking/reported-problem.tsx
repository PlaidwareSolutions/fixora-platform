import type { DataState } from '../../lib/property-dashboard/revalidating-load';
import type { Reported } from '../../lib/tracking/reported';

/** "What was reported": the household's own words, as text. Not there until read, or when there are none. */
export function ReportedProblem({
  state,
  onRetry,
}: {
  readonly state: DataState<Reported>;
  readonly onRetry: () => void;
}) {
  if (state.phase === 'error') {
    return (
      <p className="notice" role="status" data-testid="reported-failed">
        We could not show what was reported and for which home.{' '}
        <button className="secondary" type="button" onClick={onRetry}>
          Try again
        </button>
      </p>
    );
  }
  if (state.phase !== 'success' || state.data.words === undefined) return null;
  return (
    <section data-testid="reported" aria-labelledby="reported-heading">
      <h2 id="reported-heading">What was reported</h2>
      <p className="scope-words" data-testid="reported-words">
        {state.data.words}
      </p>
    </section>
  );
}
