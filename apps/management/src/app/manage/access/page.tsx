'use client';

import { UsersOnly } from '../../../components/require-permission';
import { AccessScreen } from '../../../components/users/access-screen';

/**
 * `/manage/access` (FIX-MGMT-012 D-1): reached only through the access gate, and mounted only for a
 * person whose server list holds `user.read`. A client component with no data (the scan).
 */
export default function AccessPage() {
  return (
    <UsersOnly>
      <AccessScreen />
    </UsersOnly>
  );
}
