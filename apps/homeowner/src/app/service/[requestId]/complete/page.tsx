'use client';

import { useParams } from 'next/navigation';

import { ServiceCompletionPage } from '../../../../components/service-work/completion-screen';

/** `/service/[requestId]/complete`: the technician's record of the completed work (FIX-HO-014), protected. */
export default function Page() {
  const params = useParams<{ requestId: string }>();
  return <ServiceCompletionPage requestId={params.requestId} />;
}
