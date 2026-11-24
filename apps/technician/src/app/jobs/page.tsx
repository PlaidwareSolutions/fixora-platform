'use client';

import { MyJobsScreen } from '../../components/my-jobs';
import { Protected } from '../../components/protected';

/** `/jobs`: every job assigned to me, offer-born and staff-assigned (FIX-TECH-020), protected. */
export default function MyJobsPage() {
  return (
    <Protected>
      <h1>My jobs</h1>
      <MyJobsScreen />
    </Protected>
  );
}
