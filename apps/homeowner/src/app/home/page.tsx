'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { Suspense, useEffect, useRef } from 'react';

import { HomeSections } from '../../components/home/home-sections';
import { Protected } from '../../components/protected';
import { StateView } from '../../components/state-view';
import { TourOffer } from '../../components/tour/tour-offer';
import { useServices } from '../../lib/app-context';
import { nextRoute } from '../../lib/onboarding';
import { ROUTES } from '../../lib/routes';
import { useLoad } from '../../lib/use-server';

function Home() {
  const { api } = useServices();
  const router = useRouter();
  const heading = useRef<HTMLHeadingElement>(null);
  const { result, retry } = useLoad(
    (correlationId) => api.call('getCurrentUserContext', { correlationId }),
    'me',
  );
  const route = result.phase === 'success' ? nextRoute(result.data) : undefined;
  useEffect(() => {
    if (route !== undefined) router.replace(route);
  }, [route, router]);
  if (result.phase === 'loading' || route !== undefined) return <StateView state="loading" />;
  if (result.phase === 'error') {
    return (
      <StateView
        state={result.state}
        reference={result.failure.correlationId}
        onRetry={retry}
        pageHeading="Your home"
      />
    );
  }
  const households = result.data.households ?? [];
  return (
    <div className="home">
      <h1 className="home-title" tabIndex={-1} ref={heading}>
        Your home
      </h1>
      <TourOffer onRefused={() => heading.current?.focus()} />
      <Suspense>
        <HomeSections />
      </Suspense>
      <section className="card home-side">
        <h2>Your household</h2>
        <ul className="plain-list">
          {households.map((household) => (
            <li key={household.household_id}>
              <Link href={ROUTES.household(household.household_id)}>Household</Link> — your role:{' '}
              <span data-testid="household-role">{household.household_role}</span>
            </li>
          ))}
        </ul>
        <p>
          <Link href={ROUTES.propertyOnboarding}>Add your home</Link>
        </p>
        <p>
          <Link href={ROUTES.accountPasskeys}>Passkeys</Link>
        </p>
      </section>
    </div>
  );
}

/** `/home`: the authenticated home (AC-03, AC-04). */
export default function HomePage() {
  return (
    <Protected>
      <Home />
    </Protected>
  );
}
