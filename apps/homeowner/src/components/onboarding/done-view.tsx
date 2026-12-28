import Link from 'next/link';

import type { PropertyTwinResponse } from '@fixora/api-client';

import {
  currentSystemCategory,
  equipmentLabel,
  systemLabel,
} from '../../lib/onboarding-property/equipment';
import { statusLabel } from '../../lib/onboarding-property/status';
import { ROUTES } from '../../lib/routes';

/** The confirmation (D4, D10): what the server returned; no provenance wording of its own. */
export function DoneView({ twin }: { readonly twin: PropertyTwinResponse }) {
  const { property } = twin;
  const address = property.address;
  return (
    <section aria-labelledby="done-heading" data-testid="done" className="card form-page">
      <span aria-hidden="true" className="icon-chip" data-icon="check" />
      <h1 id="done-heading" tabIndex={-1}>
        Your home is added
      </h1>
      <dl>
        {address === null ? null : (
          <>
            <dt>Address</dt>
            <dd>
              {address.line1}
              {address.line2 === null ? '' : `, ${address.line2}`}, {address.city},{' '}
              {address.region_code} {address.postal_code}
            </dd>
          </>
        )}
        <dt>Status</dt>
        <dd data-testid="property-status">{statusLabel(property.status)}</dd>
        {property.geography.market_name === null ? null : (
          <>
            <dt>Market</dt>
            <dd>{property.geography.market_name}</dd>
          </>
        )}
      </dl>
      {twin.systems.length === 0 && twin.equipment.length === 0 ? (
        <p>You have not added equipment yet. You can add it any time.</p>
      ) : (
        <>
          <h2>What you added</h2>
          <ul className="plain-rows">
            {twin.systems.map((system) => (
              <li key={system.system_id}>
                {systemLabel(currentSystemCategory(twin, system.system_id))}
              </li>
            ))}
            {twin.equipment.map((item) => (
              <li key={item.equipment_id}>{equipmentLabel(item.category_key)}</li>
            ))}
          </ul>
        </>
      )}
      <p className="actions">
        <Link href={ROUTES.propertyFor(property.property_id)} className="button">
          See your home
        </Link>
        <Link href={ROUTES.home} className="button secondary">
          Back to home
        </Link>
      </p>
    </section>
  );
}
