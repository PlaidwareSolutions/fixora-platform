import { AppInfo } from '../../components/pwa/pwa-notices';
import { TestMark } from '../../components/test-mark';

/**
 * `/support`: the support path. The contact details are not decided yet (placeholder, not for
 * release). FIX-HO-018: the build identity a support conversation asks for.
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
        <section className="card">
          <span className="icon-chip" data-icon="message" aria-hidden="true" />
          <h2>Contact us</h2>
          <p>Support contact details are being set up.</p>
          <TestMark>Placeholder — not for release.</TestMark>
        </section>
        <AppInfo />
      </div>
    </>
  );
}
