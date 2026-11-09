'use client';

import { CompanyProfileScreen } from '../../components/company-profile';
import { Protected } from '../../components/protected';

/** `/profile`: the company profile and the agreement (FIX-CON-002). */
export default function ProfilePage() {
  return (
    <Protected>
      <CompanyProfileScreen />
    </Protected>
  );
}
