'use client';

import Link from 'next/link';
import { useEffect, useSyncExternalStore } from 'react';

import { useServices } from '../../lib/app-context';
import { deviceStorage } from '../../lib/pwa/start';
import { ROUTES } from '../../lib/routes';
import { tourOffer } from '../../lib/tour/tour-offer';

export function TourOfferView({ onRefuse }: { readonly onRefuse: () => void }) {
  return (
    <section className="card tour-offer" aria-labelledby="tour-offer" data-testid="tour-offer">
      <div>
        <h2 id="tour-offer">New to Fixora?</h2>
        <p>See how it works in four short steps.</p>
      </div>
      <p className="actions">
        <Link href={ROUTES.welcome} className="button secondary">
          Take the tour
        </Link>
        <button type="button" className="secondary" onClick={onRefuse}>
          No thanks
        </button>
      </p>
    </section>
  );
}

/**
 * The offer on the home page: a card the person may open, refuse or walk past. Refusing removes the
 * button that was pressed, so the page is told and moves the focus itself.
 */
export function TourOffer({ onRefused }: { readonly onRefused: () => void }) {
  const { reporter } = useServices();
  const offered = useSyncExternalStore(
    (listener) => tourOffer.subscribe(listener),
    () => tourOffer.isOffered(),
    () => false,
  );
  useEffect(() => {
    tourOffer.start(deviceStorage(), (reason) => {
      reporter.report({
        kind: 'error',
        name: 'local_state_rejected',
        route: ROUTES.home,
        code: reason,
      });
    });
  }, [reporter]);
  return offered ? (
    <TourOfferView
      onRefuse={() => {
        tourOffer.answer();
        onRefused();
      }}
    />
  ) : null;
}
