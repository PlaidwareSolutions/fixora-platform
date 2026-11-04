import Link from 'next/link';

import { ROUTES } from '../../../lib/routes';

/** `/account/restricted`: a suspended or closed account, with the support path. */
export default function AccountRestrictedPage() {
  return (
    <section>
      <h1>Your account is restricted</h1>
      <p>You cannot make changes right now. Our support team can help.</p>
      <p>
        <Link href={ROUTES.support}>Contact support</Link>
      </p>
    </section>
  );
}
