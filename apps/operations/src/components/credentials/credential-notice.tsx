import { type ScreenReads, useReadSince, withEarlier, withReadAgain } from '@fixora/staff-shell';

import { type CredentialRefusal, credentialCopy } from '../../lib/credentials/refusals';
import { useReads } from '../../lib/shell-context';
import { Coded } from '../blocks';

/** One refusal of the server, in its own words and with the support reference (FIX-OPSW-007 D-8). */
export function CredentialNotice({
  refusal,
  reads,
}: {
  readonly refusal: CredentialRefusal;
  /** The reads this notice speaks of, where they are not the ones of the screen around it. */
  readonly reads?: ScreenReads | 'unsaid';
}) {
  const read = useReadSince(refusal, useReads(reads));
  const copy = credentialCopy(refusal.id);
  return (
    <section className="notice-box" role="alert" data-refusal={refusal.id}>
      <p className="notice-title">{copy.title}</p>
      <p>{withReadAgain(withEarlier(copy.body, refusal.earlierUnknown), read)}</p>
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
