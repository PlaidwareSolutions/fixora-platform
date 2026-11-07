'use client';

import { useParams } from 'next/navigation';

import { ReviewWorkbench } from '../../../../components/review/review-workbench';

/**
 * `/ops/ai-review/{reviewId}`: the workbench of one review (FIX-OPSW-005). A client component with
 * no data; the review is read through the API by the component.
 */
export default function AiReviewWorkbenchPage() {
  const params = useParams<{ reviewId: string }>();
  return <ReviewWorkbench reviewId={params.reviewId} />;
}
