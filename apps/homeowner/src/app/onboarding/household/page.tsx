'use client';

import { useRouter } from 'next/navigation';
import { useEffect } from 'react';

import { Protected } from '../../../components/protected';
import { StateView } from '../../../components/state-view';
import { useServices } from '../../../lib/app-context';
import { stateToSay } from '../../../lib/commands';
import { ROUTES } from '../../../lib/routes';
import { useCommand, useLoad } from '../../../lib/use-server';

function CreateHousehold() {
  const { api, reporter } = useServices();
  const router = useRouter();
  const { result, retry } = useLoad(
    (correlationId) => api.call('getCurrentUserContext', { correlationId }),
    'me',
  );
  const creation = useCommand(retry);
  const context = result.phase === 'success' ? result.data : undefined;
  useEffect(() => {
    if (context === undefined) return;
    if (!context.registered) router.replace(ROUTES.onboardingTerms);
    else if (context.account_status === 'PENDING_VERIFICATION')
      router.replace(ROUTES.accountPending);
    else if (context.account_status === 'SUSPENDED' || context.account_status === 'CLOSED')
      router.replace(ROUTES.accountRestricted);
    else if ((context.households ?? []).length > 0) router.replace(ROUTES.home);
  }, [context, router]);
  if (result.phase === 'error')
    return (
      <StateView
        state={result.state}
        reference={result.failure.correlationId}
        onRetry={retry}
        pageHeading="Create your household"
      />
    );
  if (context === undefined) return <StateView state="loading" />;
  const create = () => {
    void creation
      .submit({}, (intent) =>
        api.call('createHousehold', {
          idempotencyKey: intent.idempotencyKey,
          correlationId: intent.correlationId,
        }),
      )
      .then((outcome) => {
        if (!outcome.ok) return;
        reporter.report({
          kind: 'funnel',
          name: 'household_created_viewed',
          route: ROUTES.onboardingHousehold,
          correlationId: outcome.intent.correlationId,
        });
        router.replace(ROUTES.home);
      });
  };
  return (
    <div className="narrow card">
      <span className="icon-chip" data-icon="team" aria-hidden="true" />
      <h1>Create your household</h1>
      <p>Your household holds your homes and the people who share them. You will be its owner.</p>
      {creation.outcome !== undefined && !creation.outcome.ok ? (
        <StateView
          state={stateToSay(creation.outcome)}
          change
          reference={creation.outcome.failure.correlationId}
          retryAfterMs={creation.outcome.retryAfterMs}
          onRetry={create}
        />
      ) : null}
      <button type="button" disabled={creation.pending} onClick={create}>
        Create my household
      </button>
    </div>
  );
}

/** `/onboarding/household`: the first household (step 7 of the primary flow). */
export default function HouseholdPage() {
  return (
    <Protected>
      <CreateHousehold />
    </Protected>
  );
}
