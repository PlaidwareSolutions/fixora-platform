'use client';

import { useParams } from 'next/navigation';

import { ServiceScopePage } from '../../../../components/service-work/scope-screen';

/** `/service/[requestId]/scope`: the technician-confirmed scope and the work status (FIX-HO-011), protected. */
export default function Page() {
  const params = useParams<{ requestId: string }>();
  return <ServiceScopePage requestId={params.requestId} />;
}
