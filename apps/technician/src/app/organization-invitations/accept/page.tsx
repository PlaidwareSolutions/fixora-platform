'use client';

import { InvitationAcceptance } from '../../../components/invitation-acceptance';

/**
 * `/organization-invitations/accept`: the target of the one-time link a company sends an invited
 * technician (the secret is in the URL fragment). Public: it signs the person in on the page itself
 * instead of going through the protected-screen redirect, so the secret stays in memory.
 */
export default function InvitationAcceptancePage() {
  return <InvitationAcceptance />;
}
