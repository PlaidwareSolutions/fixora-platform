'use client';

import { PartnersScreen } from '../../../components/ecosystem/partners-screen';
import { PartnersOnly } from '../../../components/require-permission';

/**
 * `/manage/partners` (FIX-MGMT-009 D-1): reached only through the access gate, and mounted only for
 * a person whose server list holds `ecosystem.partner.read`. A client component with no data (the
 * scan).
 */
export default function PartnersPage() {
  return (
    <PartnersOnly>
      <PartnersScreen />
    </PartnersOnly>
  );
}
