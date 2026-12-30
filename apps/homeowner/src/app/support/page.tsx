import Link from 'next/link';

import { AppInfo } from '../../components/pwa/pwa-notices';
import { SupportContact } from '../../components/support-contact';
import { ROUTES } from '../../lib/routes';

/** What a person can already do here without waiting for anybody. */
const SELF_HELP = [
  { href: ROUTES.services, title: 'See where a service stands', icon: 'tools' },
  { href: ROUTES.accountPreferences, title: 'Choose your notifications', icon: 'bell' },
  { href: ROUTES.accountPrivacy, title: 'Your consents and your data', icon: 'shield' },
] as const;

/**
 * `/support`: the support path. The contact is the one staff activated (FIX-MGMT-008 Part 2); the real
 * one is not decided (FD-15, OD-W11-09). The rest of the page does not wait for it. FIX-HO-018: the build identity a support conversation asks for.
 */
export default function SupportPage() {
  return (
    <>
      <div className="page-head">
        <div>
          <h1>Support</h1>
          <p className="lead">
            If a page showed you a support reference, keep it: it lets us find what happened.
          </p>
        </div>
      </div>
      <div className="split">
        <SupportContact />
        <section className="card" aria-labelledby="self-help">
          <h2 id="self-help">What you can do now</h2>
          <ul className="rows">
            {SELF_HELP.map(({ href, title, icon }) => (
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
      </div>
      <AppInfo />
    </>
  );
}
