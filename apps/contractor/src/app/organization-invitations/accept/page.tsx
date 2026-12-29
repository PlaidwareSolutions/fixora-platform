'use client';

import Link from 'next/link';
import { useEffect, useRef, useState } from 'react';

import { Front } from '../../../components/front';
import { useServices } from '../../../lib/app-context';
import { type Handoff, handoffOf } from '../../../lib/invitation-handoff';
import { ROUTES } from '../../../lib/routes';

type Stopped = Exclude<Handoff, { readonly kind: 'forward' }>;

const WORDS: Readonly<Record<Stopped['kind'], string>> = {
  malformed:
    'That link looks incomplete. Open it again from the message you got, or ask your company to send a new invitation.',
  not_configured:
    'This invitation cannot be accepted from this link yet. Ask your company administrator to send the invitation again, or contact Fixora support.',
  no_link:
    'Open the link your company sent you to accept your invitation. If you do not have it, ask your company to send a new one.',
};

/**
 * `/organization-invitations/accept` (Invitation acceptance D7): the invitation link is issued on
 * this app's origin, but the acceptance screen is the technician app's. This page forwards the
 * person there with the link's fragment, replacing its own history entry, and removes the fragment
 * from its own address first. Public, no session, no API call.
 */
export default function InvitationHandoffPage() {
  const { settings } = useServices();
  const [handoff, setHandoff] = useState<Stopped | undefined>(undefined);
  const done = useRef(false);
  useEffect(() => {
    if (done.current) return; // a strict-mode re-run finds the fragment already removed
    done.current = true;
    const { hash, pathname, search } = window.location;
    const result = handoffOf(hash, settings.technicianAppOrigin);
    if (hash !== '') window.history.replaceState(null, '', `${pathname}${search}`);
    if (result.kind === 'forward') {
      window.location.replace(result.url);
      return;
    }
    queueMicrotask(() => {
      setHandoff(result);
    });
  }, [settings.technicianAppOrigin]);
  return (
    <Front points={false}>
      <h1>Your invitation</h1>
      {handoff === undefined ? (
        <p role="status" className="lead">
          Opening your invitation.
        </p>
      ) : (
        <>
          <div className="state">
            <span
              className="icon-chip"
              data-icon={handoff.kind === 'no_link' ? 'message' : 'link'}
              aria-hidden="true"
            />
            <p role="alert">{WORDS[handoff.kind]}</p>
          </div>
          <p>
            <Link href={ROUTES.entry}>Go to Fixora for contractors</Link>
          </p>
        </>
      )}
    </Front>
  );
}
