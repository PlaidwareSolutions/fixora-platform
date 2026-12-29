import { withReadAgain } from '@fixora/staff-shell';

import { type ClaimRefusal, claimCopy } from '../../lib/claims/refusals';
import { useShell } from '../../lib/shell-context';

/** One refusal of the server, in its own words and with the support reference (FIX-OPSW-009 D-8). */
export function ClaimNotice({
  refusal,
  readFailed = false,
}: {
  readonly refusal: ClaimRefusal;
  /** The last read of the record did not answer, where the screen around does not say it (`staleLists`). */
  readonly readFailed?: boolean;
}) {
  const { staleLists } = useShell();
  const copy = claimCopy(refusal.id);
  return (
    <section className="notice-box" role="alert" data-refusal={refusal.id}>
      <p className="notice-title">{copy.title}</p>
      <p>{withReadAgain(copy.body, readFailed || staleLists === true)}</p>
      {refusal.reference === '' ? null : (
        <p>
          Support reference: <code data-testid="support-reference">{refusal.reference}</code>
        </p>
      )}
    </section>
  );
}
