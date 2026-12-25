'use client';

import { useParams } from 'next/navigation';

import { CompanyPage } from '../../../../../components/credentials/company-page';
import { CredentialReviewOnly } from '../../../../../components/require-permission';

/**
 * `/ops/credentials/companies/{contractorId}`: one company in onboarding (FIX-OPSW-007 Part 2). A
 * client component with no data; the record is read through the API by the component.
 * The page mounts its screen only for a holder of its own key (founder round 32, `CredentialReviewOnly`).
 */
export default function CredentialCompanyPage() {
  const params = useParams<{ contractorId: string }>();
  return (
    <CredentialReviewOnly>
      <CompanyPage contractorId={params.contractorId} />
    </CredentialReviewOnly>
  );
}
