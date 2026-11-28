'use client';

import { JobReportScreen } from '../../components/job-report';
import { Protected } from '../../components/protected';

/** `/jobs`: the company's job report, counts and statuses only (FIX-CON-009 Part 2). */
export default function JobsPage() {
  return (
    <Protected>
      <JobReportScreen />
    </Protected>
  );
}
