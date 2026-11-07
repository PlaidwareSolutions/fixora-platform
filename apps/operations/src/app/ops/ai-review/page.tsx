'use client';

import { ReviewQueue } from '../../../components/review/review-queue';

/**
 * `/ops/ai-review`: the AI review queue (FIX-OPSW-005). A client component with no data: the lists
 * are read through the API by the component, which the access gate admits (FIX-OPSW-001 rule).
 */
export default function AiReviewPage() {
  return <ReviewQueue />;
}
