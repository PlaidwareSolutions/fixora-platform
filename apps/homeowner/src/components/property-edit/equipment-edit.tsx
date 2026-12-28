'use client';

import { type EquipmentResponse, isUuid } from '@fixora/api-client';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useState } from 'react';

import { useServices } from '../../lib/app-context';
import {
  type IdentifierType,
  equipmentLabel,
  identifierPayload,
} from '../../lib/onboarding-property/equipment';
import {
  IDENTIFIER_TYPES,
  type Identifiers,
  changedIdentifiers,
  identifierEditErrors,
  identifiersOf,
} from '../../lib/onboarding-property/identifier-edit';
import type { Failure } from '../../lib/onboarding-property/out-state';
import { useAlive } from '../../lib/onboarding-property/use-alive';
import { useCommandBook } from '../../lib/onboarding-property/use-command-book';
import { ROUTES } from '../../lib/routes';
import { StateView } from '../state-view';
import { EditGate } from './edit-gate';

const HEADING = 'Correct model and serial number';
const LABEL: Readonly<Record<IdentifierType, string>> = {
  model: 'Model number',
  serial: 'Serial number',
};

function EquipmentEdit({
  propertyId,
  version,
  equipment,
  recheck,
}: {
  readonly propertyId: string;
  readonly version: number;
  readonly equipment: EquipmentResponse;
  readonly recheck: () => void;
}) {
  const { api } = useServices();
  const router = useRouter();
  const commands = useCommandBook(recheck);
  const alive = useAlive();
  const recorded = identifiersOf(equipment.identifiers);
  const [typed, setTyped] = useState<Identifiers>(recorded);
  const [checked, setChecked] = useState(false);
  const [unchanged, setUnchanged] = useState(false);
  const [failure, setFailure] = useState<(Failure & { readonly type: IdentifierType }) | undefined>(
    undefined,
  );
  const errors = checked ? identifierEditErrors(recorded, typed) : {};
  const itemPage = ROUTES.propertyEquipmentItem(propertyId, equipment.equipment_id);

  const save = async (): Promise<void> => {
    setChecked(true);
    setFailure(undefined);
    if (Object.keys(identifierEditErrors(recorded, typed)).length > 0) return;
    const changed = changedIdentifiers(recorded, typed);
    setUnchanged(changed.length === 0);
    if (changed.length === 0) return;
    // each number is its own change of the home, sent with the version the one before it returned
    let expected = version;
    for (const type of changed) {
      const value = typed[type];
      const outcome = await commands.run(type, `${String(expected)}|${value.trim()}`, (intent) =>
        api.call('identifyEquipment', {
          params: { propertyId, equipmentId: equipment.equipment_id },
          body: identifierPayload(expected, type, value),
          idempotencyKey: intent.idempotencyKey,
          correlationId: intent.correlationId,
        }),
      );
      if (!alive()) return;
      if (!outcome.ok) {
        setFailure({
          type,
          state: outcome.state,
          failure: outcome.failure,
          retryAfterMs: outcome.retryAfterMs,
        });
        // a number saved before this one is read back, so a new try sends only the rest
        if (type !== changed[0]) recheck();
        return;
      }
      expected = outcome.data.version;
    }
    router.push(itemPage);
  };

  const settled =
    failure?.failure.kind === 'api' && failure.failure.code === 'HOME_FACT_TRANSITION_INVALID';
  return (
    <div className="form-page">
      <form
        className="card form-page"
        noValidate
        onSubmit={(event) => {
          event.preventDefault();
          void save();
        }}
      >
        <h1>{HEADING}</h1>
        <p className="lead">
          {equipmentLabel(equipment.category_key)}. You find both numbers on the label of the item.
        </p>
        <div className="fields pairs">
          {IDENTIFIER_TYPES.map((type) => (
            <p key={type}>
              <label htmlFor={`edit-${type}`}>{LABEL[type]}</label>
              <input
                id={`edit-${type}`}
                type="text"
                autoComplete="off"
                value={typed[type]}
                aria-invalid={errors[type] === undefined ? undefined : true}
                aria-describedby={errors[type] === undefined ? undefined : `edit-${type}-error`}
                onChange={(event) => {
                  const { value } = event.target;
                  setUnchanged(false);
                  setTyped((current) => ({ ...current, [type]: value }));
                }}
              />
              {errors[type] === undefined ? null : (
                <span id={`edit-${type}-error`} role="alert" className="field-error">
                  {errors[type]}
                </span>
              )}
            </p>
          ))}
        </div>
        {unchanged ? (
          <p role="status" className="notice">
            Nothing has changed yet.
          </p>
        ) : null}
        {failure === undefined ? null : settled ? (
          <p role="alert" className="notice" data-testid="number-confirmed">
            {LABEL[failure.type]}: this one is already confirmed, so it cannot be changed here. If
            it is wrong, <Link href={ROUTES.support}>contact support</Link>.
          </p>
        ) : (
          <>
            {failure.state === 'forbidden' ? (
              <p role="alert">Your account cannot change this home.</p>
            ) : null}
            <StateView
              state={failure.state}
              reference={failure.failure.correlationId}
              retryAfterMs={failure.retryAfterMs}
              alwaysRetry
              onRetry={() => void save()}
            />
          </>
        )}
        <button type="submit" disabled={commands.pending !== undefined}>
          {commands.pending === undefined ? 'Save' : 'Saving'}
        </button>
      </form>
      <p className="foot-links">
        <Link href={itemPage}>Back to this item</Link>
      </p>
    </div>
  );
}

export function EquipmentEditPage({ equipmentId }: { readonly equipmentId: string }) {
  return (
    <EditGate heading={HEADING}>
      {({ property, equipment }, recheck) => {
        const item = isUuid(equipmentId)
          ? equipment.find((candidate) => candidate.equipment_id === equipmentId)
          : undefined;
        if (item === undefined) return <StateView state="not_found" pageHeading={HEADING} />;
        return (
          <EquipmentEdit
            key={item.equipment_id}
            propertyId={property.property_id}
            version={property.version}
            equipment={item}
            recheck={recheck}
          />
        );
      }}
    </EditGate>
  );
}
