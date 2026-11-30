'use client';

import { useParams } from 'next/navigation';

import { DispatchWorkbench } from '../../../../components/dispatch/dispatch-workbench';

/**
 * `/ops/dispatch/{requestId}`: one request's dispatch workbench (FIX-OPSW-006). A client component
 * with no data; the request is read through the API by the component.
 */
export default function DispatchWorkbenchPage() {
  const params = useParams<{ requestId: string }>();
  return <DispatchWorkbench requestId={params.requestId} />;
}
