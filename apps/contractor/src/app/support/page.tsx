'use client';

import Link from 'next/link';

import { PageHead } from '../../components/page';
import { SupportContact } from '../../components/support-contact';
import { offersSection } from '../../lib/org-context';
import { useOrganization } from '../../lib/organization';
import { ROUTES } from '../../lib/routes';

/** What an administrator can look up without waiting for anybody; `reads`: the page it is read from. */
const SELF_HELP = [
  {
    href: ROUTES.dashboard,
    // the list is on the dashboard of whoever is offered the company's pages
    reads: ROUTES.profile,
    title: 'See what your company has to do',
    icon: 'home',
  },
  {
    href: ROUTES.credentials,
    reads: ROUTES.credentials,
    title: 'Look at a license or certificate',
    icon: 'badge',
  },
  {
    href: ROUTES.technicians,
    reads: ROUTES.technicians,
    title: 'See why a technician cannot take jobs',
    icon: 'team',
  },
] as const;

/**
 * `/support`: where every "contact Fixora support" of the app leads. As on the homeowner app's page,
 * the contact is the one staff activated (FIX-MGMT-008 Part 2); the real one is not decided (FD-15,
 * OD-W11-09). The rest of the page does not wait for it.
 */
export default function SupportPage() {
  const { view } = useOrganization();
  // only what this person is offered; nothing before that is known
  const offered = SELF_HELP.filter(
    ({ reads }) => view.phase === 'ready' && offersSection(view.role, reads),
  );
  return (
    <>
      <PageHead
        title="Support"
        lead="If a page showed you a support reference, keep it: it lets us find what happened."
      />
      <div className="split">
        <SupportContact />
        {offered.length === 0 ? null : (
          <section className="card" aria-labelledby="self-help">
            <h2 id="self-help">What you can do now</h2>
            <ul className="rows">
              {offered.map(({ href, title, icon }) => (
                <li key={href}>
                  <span className="icon-chip" data-icon={icon} aria-hidden="true" />
                  <span className="row-text">
                    <Link href={href} className="row-title">
                      {title}
                    </Link>
                  </span>
                </li>
              ))}
            </ul>
          </section>
        )}
      </div>
    </>
  );
}
