'use client';

import { CredentialQueue } from '../../../components/credentials/credential-queue';
import { CredentialReviewOnly } from '../../../components/require-permission';

/**
 * `/ops/credentials`: the credential and technician review queue (FIX-OPSW-007). A client component
 * with no data: the queue is read through the API by the component, which the access gate admits.
 * The page mounts its screen only for a holder of its own key (founder round 32, `CredentialReviewOnly`).
 */
export default function CredentialReviewPage() {
  return (
    <CredentialReviewOnly>
      <CredentialQueue />
    </CredentialReviewOnly>
  );
}
