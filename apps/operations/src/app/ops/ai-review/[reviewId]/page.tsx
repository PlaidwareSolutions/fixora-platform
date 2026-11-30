'use client';

import { useParams } from 'next/navigation';

import { ReviewWorkbench } from '../../../../components/review/review-workbench';
import { DiagnosisReviewOnly } from '../../../../components/require-permission';

/**
 * `/ops/ai-review/{reviewId}`: the workbench of one review (FIX-OPSW-005). A client component with
 * no data; the review is read through the API by the component.
 * The page mounts its screen only for a holder of its own key (founder round 32, `DiagnosisReviewOnly`).
 */
export default function AiReviewWorkbenchPage() {
  const params = useParams<{ reviewId: string }>();
  return (
    <DiagnosisReviewOnly>
      <ReviewWorkbench reviewId={params.reviewId} />
    </DiagnosisReviewOnly>
  );
}
