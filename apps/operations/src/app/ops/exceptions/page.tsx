'use client';

import { ExceptionLists } from '../../../components/exceptions/exception-lists';
import { ServiceExceptionsOnly } from '../../../components/require-permission';

/**
 * `/ops/exceptions`: the service-exception lists (FIX-OPSW-011 Part 2, D-9). A client component with
 * no data; each list is read through the API by the component, only with its own key. The page mounts
 * its screen only for a holder of `work-order.staff-read` or `job-failure.read`.
 */
export default function ServiceExceptionsPage() {
  return (
    <ServiceExceptionsOnly>
      <ExceptionLists />
    </ServiceExceptionsOnly>
  );
}
