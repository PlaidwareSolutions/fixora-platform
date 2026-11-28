'use client';

import { useParams } from 'next/navigation';

import { ServiceScopeChangePage } from '../../../../components/service-work/scope-change-screen';

/** `/service/[requestId]/scope-change`: the pending scope change and the answer to it (FIX-HO-012), protected. */
export default function Page() {
  const params = useParams<{ requestId: string }>();
  return <ServiceScopeChangePage requestId={params.requestId} />;
}
