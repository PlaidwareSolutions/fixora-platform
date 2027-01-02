'use client';

import { JobOffersScreen } from '../../components/job-offers';
import { PageHead } from '../../components/page-head';
import { Protected } from '../../components/protected';

/** `/offers`: the job-offer inbox, protected (signed-out access goes to sign-in). */
export default function OffersPage() {
  return (
    <Protected>
      <PageHead title="Job offers" lead="Requests you can accept while they are still open." />
      <JobOffersScreen />
    </Protected>
  );
}
