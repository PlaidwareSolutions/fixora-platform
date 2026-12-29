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
  changedIdentifiers,
  identifierEditErrors,
  identifiersOf,
  partlySaved,
  sameNumber,
} from '../../lib/onboarding-property/identifier-edit';
import { type Failure, withoutConflict } from '../../lib/onboarding-property/out-state';
import { answerClash, savedField, typeInto, useDraft } from '../../lib/onboarding-property/rebase';
import { useAlive } from '../../lib/onboarding-property/use-alive';
import { useCommandBook } from '../../lib/onboarding-property/use-command-book';
import { ROUTES } from '../../lib/routes';
import { StateView } from '../state-view';
import { ChangedMeanwhile, ClashChoice } from './changed-meanwhile';
import { EditGate, ReadingAgain } from './edit-gate';

const HEADING = 'Correct model and serial number';
const LABEL: Readonly<Record<IdentifierType, string>> = {
  model: 'Model number',
  serial: 'Serial number',
};

function EquipmentEdit({
  propertyId,
  version,
  equipment,
  reread,
}: {
  readonly propertyId: string;
  readonly version: number;
  readonly equipment: EquipmentResponse;
  readonly reread: () => Promise<void>;
}) {
  const { api } = useServices();
  const router = useRouter();
  const commands = useCommandBook(reread);
  const alive = useAlive();
  const [draft, setDraft] = useDraft(version, identifiersOf(equipment.identifiers), sameNumber);
  const { base, typed } = draft;
  const [checked, setChecked] = useState(false);
  const [unchanged, setUnchanged] = useState(false);
  // from the first number sent until the page changes: no second press in between, nor after it
  const [busy, setBusy] = useState(false);
  const [savedHere, setSavedHere] = useState<readonly IdentifierType[]>([]);
  const [failure, setFailure] = useState<(Failure & { readonly type: IdentifierType }) | undefined>(
    undefined,
  );
  const errors = checked ? identifierEditErrors(base, typed) : {};
  const itemPage = ROUTES.propertyEquipmentItem(propertyId, equipment.equipment_id);

  const save = async (): Promise<void> => {
    setChecked(true);
    setFailure(undefined);
    if (Object.keys(identifierEditErrors(base, typed)).length > 0) return;
    if (draft.clashes.length > 0) return;
    setDraft((current) => ({ ...current, moved: [] }));
    const changed = changedIdentifiers(base, typed);
    setUnchanged(changed.length === 0);
    if (changed.length === 0) return;
    setBusy(true);
    // each number is its own change of the home, sent with the version the one before it returned
    let expected = draft.version;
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
        setBusy(false);
        setFailure({
          type,
          state: outcome.state,
          failure: outcome.failure,
          retryAfterMs: outcome.retryAfterMs,
        });
        return;
      }
      expected = outcome.data.version;
      // a new try sends only what is not saved yet
      setDraft((current) => savedField(current, type, value.trim(), outcome.data.version));
      setSavedHere((current) => [...current.filter((other) => other !== type), type]);
    }
    router.push(itemPage);
  };

  const partly =
    failure === undefined
      ? undefined
      : partlySaved(LABEL, savedHere, failure.type, failure.failure);
  const changedElsewhere = draft.clashes.length > 0 || draft.moved.length > 0;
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
        <h1 tabIndex={-1}>{HEADING}</h1>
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
                aria-describedby={
                  [
                    ...(errors[type] === undefined ? [] : [`edit-${type}-error`]),
                    ...(draft.clashes.includes(type) ? [`edit-${type}-note`] : []),
                  ].join(' ') || undefined
                }
                onChange={(event) => {
                  const { value } = event.target;
                  setUnchanged(false);
                  setDraft((current) => typeInto(current, type, value));
                }}
              />
              {errors[type] === undefined ? null : (
                <span id={`edit-${type}-error`} role="alert" className="field-error">
                  {errors[type]}
                </span>
              )}
              {draft.clashes.includes(type) ? (
                <ClashChoice
                  id={`edit-${type}-note`}
                  inputId={`edit-${type}`}
                  label={LABEL[type]}
                  saved={base[type]}
                  onAnswer={(keep) => {
                    setDraft((current) => answerClash(current, type, keep));
                    // the last answer settles the conflict: there is nothing left to try again
                    if (draft.clashes.length === 1) setFailure(withoutConflict);
                  }}
                />
              ) : null}
            </p>
          ))}
        </div>
        {unchanged ? (
          <p role="status" className="notice">
            Nothing has changed yet.
          </p>
        ) : null}
        <ReadingAgain on={commands.rereading !== undefined} />
        <ChangedMeanwhile draft={draft} labels={LABEL} />
        {partly === undefined ? null : (
          <p role="status" className="notice" data-testid="partly-saved">
            {partly}
          </p>
        )}
        {failure === undefined ||
        (changedElsewhere && failure.state === 'conflict') ? null : settled ? (
          <p role="alert" className="notice" data-testid="number-confirmed">
            {LABEL[failure.type]}: this one is already confirmed, so it cannot be changed here. If
            it is wrong,{' '}
            <Link className="in-text" href={ROUTES.support}>
              contact support
            </Link>
            .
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
        <button type="submit" disabled={busy}>
          {busy ? 'Saving' : 'Save'}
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
      {({ property, equipment }, reread) => {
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
            reread={reread}
          />
        );
      }}
    </EditGate>
  );
}
