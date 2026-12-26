'use client';

import { useParams } from 'next/navigation';

import { JobOfferDetailScreen } from '../../../components/job-offer-detail';
import { PageHead } from '../../../components/page-head';
import { Protected } from '../../../components/protected';

/** `/offers/[offerId]`: one offer, with accept and decline (FIX-TECH-003), protected. */
export default function OfferDetailPage() {
  const params = useParams<{ offerId: string }>();
  return (
    <Protected>
      <PageHead title="Job offer" lead="Read it, then accept or decline." />
      <JobOfferDetailScreen key={params.offerId} offerId={params.offerId} />
    </Protected>
  );
}
