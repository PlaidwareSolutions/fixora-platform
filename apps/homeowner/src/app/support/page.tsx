import Link from 'next/link';

import { Placeholder } from '../../components/placeholder';
import { AppInfo } from '../../components/pwa/pwa-notices';
import { ROUTES } from '../../lib/routes';

/** What a person can already do here without waiting for anybody. */
const SELF_HELP = [
  { href: ROUTES.services, title: 'See where a service stands', icon: 'wrench' },
  { href: ROUTES.accountPreferences, title: 'Choose your notifications', icon: 'bell' },
  { href: ROUTES.accountPrivacy, title: 'Your consents and your data', icon: 'shield' },
] as const;

/**
 * `/support`: the support path. The contact ways and hours are drafts (FD-15, OD-W11-09): the number
 * is one reserved for fiction and the address one that no mail can reach, neither is a link, and the
 * page says that they are not open. FIX-HO-018: the build identity a support conversation asks for.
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
            <Placeholder status="not-for-release" />
          </p>
        </section>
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
