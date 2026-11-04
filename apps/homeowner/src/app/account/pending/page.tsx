import Link from 'next/link';

import { ROUTES } from '../../../lib/routes';

/** `/account/pending`: an account whose email is not verified yet (OD-ID-002-02); no household creation. */
export default function AccountPendingPage() {
  return (
    <section>
      <h1>Your account is almost ready</h1>
      <p>
        We are confirming your email address. Once it is confirmed you can create your household.
      </p>
      <p>
        <Link href={ROUTES.support}>Contact support</Link>
      </p>
    </section>
  );
}
