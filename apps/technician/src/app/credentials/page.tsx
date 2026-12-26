'use client';

import { CredentialsScreen } from '../../components/credentials';
import { PageHead } from '../../components/page-head';
import { Protected } from '../../components/protected';

/** `/credentials`: my credential status and eligibility, protected (FIX-TECH-014). */
export default function CredentialsPage() {
  return (
    <Protected>
      <PageHead
        title="Credentials"
        lead="What Fixora has on file for you, and whether you can take new work."
      />
      <CredentialsScreen />
    </Protected>
  );
}
