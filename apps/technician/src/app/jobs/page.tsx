'use client';

import { MyJobsScreen } from '../../components/my-jobs';
import { PageHead } from '../../components/page-head';
import { Protected } from '../../components/protected';

/** `/jobs`: every job assigned to me, offer-born and staff-assigned (FIX-TECH-020), protected. */
export default function MyJobsPage() {
  return (
    <Protected>
      <PageHead title="My jobs" lead="The jobs assigned to you, with the next step of each." />
      <MyJobsScreen />
    </Protected>
  );
}
