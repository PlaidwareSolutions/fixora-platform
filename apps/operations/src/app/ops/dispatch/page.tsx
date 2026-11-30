'use client';

import { DispatchList } from '../../../components/dispatch/dispatch-list';

/**
 * `/ops/dispatch`: the open dispatch exceptions (FIX-OPSW-006). A client component with no data: the
 * list is read through the API by the component, which the access gate admits.
 */
export default function DispatchExceptionsPage() {
  return <DispatchList />;
}
