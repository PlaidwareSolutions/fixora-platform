import { type PaymentRefusal, eligibilityReason, paymentCopy } from '../../lib/payments/refusals';

/** One refusal of the server, in its own words and with the support reference (FIX-OPSW-008 D-8). */
export function PaymentNotice({ refusal }: { readonly refusal: PaymentRefusal }) {
  const copy = paymentCopy(refusal.id);
  return (
    <section className="notice-box" role="alert" data-refusal={refusal.id}>
      <p className="notice-title">{copy.title}</p>
      <p>{copy.body}</p>
      {refusal.reasons === undefined || refusal.reasons.length === 0 ? null : (
        <ul data-testid="refusal-conditions">
          {refusal.reasons.map((code) => (
            <li key={code}>{eligibilityReason(code)}</li>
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
