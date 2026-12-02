'use client';

import { CasesOnly } from '../../../components/require-permission';
import { OperationalSearch } from '../../../components/search/operational-search';

/**
 * `/ops/search`: the operational search (FIX-OPSW-003 D-7). A client component with no data and no
 * query string: the text is sent in a POST body only. Mounted for a holder of `ops-case.read`, the
 * search route's key; each kind in the answer is decided by the server against its own key.
 */
export default function SearchPage() {
  return (
    <CasesOnly>
      <OperationalSearch />
    </CasesOnly>
  );
}
