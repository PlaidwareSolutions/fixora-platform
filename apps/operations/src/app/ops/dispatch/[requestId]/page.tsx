'use client';

import { useParams } from 'next/navigation';

import { DispatchWorkbench } from '../../../../components/dispatch/dispatch-workbench';

/**
 * `/ops/dispatch/{requestId}`: one request's dispatch workbench (FIX-OPSW-006). A client component
 * with no data; the request is read through the API by the component.
 */
export default function DispatchWorkbenchPage() {
  const params = useParams<{ requestId: string }>();
  // a new request is a new workbench: nothing typed, answered or refused carries over (D-3)
  return <DispatchWorkbench key={params.requestId} requestId={params.requestId} />;
}
