'use client';

import { CredentialQueue } from '../../../components/credentials/credential-queue';

/**
 * `/ops/credentials`: the credential and technician review queue (FIX-OPSW-007). A client component
 * with no data: the queue is read through the API by the component, which the access gate admits.
 */
export default function CredentialReviewPage() {
  return <CredentialQueue />;
}
