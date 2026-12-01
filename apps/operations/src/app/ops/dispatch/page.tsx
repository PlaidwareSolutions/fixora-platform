'use client';

import { DispatchList } from '../../../components/dispatch/dispatch-list';
import { DispatchExceptionsOnly } from '../../../components/require-permission';

/**
 * `/ops/dispatch`: the open dispatch exceptions (FIX-OPSW-006). A client component with no data: the
 * list is read through the API by the component, which the access gate admits.
 * The page mounts its screen only for a holder of its own key (founder round 32, `DispatchExceptionsOnly`).
 */
export default function DispatchExceptionsPage() {
  return (
    <DispatchExceptionsOnly>
      <DispatchList />
    </DispatchExceptionsOnly>
  );
}
