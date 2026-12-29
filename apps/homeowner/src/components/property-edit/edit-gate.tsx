'use client';

import { type ClientState, type PropertyTwinResponse, isUuid } from '@fixora/api-client';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { type ReactNode, Suspense, useCallback, useState } from 'react';

import {
  type AccessState,
  usePropertyAccess,
} from '../../lib/onboarding-property/use-property-access';
import { ROUTES } from '../../lib/routes';
import { PendingAccess } from '../property/property-views';
import { Protected } from '../protected';
import { StateView } from '../state-view';

/** The server's own no: the home is not (or no longer) this person's to see. Nothing of it stays. */
const REFUSED: ReadonlySet<ClientState> = new Set([
  'forbidden',
  'not_found',
  'account_restricted',
  'not_registered',
]);

const isExpired = (access: AccessState): boolean =>
  access.phase === 'error' && access.state === 'session_expired';

/**
 * Once open, the form stays mounted with what was typed: a later read that fails is said beside it.
 * It goes away only on a refusal, a sign-out (`Protected`) or when the home is archived.
 */
function Gated({
  heading,
  children,
}: {
  readonly heading: string;
  readonly children: (twin: PropertyTwinResponse, reread: () => Promise<void>) => ReactNode;
}) {
  const raw = useSearchParams().get('property');
  const { access, recheck, reread } = usePropertyAccess(isUuid(raw) ? raw : undefined);
  const [kept, setKept] = useState<PropertyTwinResponse | undefined>(undefined);
  // a read that a refused change asked for is said by the form itself, beside its button
  const [byForm, setByForm] = useState(false);
  const readForForm = useCallback(async (): Promise<void> => {
    setByForm(true);
    await reread();
    setByForm(false);
  }, [reread]);
  const refused = access.phase === 'error' && REFUSED.has(access.state);
  const latest = access.phase === 'ready' ? access.twin : refused ? undefined : kept;
  if (latest !== kept) setKept(latest);
  const twin = latest?.property.property_id === raw ? latest : undefined;
  if (!isUuid(raw)) return <StateView state="not_found" pageHeading={heading} />;
  if (twin === undefined) {
    if (access.phase === 'pending') {
      return (
        <>
          <h1>{heading}</h1>
          <PendingAccess waiting={false} onRecheck={recheck} />
        </>
      );
    }
    if (access.phase === 'error') {
      return (
        <StateView
          state={access.state}
          reference={access.failure.correlationId}
          onRetry={recheck}
          pageHeading={heading}
        />
      );
    }
    return <StateView state="loading" />;
  }
  if (twin.property.status === 'ARCHIVED') {
    return (
      <>
        <h1>{heading}</h1>
        <ArchivedHome propertyId={raw} />
      </>
    );
  }
  return (
    <>
      <NotReadAgain
        phase={byForm && access.phase === 'loading' ? 'ready' : access.phase}
        expired={isExpired(access)}
        onRetry={recheck}
      />
      {children(twin, readForForm)}
    </>
  );
}

/** Beside the open form: the newest state of the home could not be read; nothing typed is lost. */
function NotReadAgain({
  phase,
  expired,
  onRetry,
}: {
  readonly phase: AccessState['phase'];
  readonly expired: boolean;
  readonly onRetry: () => void;
}) {
  // while the session has ended, `Protected` asks for the sign-in above the form
  if (phase === 'ready' || expired) return null;
  if (phase === 'loading') {
    return (
      <p role="status" className="notice" data-testid="reading-again">
        Reading your home again.
      </p>
    );
  }
  return (
    <div role="alert" className="notice" data-testid="not-read-again">
      <p>We could not read your home again. What you typed is kept on this page.</p>
      <p>
        <button
          type="button"
          className="secondary"
          onClick={() => {
            // the button goes away with the new read: the focus goes to the page's heading
            document.querySelector<HTMLElement>('main h1')?.focus();
            onRetry();
          }}
        >
          Try again
        </button>
      </p>
    </div>
  );
}

/**
 * Beside the button of a change that was refused because the home changed elsewhere, while the home is
 * read again: the button is off until then, and this says why. The region is always there, so that its
 * words are announced; the refusal itself follows with the answer.
 */
export function ReadingAgain({ on }: { readonly on: boolean }) {
  return (
    <div role="status" data-testid="changed-reading">
      {on ? <p className="notice">Your home changed in the meantime. Reading it again.</p> : null}
    </div>
  );
}

/** An archived home is kept as it is: the server refuses every change to it. */
export function ArchivedHome({ propertyId }: { readonly propertyId: string }) {
  return (
    <section className="empty" data-state="archived" role="status">
      <span aria-hidden="true" className="icon-chip" data-icon="property" />
      <h2>This home is archived</h2>
      <p>What is recorded for it stays readable, but it can no longer be changed.</p>
      <p>
        <Link href={ROUTES.propertyFor(propertyId)} className="button">
          Back to your home
        </Link>
      </p>
    </section>
  );
}

/** A page that changes one home: signed in, the home readable, and not archived. */
export function EditGate(props: {
  readonly heading: string;
  readonly children: (twin: PropertyTwinResponse, reread: () => Promise<void>) => ReactNode;
}) {
  return (
    <Protected>
      <Suspense fallback={<StateView state="loading" />}>
        <Gated {...props} />
      </Suspense>
    </Protected>
  );
}
