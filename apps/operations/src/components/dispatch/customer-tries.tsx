'use client';

import {
  CONTACT_CHANNELS,
  CONTACT_OUTCOMES,
  type CustomerContact,
  contactLabel,
} from '../../lib/dispatch/contact';
import { When } from '../blocks';

/**
 * The tries to reach the customer since the request last came to a person (G-FUL-002-1, Q7a), as
 * the server listed them. The server keeps no number, address or note of a talk, so none is shown.
 */
export function CustomerTries({
  contacts,
}: {
  /** `undefined`: the server did not send them, which is never told as "none". */
  readonly contacts: readonly CustomerContact[] | undefined;
}) {
  return (
    <section className="card" aria-labelledby="tries-title" data-section="customer-tries">
      <h2 id="tries-title">Tries to reach the customer</h2>
      {contacts === undefined ? (
        <p data-testid="tries-unread">
          Fixora did not send the tries, so this screen cannot say whether there are any. Choose
          Refresh to read the request again.
        </p>
      ) : contacts.length === 0 ? (
        <p className="nothing-yet" data-testid="tries-none">
          No try is recorded since this request came to a person.
        </p>
      ) : (
        <>
          <p className="hint">Since this request last came to a person, oldest first.</p>
          <ol className="plain-rows" data-testid="tries">
            {contacts.map((one, i) => (
              <li key={`${one.recorded_at}-${String(i)}`}>
                {contactLabel(CONTACT_CHANNELS, one.channel)}, <When iso={one.recorded_at} />.{' '}
                {contactLabel(CONTACT_OUTCOMES, one.outcome)}.
              </li>
            ))}
          </ol>
        </>
      )}
    </section>
  );
}
