'use client';

import type { PropertyResponse } from '@fixora/api-client';
import Link from 'next/link';
import { useEffect, useRef, useState } from 'react';

import { useServices } from '../../lib/app-context';
import {
  type AddressErrors,
  type AddressFields,
  addressFields,
  buildAddressPayload,
  payloadKey,
  validateAddress,
} from '../../lib/onboarding-property/address';
import type { Failure } from '../../lib/onboarding-property/out-state';
import { useAlive } from '../../lib/onboarding-property/use-alive';
import { useCommandBook } from '../../lib/onboarding-property/use-command-book';
import { addressLine } from '../../lib/property-dashboard/views';
import { ROUTES } from '../../lib/routes';
import { AddressFormView } from '../onboarding/address-form';
import { StateView } from '../state-view';
import { EditGate } from './edit-gate';

const HEADING = 'Change the address';

/** The address as the server now holds it, and whether it matched an area Fixora serves. */
export function AddressSaved({ property }: { readonly property: PropertyResponse }) {
  return (
    <section className="card narrow plain" data-testid="address-saved">
      <span aria-hidden="true" className="icon-chip" data-icon="check" />
      <h1 tabIndex={-1}>Your address is saved</h1>
      <p className="lead">{addressLine(property.address)}</p>
      {property.geography.market_id === null ? (
        <p data-testid="address-not-served">
          Fixora does not serve this address yet, so a technician cannot be requested for it. Your
          home stays saved.
        </p>
      ) : null}
      <p className="actions">
        <Link href={ROUTES.propertyFor(property.property_id)} className="button">
          Back to your home
        </Link>
      </p>
    </section>
  );
}

function AddressEdit({
  property,
  recheck,
}: {
  readonly property: PropertyResponse;
  readonly recheck: () => void;
}) {
  const { api } = useServices();
  const commands = useCommandBook(recheck);
  const alive = useAlive();
  // what the person types stays through a re-read; the version sent is always the newest one read
  const [fields, setFields] = useState<AddressFields>(() => addressFields(property.address));
  const [errors, setErrors] = useState<AddressErrors>({});
  const [unchanged, setUnchanged] = useState(false);
  const [failure, setFailure] = useState<Failure | undefined>(undefined);
  const [saved, setSaved] = useState<PropertyResponse | undefined>(undefined);
  const shown = useRef(false);
  useEffect(() => {
    if (saved === undefined || shown.current) return;
    shown.current = true;
    document.querySelector('h1')?.focus();
  }, [saved]);

  const submit = async (): Promise<void> => {
    const found = validateAddress(fields);
    setErrors(found);
    setFailure(undefined);
    if (Object.keys(found).length > 0) return;
    const key = payloadKey(property.property_id, fields);
    const same = key === payloadKey(property.property_id, addressFields(property.address));
    setUnchanged(same);
    if (same) return;
    const outcome = await commands.run('address', `${String(property.version)}|${key}`, (intent) =>
      api.call('updatePropertyAddress', {
        params: { propertyId: property.property_id },
        body: { expected_version: property.version, address: buildAddressPayload(fields) },
        idempotencyKey: intent.idempotencyKey,
        correlationId: intent.correlationId,
      }),
    );
    if (!alive()) return;
    if (outcome.ok) setSaved(outcome.data);
    else {
      setFailure({
        state: outcome.state,
        failure: outcome.failure,
        retryAfterMs: outcome.retryAfterMs,
      });
    }
  };

  if (saved !== undefined) return <AddressSaved property={saved} />;
  return (
    <div className="form-page">
      <AddressFormView
        heading={HEADING}
        lead="Correct a mistake in the address of this home."
        submitLabel="Save the address"
        busyLabel="Saving"
        fields={fields}
        errors={errors}
        busy={commands.pending !== undefined}
        onChange={(name, value) => {
          setUnchanged(false);
          setFields((current) => ({ ...current, [name]: value }));
        }}
        onSubmit={() => void submit()}
      >
        <p className="help">
          If you moved, <Link href={ROUTES.propertyOnboarding}>add your new home</Link> instead:
          what is recorded here belongs to this one. If a visit is already booked, tell{' '}
          <Link href={ROUTES.support}>support</Link> about the change too.
        </p>
        {unchanged ? (
          <p role="status" className="notice">
            Nothing has changed yet.
          </p>
        ) : null}
        {failure === undefined ? null : (
          <>
            {failure.state === 'forbidden' ? (
              <p role="alert">Your account cannot change this home.</p>
            ) : null}
            <StateView
              state={failure.state}
              reference={failure.failure.correlationId}
              retryAfterMs={failure.retryAfterMs}
              alwaysRetry
              onRetry={() => void submit()}
            />
          </>
        )}
      </AddressFormView>
      <p className="foot-links">
        <Link href={ROUTES.propertyFor(property.property_id)}>Back to your home</Link>
      </p>
    </div>
  );
}

export function AddressEditPage() {
  return (
    <EditGate heading={HEADING}>
      {({ property }, recheck) => (
        <AddressEdit key={property.property_id} property={property} recheck={recheck} />
      )}
    </EditGate>
  );
}
