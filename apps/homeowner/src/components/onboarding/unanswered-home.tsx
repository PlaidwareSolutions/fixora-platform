'use client';

import type { PropertyListResponse, PropertyResponse } from '@fixora/api-client';
import Link from 'next/link';

import { useServices } from '../../lib/app-context';
import {
  type UnansweredHome,
  mayBeIt,
  unknownOf,
} from '../../lib/onboarding-property/unanswered-homes';
import { addressLine } from '../../lib/property-dashboard/views';
import { ROUTES } from '../../lib/routes';
import { type LoadState, useLoad } from '../../lib/use-server';

const sentAt = new Intl.DateTimeFormat('en-US', {
  month: 'long',
  day: 'numeric',
  hour: 'numeric',
  minute: '2-digit',
});

/**
 * A home that was sent and had no answer: the person's homes as they are now, to open one or to send
 * the address again. A list without it is no proof that it was not added, and it is never said.
 */
export function UnansweredHomeView({
  asked,
  homes,
  again,
  onLook,
  busy,
  onFound,
}: {
  /** Oldest first, at least one. */
  readonly asked: readonly UnansweredHome[];
  readonly homes: LoadState<Pick<PropertyListResponse, 'properties'>>;
  /** How the same address is sent again from here. */
  readonly again: string;
  readonly onLook: () => void;
  /** One of them is being sent again. */
  readonly busy: boolean;
  /** The person sees in the list the home that the notice speaks of: the first of `asked`. */
  readonly onFound: () => void;
}) {
  const first = asked[0];
  if (first === undefined) return null;
  const list = homes.phase === 'success' ? [...homes.data.properties].reverse() : [];
  const recent = list.filter((home) => mayBeIt(home, first));
  const others = list.filter((home) => !recent.includes(home));
  const link = (home: PropertyResponse) => (
    <li key={home.property_id}>
      <Link className="in-text" href={ROUTES.propertyFor(home.property_id)}>
        {addressLine(home.address)}
      </Link>
    </li>
  );
  return (
    <section
      className="card"
      aria-labelledby="unanswered-home-heading"
      data-testid="unanswered-home"
    >
      <h2 id="unanswered-home-heading">Your home may be saved already</h2>
      <p>
        You added a home on {sentAt.format(new Date(first.at))}, but the answer did not reach you. A
        new home can take a moment to appear in your list.
      </p>
      {homes.phase === 'loading' ? <p role="status">Reading your homes.</p> : null}
      {homes.phase === 'error' ? (
        <p role="status" data-testid="unanswered-home-not-read">
          Your homes could not be read just now. Look again before you go on.
        </p>
      ) : null}
      {recent.length === 0 ? null : (
        <div data-testid="unanswered-home-recent">
          <p>This may be the one you just sent:</p>
          <ul>{recent.map(link)}</ul>
        </div>
      )}
      {others.length === 0 ? null : (
        <div data-testid="unanswered-home-others">
          <p>{recent.length === 0 ? 'Your homes now:' : 'Your other homes:'}</p>
          <ul>{others.map(link)}</ul>
        </div>
      )}
      {list.length === 0 ? null : (
        <p>
          <button type="button" className="secondary" disabled={busy} onClick={onFound}>
            My home is in this list
          </button>
        </p>
      )}
      {unknownOf(asked).length > 1 ? null : (
        <p>{again} It is the same request, so your home is not added twice.</p>
      )}
      <p>
        <button
          type="button"
          className="secondary"
          disabled={homes.phase === 'loading'}
          onClick={onLook}
        >
          Look again
        </button>
      </p>
    </section>
  );
}

export function UnansweredHomeNotice({
  asked,
  again,
  busy,
  onFound,
}: {
  readonly asked: readonly UnansweredHome[];
  readonly again: string;
  /** One of them is being sent again. */
  readonly busy: boolean;
  /** The person sees in the list the home that the notice speaks of: the first of `asked`. */
  readonly onFound: () => void;
}) {
  const { api } = useServices();
  const { result, retry } = useLoad(
    (correlationId) => api.call('listProperties', { correlationId }),
    'unanswered-home',
  );
  return (
    <UnansweredHomeView
      asked={asked}
      homes={result}
      again={again}
      onLook={retry}
      busy={busy}
      onFound={onFound}
    />
  );
}

/**
 * The address is another one than the one without an answer, or several were kept over a reload
 * (`unsure`) and nobody can tell here whether it is one of them: only the person knows the home.
 */
export function AnotherHomeQuestion({
  busy,
  unsure,
  onYes,
  onNo,
}: {
  readonly busy: boolean;
  readonly unsure: boolean;
  readonly onYes: () => void;
  readonly onNo: () => void;
}) {
  return (
    <section className="card" role="alert" data-testid="another-home">
      <h2>Is this another home?</h2>
      <p>
        {unsure
          ? 'We cannot tell whether you sent this address before. If your home is in the list above, do not add it again.'
          : 'This is not the same request as before. If you only corrected it, look for your home above first and change its address there.'}{' '}
        If you go on, this address is added as one more home.
      </p>
      <p className="actions">
        <button type="button" disabled={busy} onClick={onYes}>
          Yes, add this home too
        </button>
        <button type="button" className="secondary" disabled={busy} onClick={onNo}>
          Go back
        </button>
      </p>
    </section>
  );
}
