'use client';

import { JobOffersScreen } from '../../components/job-offers';
import { Protected } from '../../components/protected';

/** `/offers`: the job-offer inbox, protected (signed-out access goes to sign-in). */
export default function OffersPage() {
  return (
    <Protected>
      <h1>Job offers</h1>
      <JobOffersScreen />
    </Protected>
  );
}
