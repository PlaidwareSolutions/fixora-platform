'use client';

import Link from 'next/link';
import { useParams } from 'next/navigation';

import { Protected } from '../../../components/protected';
import { StateView } from '../../../components/state-view';
import { useServices } from '../../../lib/app-context';
import { ROUTES } from '../../../lib/routes';
import { useLoad } from '../../../lib/use-server';

function Household({ householdId }: { readonly householdId: string }) {
  const { api } = useServices();
  const { result, retry } = useLoad(
    (correlationId) => api.call('getHousehold', { params: { householdId }, correlationId }),
    householdId,
  );
  if (result.phase === 'loading') return <StateView state="loading" />;
  if (result.phase === 'error')
    return (
      <StateView
        state={result.state}
        reference={result.failure.correlationId}
        onRetry={retry}
        pageHeading="Your household"
      />
    );
  return (
    <>
      <div className="page-head">
        <div>
          <h1>Your household</h1>
          <p className="lead">Your household holds your homes and the people who share them.</p>
        </div>
      </div>
      <dl className="grid small facts">
        <div className="stat">
          <dt className="stat-label">Members</dt>
          <dd className="stat-value" data-testid="member-count">
            {result.data.active_member_count}
          </dd>
        </div>
        <div className="stat">
          <dt className="stat-label">Created</dt>
          <dd className="stat-value">
            {new Date(result.data.created_at).toLocaleDateString(undefined, {
              dateStyle: 'medium',
            })}
          </dd>
        </div>
      </dl>
      <p>
        <Link href={ROUTES.home}>Back to your home</Link>
      </p>
    </>
  );
}

/** `/households/:id`: the household read and the deep-link target of AC-04; denied and missing states (AC-07). */
export default function HouseholdDetailPage() {
  const params = useParams<{ householdId: string }>();
  return (
    <Protected>
      <Household householdId={params.householdId} />
    </Protected>
  );
}
