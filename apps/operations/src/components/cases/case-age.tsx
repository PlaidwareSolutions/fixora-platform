'use client';

import { ageText } from '../../lib/cases/case-age';
import type { CaseAge } from '../../lib/cases/case-age';
import type { CaseRead } from '../../lib/cases/use-case-data';
import { CaseNotice } from './case-notice';
import { Fact, Loading, When } from '../blocks';

/**
 * The time since the case was opened (FIX-OPSW-013 D-1 to D-3; OD-W8-05 B): the server's own measure, with
 * the time it was taken. Age only: the answer holds no goal and no status of one, so none is shown
 * and none is worked out here. The server counts from the opening whatever the state, so the
 * label names that and not a wait (review item 1). It never switches a case action on or off.
 */
export function CaseAgeSection({ age }: { readonly age: CaseRead<CaseAge> }) {
  const { state } = age;
  return (
    <section
      className="card"
      aria-labelledby="case-age-title"
      data-section="case-age"
      aria-busy={age.busy}
    >
      <h2 id="case-age-title">Time since opened</h2>
      {state.phase === 'loading' ? <Loading>Reading the time since opened.</Loading> : null}
      {state.phase === 'failed' ? <CaseNotice refusal={state.refusal} withAction={false} /> : null}
      {state.phase === 'ready' ? (
        <>
          {state.stale === undefined ? null : (
            <CaseNotice refusal={state.stale} withAction={false} />
          )}
          <dl className="facts">
            <Fact label="Since opened" testId="case-age">
              {ageText(state.data.age_seconds)}
            </Fact>
            <Fact label="Opened">
              <When iso={state.data.opened_at} />
            </Fact>
            <Fact label="Measured by the server" testId="case-age-measured">
              <When iso={state.data.measured_at} />
            </Fact>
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
