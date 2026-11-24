import { AppInfo } from '../../components/pwa/pwa-notices';

/**
 * `/support`: the support path. The contact details are not decided yet (placeholder, not for
 * release). FIX-HO-018: the build identity a support conversation asks for.
 */
export default function SupportPage() {
  return (
    <section>
      <h1>Support</h1>
      <p>
        <strong>Placeholder — not for release.</strong> Support contact details are being set up. If
        a page showed you a support reference, keep it: it lets us find what happened.
      </p>
      <AppInfo />
    </section>
  );
}
