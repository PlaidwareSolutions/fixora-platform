'use client';

import { AuditScreen } from '../../../components/audit/audit-screen';
import { AuditOnly } from '../../../components/require-permission';

/**
 * `/manage/audit` (FIX-MGMT-013 D-1): reached only through the access gate, and mounted only for a
 * person whose server list holds `audit-event.read`. A client component with no data (the scan).
 */
export default function AuditPage() {
  return (
    <AuditOnly>
      <AuditScreen />
    </AuditOnly>
  );
}
