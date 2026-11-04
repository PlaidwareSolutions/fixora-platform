import Link from 'next/link';

import type { EquipmentResponse, PropertyResponse } from '@fixora/api-client';

import { addressLine, geographyRows, type PickerItem } from '../../lib/property-dashboard/views';
import { attributeLabel } from '../../lib/property-dashboard/fact-detail';

/** Presentational pieces of the property screens (FIX-HO-003 D2, D7, D10, D12): props in, markup out. */

export function PropertySummary({ property }: { readonly property: PropertyResponse }) {
  const rows = geographyRows(property.geography);
  return (
    <dl aria-label="Your home" className="summary">
      <dt>Address</dt>
      <dd>{addressLine(property.address)}</dd>
      {rows.map((row) => (
        <div key={row.term}>
          <dt>{row.term}</dt>
          <dd>{row.value}</dd>
        </div>
      ))}
    </dl>
  );
}

export function PropertyPicker({
  items,
  hrefFor,
}: {
  readonly items: readonly PickerItem[];
  readonly hrefFor: (propertyId: string) => string;
}) {
  return (
    <ul aria-label="Your homes">
      {items.map((item) => (
        <li key={item.propertyId}>
          <Link href={hrefFor(item.propertyId)}>{item.address}</Link> ({item.status})
        </li>
      ))}
    </ul>
  );
}

export function EquipmentTable({
  equipment,
  hrefFor,
}: {
  readonly equipment: readonly EquipmentResponse[];
  readonly hrefFor: (equipmentId: string) => string;
}) {
  return (
    <table>
      <caption>Equipment</caption>
      <thead>
        <tr>
          <th scope="col">Item</th>
          <th scope="col">Model</th>
          <th scope="col">Serial number</th>
        </tr>
      </thead>
      <tbody>
        {equipment.map((item) => (
          <tr key={item.equipment_id}>
            <th scope="row">
              <Link href={hrefFor(item.equipment_id)}>{attributeLabel(item.category_key)}</Link>
            </th>
            <td>{item.identifiers.model ?? 'Not stated'}</td>
            <td>{item.identifiers.serial ?? 'Not stated'}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

/** "Nothing is recorded yet", with the link to the equipment step (FIX-HO-002's page). */
export function EmptyTwin({ addHref }: { readonly addHref: string }) {
  return (
    <section className="state" data-state="empty" role="status" aria-live="polite">
      <h2>Nothing is recorded yet</h2>
      <p>No systems or equipment are recorded for this home.</p>
      <p>
        <Link href={addHref}>Add equipment</Link>
      </p>
    </section>
  );
}

/** The bounded 404 for a just-created property (ADR-0011 P-a; D7): never an error, never another home. */
export function PendingAccess({
  waiting,
  onRecheck,
}: {
  readonly waiting: boolean;
  readonly onRecheck?: () => void;
}) {
  return (
    <section
      className="state"
      data-state={waiting ? 'access_setting_up' : 'access_pending'}
      role="status"
      aria-live="polite"
    >
      {waiting ? (
        <>
          <h2>Setting up access to your home</h2>
          <p>This usually takes a moment.</p>
        </>
      ) : (
        <>
          <h2>Your home is saved</h2>
          <p>We are still finishing setting up access.</p>
          {onRecheck === undefined ? null : (
            <button type="button" onClick={onRecheck}>
              Check again
            </button>
          )}
        </>
      )}
    </section>
  );
}

/** Kept data through a retryable failure, never presented as current. */
export function StaleNotice({ onRetry }: { readonly onRetry?: () => void }) {
  return (
    <p role="status" aria-live="polite" data-testid="stale-notice">
      This may be out of date.{' '}
      {onRetry === undefined ? null : (
        <button type="button" onClick={onRetry}>
          Try again
        </button>
      )}
    </p>
  );
}
