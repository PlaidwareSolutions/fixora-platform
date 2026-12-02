'use client';

import { ageText } from '../../lib/cases/case-age';
import type { CaseAge } from '../../lib/cases/case-age';
import type { CaseRead } from '../../lib/cases/use-case-data';
import { when } from '../review/labels';
import { CaseNotice } from './case-notice';

/**
 * The time since the case was opened (FIX-OPSW-013 D-1 to D-3; OD-W8-05 B): the server's own measure, with
 * the time it was taken. Age only: the answer holds no goal and no status of one, so none is shown
 * and none is worked out here. The server counts from the opening whatever the state, so the
 * label names that and not a wait (review item 1). It never switches a case action on or off.
 */
export function CaseAgeSection({ age }: { readonly age: CaseRead<CaseAge> }) {
  const { state } = age;
  return (
    <section aria-labelledby="case-age-title" data-section="case-age" aria-busy={age.busy}>
      <h2 id="case-age-title">Time since opened</h2>
      {state.phase === 'loading' ? <p role="status">Reading the time since opened.</p> : null}
      {state.phase === 'failed' ? <CaseNotice refusal={state.refusal} withAction={false} /> : null}
      {state.phase === 'ready' ? (
        <>
          {state.stale === undefined ? null : (
            <CaseNotice refusal={state.stale} withAction={false} />
          )}
          <dl>
            <dt>Since opened</dt>
            <dd data-testid="case-age">{ageText(state.data.age_seconds)}</dd>
            <dt>Opened</dt>
            <dd>{when(state.data.opened_at)}</dd>
            <dt>Measured by the server</dt>
            <dd data-testid="case-age-measured">{when(state.data.measured_at)}</dd>
          </dl>
          <p className="hint">
            Counted by the server from when the case was opened, whatever its state now. No goal for
            this time has been set, so nothing is marked as late.
          </p>
        </>
      ) : null}
    </section>
  );
}
