'use client';

import type { EquipmentResponse } from '@fixora/api-client';
import { useEffect, useRef, useState } from 'react';

import { useServices } from '../../lib/app-context';
import { identifierError, identifierPayload } from '../../lib/onboarding-property/equipment';
import { useAlive } from '../../lib/onboarding-property/use-alive';
import { useCommandBook } from '../../lib/onboarding-property/use-command-book';
import { ReadingAgain } from '../property-edit/edit-gate';
import { StateView, type ViewState } from '../state-view';
import { LabelPhoto } from '../label-photo/label-photo';

const FIELDS = [
  { type: 'model', label: 'Model number' },
  { type: 'serial', label: 'Serial number' },
] as const;

interface Notice {
  readonly state: ViewState;
  readonly reference: string;
  readonly retryAfterMs?: number | undefined;
}

/**
 * Adds the model or serial number an item does not have yet, typed or from a photo of its label
 * (FIX-HO-023 D-2). It offers only what is missing, saves what the person sees in the fields when they
 * press save, and records it as their statement, as the "Add equipment" step does.
 */
export function IdentifyEquipment({
  propertyId,
  equipment,
  version,
  onReread,
}: {
  readonly propertyId: string;
  readonly equipment: EquipmentResponse;
  /** The property's version, as read with the item. */
  readonly version: number;
  /** Reads the item again; settled once that read has answered. */
  readonly onReread: () => Promise<void>;
}) {
  const { api } = useServices();
  const alive = useAlive();
  const commands = useCommandBook(onReread);
  const [values, setValues] = useState({ model: '', serial: '' });
  const [saves, setSaves] = useState(0);
  // the item is read again after a save; until that arrives, `version` is the old one
  const [lastVersion, setLastVersion] = useState(0);
  const [tried, setTried] = useState(false);
  const [asked, setAsked] = useState(false);
  const [notice, setNotice] = useState<Notice | undefined>(undefined);
  const button = useRef<HTMLButtonElement>(null);
  // the pressed button is switched off while it saves: after a failure the focus is not lost
  useEffect(() => {
    if (notice !== undefined && document.activeElement === document.body) button.current?.focus();
  }, [notice]);
  // a success is heard as well: the focus goes to the heading that says what was saved, unless the
  // person has gone on to something else since the press
  const [justSaved, setJustSaved] = useState<
    { readonly text: string; readonly pressedFrom: Element | null } | undefined
  >(undefined);
  const savedHeading = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    if (justSaved === undefined) return;
    const { activeElement } = document;
    if (activeElement === document.body || activeElement === justSaved.pressedFrom)
      savedHeading.current?.focus();
  }, [justSaved]);
  // it stays when the last number was saved and the form is gone
  const said =
    justSaved === undefined ? null : (
      <h2 ref={savedHeading} tabIndex={-1} data-testid="just-saved">
        {justSaved.text}
      </h2>
    );
  const missing = FIELDS.filter(({ type }) => equipment.identifiers[type] === null);
  if (missing.length === 0) return said;

  const typed = missing.filter(({ type }) => values[type].trim() !== '');
  const errors = {
    model: identifierError(values.model),
    serial: identifierError(values.serial),
  };
  const nothing = asked && typed.length === 0;

  const save = async (): Promise<void> => {
    setAsked(true);
    setNotice(undefined);
    setJustSaved(undefined);
    const pressedFrom = document.activeElement;
    if (typed.length === 0 || typed.some(({ type }) => errors[type] !== undefined)) return;
    setTried(true);
    const start = Math.max(version, lastVersion);
    let expected = start;
    for (const { type } of typed) {
      const value = values[type].trim();
      const outcome = await commands.run(type, `${String(expected)}|${value}`, (intent) =>
        api.call('identifyEquipment', {
          params: { propertyId, equipmentId: equipment.equipment_id },
          body: identifierPayload(expected, type, value),
          idempotencyKey: intent.idempotencyKey,
          correlationId: intent.correlationId,
        }),
      );
      if (!alive()) return;
      if (!outcome.ok) {
        setNotice({
          state: outcome.state,
          reference: outcome.failure.correlationId,
          retryAfterMs: outcome.retryAfterMs,
        });
        // what was saved before this one is shown as saved; the rest stays in its field
        if (expected !== start && outcome.state !== 'conflict') void onReread();
        return;
      }
      expected = outcome.data.version;
      setLastVersion(expected);
      setSaves((count) => count + 1);
      setValues((current) => ({ ...current, [type]: '' }));
    }
    setAsked(false);
    const saved = typed.map(({ label }) => label).join(' and ');
    setJustSaved({ text: `${saved.charAt(0)}${saved.slice(1).toLowerCase()} saved`, pressedFrom });
    void onReread();
  };

  const names = missing.map(({ label }) => label.toLowerCase()).join(' and ');
  const focusFirst = (): void => {
    document.getElementById(`identify-${missing[0]?.type ?? 'model'}`)?.focus();
  };
  return (
    <>
      {said}
      <form
        className="card"
        aria-labelledby="identify-heading"
        data-testid="identify-equipment"
        onSubmit={(event) => {
          event.preventDefault();
          void save();
        }}
      >
        <h2 id="identify-heading">Add the {names}</h2>
        <p>It helps a technician bring the right parts.</p>
        <LabelPhoto
          propertyId={propertyId}
          wanted={missing.map(({ type }) => type)}
          current={values}
          saved={saves}
          nothingSaved={!tried}
          onUse={(numbers) => {
            setValues((current) => ({ ...current, ...numbers }));
          }}
          onType={focusFirst}
        />
        <div className="fields pairs">
          {missing.map(({ type, label }) => {
            const error = errors[type];
            return (
              <p key={type}>
                <label htmlFor={`identify-${type}`}>{label}</label>
                <input
                  id={`identify-${type}`}
                  type="text"
                  autoComplete="off"
                  autoCapitalize="characters"
                  spellCheck={false}
                  value={values[type]}
                  aria-invalid={error === undefined ? undefined : true}
                  aria-describedby={error === undefined ? undefined : `identify-${type}-error`}
                  onChange={(event) => {
                    const { value } = event.target;
                    setValues((current) => ({ ...current, [type]: value }));
                  }}
                />
                {error === undefined ? null : (
                  <span id={`identify-${type}-error`} role="alert" className="field-error">
                    {error}
                  </span>
                )}
              </p>
            );
          })}
        </div>
        {nothing ? (
          <p role="alert" className="field-error">
            Type a number first, or leave this for later.
          </p>
        ) : null}
        <ReadingAgain on={commands.rereading !== undefined} />
        {notice === undefined ? null : (
          <StateView
            state={notice.state}
            change
            reference={notice.reference}
            retryAfterMs={notice.retryAfterMs}
            alwaysRetry
            onRetry={() => void save()}
          />
        )}
        <button ref={button} type="submit" disabled={commands.pending !== undefined}>
          Save
        </button>
      </form>
    </>
  );
}
