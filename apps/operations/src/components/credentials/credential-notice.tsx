import { EARLIER_UNKNOWN } from '@fixora/staff-shell';

import { type CredentialRefusal, credentialCopy } from '../../lib/credentials/refusals';
import { Coded } from '../blocks';

/** One refusal of the server, in its own words and with the support reference (FIX-OPSW-007 D-8). */
export function CredentialNotice({ refusal }: { readonly refusal: CredentialRefusal }) {
  const copy = credentialCopy(refusal.id);
  return (
    <section className="notice-box" role="alert" data-refusal={refusal.id}>
      <p className="notice-title">{copy.title}</p>
      <p>{refusal.earlierUnknown === true ? EARLIER_UNKNOWN : copy.body}</p>
      {refusal.reasonCodes === undefined ? null : (
        <ul aria-label="Reasons Fixora named" data-testid="refusal-reasons">
          {refusal.reasonCodes.map((code) => (
            <li key={code}>
              <Coded code={code} />
            </li>
          ))}
        </ul>
      )}
      {refusal.reference === '' ? null : (
        <p>
          Support reference: <code data-testid="support-reference">{refusal.reference}</code>
        </p>
      )}
    </section>
  );
}
