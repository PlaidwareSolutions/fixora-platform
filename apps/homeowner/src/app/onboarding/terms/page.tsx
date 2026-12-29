'use client';

import { useRouter } from 'next/navigation';
import { useEffect, useRef } from 'react';

import { Protected } from '../../../components/protected';
import { StateView } from '../../../components/state-view';
import { useServices } from '../../../lib/app-context';
import { stateToSay } from '../../../lib/commands';
import { TERMS_DRAFT, TERMS_PLACEHOLDER } from '../../../lib/onboarding';
import { ROUTES } from '../../../lib/routes';
import { useCommand, useLoad } from '../../../lib/use-server';
import { Placeholder } from '../../../components/placeholder';

function Terms() {
  const { api, reporter } = useServices();
  const router = useRouter();
  const { result, retry } = useLoad(
    (correlationId) => api.call('getCurrentUserContext', { correlationId }),
    'me',
  );
  const registration = useCommand(retry);
  const acceptance = useCommand(retry);
  const registering = useRef(false);
  const context = result.phase === 'success' ? result.data : undefined;

  // Step 4 of the primary flow: a principal no user maps registers once. `runCommand` already
  // retried the transient failures with the same key; any other failure stops here with its state
  // and a manual retry, never an automatic loop (review finding I)
  const register = () => {
    registering.current = true;
    void registration
      .submit({}, (intent) =>
        api.call('registerUser', {
          idempotencyKey: intent.idempotencyKey,
          correlationId: intent.correlationId,
        }),
      )
      .then((outcome) => {
        if (outcome.ok) retry();
      });
  };
  const registerOnce = useRef(register);
  useEffect(() => {
    registerOnce.current = register;
  });
  useEffect(() => {
    if (context === undefined || context.registered || registering.current) return;
    registerOnce.current();
  }, [context]);
  useEffect(() => {
    if (context?.registered === true && (context.households ?? []).length > 0)
      router.replace(ROUTES.home);
  }, [context, router]);

  if (result.phase === 'error')
    return (
      <StateView
        state={result.state}
        reference={result.failure.correlationId}
        onRetry={retry}
        pageHeading="Terms of service"
      />
    );
  if (registration.outcome !== undefined && !registration.outcome.ok) {
    return (
      <StateView
        state={stateToSay(registration.outcome)}
        change
        reference={registration.outcome.failure.correlationId}
        retryAfterMs={registration.outcome.retryAfterMs}
        onRetry={register}
        alwaysRetry
        pageHeading="Terms of service"
      />
    );
  }
  if (!context?.registered) return <StateView state="loading" />;
  return (
    <div className="narrow card">
      <span className="icon-chip" data-icon="file" aria-hidden="true" />
      <h1>Terms of service</h1>
      <article aria-label="Terms of service" className="notice">
        <p>
          {TERMS_DRAFT} <Placeholder status="not-for-release" />
        </p>
        <p className="help">
          Version <code data-testid="terms-version">{TERMS_PLACEHOLDER.version}</code>
        </p>
      </article>
      {acceptance.outcome !== undefined && !acceptance.outcome.ok ? (
        <StateView
          state={stateToSay(acceptance.outcome)}
          change
          reference={acceptance.outcome.failure.correlationId}
          retryAfterMs={acceptance.outcome.retryAfterMs}
        />
      ) : null}
      <button
        type="button"
        disabled={acceptance.pending}
        onClick={() => {
          void acceptance
            .submit({ body: TERMS_PLACEHOLDER }, (intent) =>
              api.call('acceptTerms', {
                idempotencyKey: intent.idempotencyKey,
                correlationId: intent.correlationId,
                body: TERMS_PLACEHOLDER,
              }),
            )
            .then((outcome) => {
              if (!outcome.ok) return;
              reporter.report({
                kind: 'funnel',
                name: 'terms_accepted_viewed',
                route: ROUTES.onboardingTerms,
              });
              router.push(ROUTES.onboardingHousehold);
            });
        }}
      >
        Accept and continue
      </button>
    </div>
  );
}

/** `/onboarding/terms`: registration if needed, then the placeholder terms; no consent here (AC-06). */
export default function TermsPage() {
  return (
    <Protected>
      <Terms />
    </Protected>
  );
}
