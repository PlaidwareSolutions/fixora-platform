import { type ClaimRefusal, claimCopy } from '../../lib/claims/refusals';

/** One refusal of the server, in its own words and with the support reference (FIX-OPSW-009 D-8). */
export function ClaimNotice({ refusal }: { readonly refusal: ClaimRefusal }) {
  const copy = claimCopy(refusal.id);
  return (
    <section className="notice-box" role="alert" data-refusal={refusal.id}>
      <p className="notice-title">{copy.title}</p>
      <p>{copy.body}</p>
      {refusal.reference === '' ? null : (
        <p>
          Support reference: <code data-testid="support-reference">{refusal.reference}</code>
        </p>
      )}
    </section>
  );
}
