'use client';

import { PageHead } from '../../components/page-head';
import { Protected } from '../../components/protected';
import { TechnicianContextScreen } from '../../components/technician-context';

/** `/home`: the technician's own context, protected (signed-out access goes to sign-in). */
export default function HomePage() {
  return (
    <Protected>
      <PageHead
        title="Your technician profile"
        lead="Whether you can take work, and how your profile stands at each company."
      />
      <TechnicianContextScreen />
    </Protected>
  );
}
