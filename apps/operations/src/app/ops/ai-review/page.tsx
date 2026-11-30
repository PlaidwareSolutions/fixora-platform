'use client';

import { ReviewQueue } from '../../../components/review/review-queue';
import { DiagnosisReviewOnly } from '../../../components/require-permission';

/**
 * `/ops/ai-review`: the AI review queue (FIX-OPSW-005). A client component with no data: the lists
 * are read through the API by the component, which the access gate admits (FIX-OPSW-001 rule).
 * The page mounts its screen only for a holder of its own key (founder round 32, `DiagnosisReviewOnly`).
 */
export default function AiReviewPage() {
  return (
    <DiagnosisReviewOnly>
      <ReviewQueue />
    </DiagnosisReviewOnly>
  );
}
