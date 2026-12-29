'use client';

import Link from 'next/link';

import { PageHead } from '../../components/page';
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
 * the contact ways and hours are drafts (FD-15, OD-W11-09): the number is one reserved for fiction and
 * the address one that no mail can reach, neither is a link, and the page says that they are not open.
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
        <section className="card" aria-labelledby="contact">
          <span className="icon-chip" data-icon="message" aria-hidden="true" />
          <h2 id="contact">Contact us</h2>
          <dl>
            <dt>Phone</dt>
            <dd>(512) 555-0142</dd>
            <dt>Email</dt>
            <dd>support@fixora.example</dd>
            <dt>Hours</dt>
            <dd>Monday to Friday, 8 am to 6 pm</dd>
          </dl>
          <p className="help">
            These are examples. The support line is not open yet.{' '}
            <small data-status="not-for-release">(Placeholder)</small>
          </p>
        </section>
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
