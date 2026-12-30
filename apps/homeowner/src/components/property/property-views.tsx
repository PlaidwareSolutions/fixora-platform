import { useId } from 'react';
import Link from 'next/link';

import type { EquipmentResponse, PropertyResponse } from '@fixora/api-client';

import { addressLine, geographyRows, type PickerItem } from '../../lib/property-dashboard/views';
import { categoryLabel } from '../../lib/property-dashboard/fact-detail';

import { Tile } from '../tile';
import { TryAgain } from '../try-again';

/** Presentational pieces of the property screens (FIX-HO-003 D2, D7, D10, D12): props in, markup out. */

export function PropertySummary({ property }: { readonly property: PropertyResponse }) {
  const rows = geographyRows(property.geography);
  return (
    <dl aria-label="Your home" className="card facts-line">
      <div className="wide">
        <dt>Address</dt>
        <dd>{addressLine(property.address)}</dd>
      </div>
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
    <ul aria-label="Your homes" className="grid homes">
      {items.map((item) => (
        <li key={item.propertyId}>
          <Tile
            href={hrefFor(item.propertyId)}
            icon="property"
            title={item.address}
            note={item.status}
          />
        </li>
      ))}
    </ul>
  );
}

/** The model and serial number of an item, or that they are missing, said once. */
function identifiersNote({ model, serial }: EquipmentResponse['identifiers']): string {
  if (model === null && serial === null) return 'No model or serial number yet';
  return `Model: ${model ?? 'not added yet'}. Serial number: ${serial ?? 'not added yet'}.`;
}

/** Every item with its model and serial number: a card each, so a phone shows all of it. */
export function EquipmentList({
  equipment,
  hrefFor,
}: {
  readonly equipment: readonly EquipmentResponse[];
  readonly hrefFor: (equipmentId: string) => string;
}) {
  return (
    <ul aria-label="Equipment" className="grid">
      {equipment.map((item) => (
        <li key={item.equipment_id}>
          <Tile
            href={hrefFor(item.equipment_id)}
            icon="tools"
            title={categoryLabel(item.category_key)}
            note={identifiersNote(item.identifiers)}
          />
        </li>
      ))}
    </ul>
  );
}

/** What one item is, above its facts. */
export function EquipmentSummary({ equipment }: { readonly equipment: EquipmentResponse }) {
  return (
    <dl aria-label="Equipment" className="card facts-line">
      <div>
        <dt>Item</dt>
        <dd>{categoryLabel(equipment.category_key)}</dd>
      </div>
      <div>
        <dt>Model</dt>
        <dd>{equipment.identifiers.model ?? 'Not added yet'}</dd>
      </div>
      <div>
        <dt>Serial number</dt>
        <dd>{equipment.identifiers.serial ?? 'Not added yet'}</dd>
      </div>
    </dl>
  );
}

/** "Nothing is recorded yet", with the link to the equipment step (FIX-HO-002's page). */
export function EmptyTwin({ addHref }: { readonly addHref: string }) {
  return (
    <section className="empty" data-state="empty" role="status" aria-live="polite">
      <span aria-hidden="true" className="icon-chip" data-icon="tools" />
      <h2>Nothing is recorded yet</h2>
      <p>No systems or equipment are recorded for this home.</p>
      <p>
        <Link href={addHref} className="button">
          Add equipment
        </Link>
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
            <TryAgain inRegion onRetry={onRecheck} label="Check again" />
          )}
        </>
      )}
    </section>
  );
}

/** Kept data through a retryable failure, never presented as current. */
export function StaleNotice({ onRetry }: { readonly onRetry?: () => void }) {
  const about = useId();
  return (
    <p className="notice stale" role="status" aria-live="polite" data-testid="stale-notice">
      <span id={about}>This may be out of date.</span>{' '}
      {onRetry === undefined ? null : <TryAgain inRegion onRetry={onRetry} about={about} />}
    </p>
  );
}
