'use client';

import { useEffect, useRef, useState } from 'react';

import { useServices } from '../../../lib/app-context';
import { type Handoff, handoffOf } from '../../../lib/invitation-handoff';

/**
 * `/organization-invitations/accept` (Invitation acceptance D7): the invitation link is issued on
 * this app's origin, but the acceptance screen is the technician app's. This page forwards the
 * person there with the link's fragment, replacing its own history entry, and removes the fragment
 * from its own address first. Public, no session, no API call.
 */
export default function InvitationHandoffPage() {
  const { settings } = useServices();
  const [handoff, setHandoff] = useState<Handoff | undefined>(undefined);
  const done = useRef(false);
  useEffect(() => {
    if (done.current) return; // a strict-mode re-run finds the fragment already removed
    done.current = true;
    const { hash, pathname, search } = window.location;
    const result = handoffOf(hash, settings.technicianAppOrigin);
    if (hash !== '') window.history.replaceState(window.history.state, '', `${pathname}${search}`);
    if (result.kind === 'forward') {
      window.location.replace(result.url);
      return;
    }
    queueMicrotask(() => {
      setHandoff(result);
    });
  }, [settings.technicianAppOrigin]);
  return (
    <>
      <h1>Your invitation</h1>
      {handoff === undefined ? (
        <p role="status">Opening your invitation.</p>
      ) : handoff.kind === 'malformed' ? (
        <p role="alert">
          That link looks incomplete. Open it again from your email, or ask your company to send a
          new invitation.
        </p>
      ) : handoff.kind === 'not_configured' ? (
        <p role="alert">
          Invitations are accepted in the Fixora technician app. Open the link from your email in
          that app. If it does not open there, contact Fixora support.
        </p>
      ) : (
        <p role="alert">
          Open the link from your email to accept your invitation. If you do not have it, ask your
          company to send a new one.
        </p>
      )}
    </>
  );
}
