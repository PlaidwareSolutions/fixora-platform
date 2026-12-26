import Link from 'next/link';

import { ROUTES } from '../../../lib/routes';

/** `/account/restricted`: a suspended or closed account, with the support path. */
export default function AccountRestrictedPage() {
  return (
    <section className="narrow">
      <h1>Your account is restricted</h1>
      <div className="empty">
        <span className="icon-chip" data-icon="lock" aria-hidden="true" />
        <p>You cannot make changes right now. Our support team can help.</p>
      </div>
      <p>
        <Link href={ROUTES.support}>Contact support</Link>
      </p>
    </section>
  );
}
