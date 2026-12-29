import { withEarlier, withReadAgain } from '@fixora/staff-shell';

import { type CredentialRefusal, credentialCopy } from '../../lib/credentials/refusals';
import { useShell } from '../../lib/shell-context';
import { Coded } from '../blocks';

/** One refusal of the server, in its own words and with the support reference (FIX-OPSW-007 D-8). */
export function CredentialNotice({
  refusal,
  readFailed = false,
}: {
  readonly refusal: CredentialRefusal;
  /** The last read of the record did not answer, where the screen around does not say it (`staleLists`). */
  readonly readFailed?: boolean;
}) {
  const { staleLists } = useShell();
  const copy = credentialCopy(refusal.id);
  return (
    <section className="notice-box" role="alert" data-refusal={refusal.id}>
      <p className="notice-title">{copy.title}</p>
      <p>
        {withReadAgain(
          withEarlier(copy.body, refusal.earlierUnknown),
          readFailed || staleLists === true,
        )}
      </p>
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
