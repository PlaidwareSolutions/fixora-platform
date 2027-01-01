import type { ReactNode, Ref } from 'react';

import type { PropertyTwinResponse } from '@fixora/api-client';

import {
  EQUIPMENT_LABELS,
  type EquipmentCategory,
  SYSTEM_CATEGORIES,
  SYSTEM_LABELS,
  type SystemCategory,
  currentSystemCategory,
  equipmentFor,
  equipmentLabel,
  systemLabel,
} from '../../lib/onboarding-property/equipment';

export interface EquipmentValues {
  readonly systemCategory: SystemCategory;
  readonly systemId: string;
  readonly equipmentCategory: EquipmentCategory;
  readonly model: string;
  readonly serial: string;
}

type NumberType = 'model' | 'serial';
const NAMES: Readonly<Record<NumberType, string>> = {
  model: 'model number',
  serial: 'serial number',
};

/** An item that was added while one of its numbers could not be saved. */
export interface UnfinishedItem {
  readonly equipmentId: string;
  readonly systemId: string;
  readonly category: EquipmentCategory;
  /** What the server confirmed. */
  readonly saved: Readonly<Partial<Record<NumberType, string>>>;
}

/** The equipment step (D5): add a system, then equipment with optional model and serial; finish or skip. */
export function EquipmentStepView({
  twin,
  later = false,
  values,
  errors,
  busy,
  onChange,
  onAddSystem,
  onAddEquipment,
  onFinish,
  unfinished,
  pending = [],
  nothingTyped = false,
  headingRef,
  justAdded,
  addedRef,
  onDifferentItem,
  systemNotice,
  equipmentNotice,
  labelPhoto,
}: {
  readonly twin: PropertyTwinResponse;
  /** Opened from the equipment list: adding more, not a step to skip. */
  readonly later?: boolean;
  readonly values: EquipmentValues;
  readonly errors: { readonly model?: string | undefined; readonly serial?: string | undefined };
  readonly busy: boolean;
  readonly onChange: <K extends keyof EquipmentValues>(name: K, value: EquipmentValues[K]) => void;
  readonly onAddSystem: () => void;
  readonly onAddEquipment: () => void;
  readonly onFinish: () => void;
  readonly unfinished?: UnfinishedItem | undefined;
  /** The numbers the main button would save now. */
  readonly pending?: readonly NumberType[];
  /** The button of an unfinished item was pressed with no number to save. */
  readonly nothingTyped?: boolean;
  readonly headingRef?: Ref<HTMLHeadingElement>;
  /** What the last press added: a heading, because it takes the focus and is read out. */
  readonly justAdded?: string | undefined;
  readonly addedRef?: Ref<HTMLHeadingElement>;
  /** Leaves the unfinished item as it is, in the list, and starts an empty form. */
  readonly onDifferentItem?: () => void;
  readonly systemNotice?: ReactNode;
  readonly equipmentNotice?: ReactNode;
  /** FIX-HO-023: the label photo, above the two numbers it can fill in; nothing where it is off. */
  readonly labelPhoto?: ReactNode;
}) {
  const saved = (['model', 'serial'] as const).filter(
    (type) => unfinished?.saved[type] !== undefined,
  );
  const missing = (['model', 'serial'] as const).filter((type) => !saved.includes(type));
  const [only, ...others] = pending.length > 0 ? pending : missing;
  const main =
    unfinished === undefined
      ? 'Add equipment'
      : only === undefined || others.length > 0
        ? 'Save'
        : `Save the ${NAMES[only]}`;
  const replaces = (type: NumberType): string | undefined =>
    pending.includes(type) ? unfinished?.saved[type] : undefined;
  const replacesNote = (type: NumberType) =>
    replaces(type) === undefined ? null : (
      <span id={`equipment-${type}-replaces`} className="help">
        Replaces {replaces(type)}
      </span>
    );
  const added = twin.systems.length > 0 || twin.equipment.length > 0;
  const systemKey = currentSystemCategory(twin, values.systemId);
  return (
    <>
      <h1>{later ? 'Add equipment' : 'Tell us about your equipment'}</h1>
      <p className="lead">
        {later
          ? 'Add a system if yours is not listed, then the item that belongs to it.'
          : 'This step is optional. You can skip it and add equipment later.'}
      </p>
      {added || justAdded !== undefined ? (
        <section aria-labelledby="added-heading">
          <h2 id="added-heading">Added so far</h2>
          {justAdded === undefined ? null : (
            <h3 ref={addedRef} tabIndex={-1} data-testid="just-added">
              {justAdded}
            </h3>
          )}
          <ul data-testid="added-list" className="plain-rows">
            {twin.systems.map((system) => (
              <li key={system.system_id}>
                System: {systemLabel(currentSystemCategory(twin, system.system_id))}
              </li>
            ))}
            {twin.equipment.map((item) => (
              <li key={item.equipment_id}>Equipment: {equipmentLabel(item.category_key)}</li>
            ))}
          </ul>
        </section>
      ) : null}
      <form
        className="card"
        aria-labelledby="system-heading"
        onSubmit={(event) => {
          event.preventDefault();
          onAddSystem();
        }}
      >
        <h2 id="system-heading">Add a system</h2>
        <p>
          <label htmlFor="system-category">Kind of system</label>
          <select
            id="system-category"
            value={values.systemCategory}
            onChange={(event) => {
              onChange('systemCategory', event.target.value as SystemCategory);
            }}
          >
            {SYSTEM_CATEGORIES.map((key) => (
              <option key={key} value={key}>
                {SYSTEM_LABELS[key]}
              </option>
            ))}
          </select>
        </p>
        {systemNotice}
        <button
          id="system-save"
          className={added ? 'secondary' : undefined}
          type="submit"
          disabled={busy}
        >
          Add system
        </button>
      </form>
      {twin.systems.length === 0 ? null : (
        <form
          className="card"
          aria-labelledby="equipment-heading"
          onSubmit={(event) => {
            event.preventDefault();
            onAddEquipment();
          }}
        >
          <h2 id="equipment-heading" ref={headingRef} tabIndex={-1}>
            {unfinished === undefined
              ? 'Add equipment'
              : `Finish adding: ${equipmentLabel(unfinished.category)}`}
          </h2>
          {unfinished === undefined ? null : (
            <div data-testid="unfinished">
              <p>
                This item is in your list.
                {saved.length === 0
                  ? null
                  : ` Saved: ${saved.map((type) => `${NAMES[type]} ${unfinished.saved[type] ?? ''}`).join(', ')}.`}
                {missing.length === 0
                  ? null
                  : ` Still to save: ${missing.map((type) => NAMES[type]).join(' and ')}.`}
              </p>
              <p className="help">
                For another unit, or another system or type, press “Add a different item”.
              </p>
            </div>
          )}
          <div className="fields pairs">
            <p>
              <label htmlFor="equipment-system">System</label>
              <select
                id="equipment-system"
                value={values.systemId}
                disabled={unfinished !== undefined}
                onChange={(event) => {
                  onChange('systemId', event.target.value);
                }}
              >
                {twin.systems.map((system) => (
                  <option key={system.system_id} value={system.system_id}>
                    {systemLabel(currentSystemCategory(twin, system.system_id))}
                  </option>
                ))}
              </select>
            </p>
            <p>
              <label htmlFor="equipment-category">Type of equipment</label>
              <select
                id="equipment-category"
                value={values.equipmentCategory}
                disabled={unfinished !== undefined}
                onChange={(event) => {
                  onChange('equipmentCategory', event.target.value as EquipmentCategory);
                }}
              >
                {equipmentFor(systemKey).map((key) => (
                  <option key={key} value={key}>
                    {EQUIPMENT_LABELS[key]}
                  </option>
                ))}
              </select>
            </p>
          </div>
          {labelPhoto}
          <div className="fields pairs">
            <p>
              <label htmlFor="equipment-model">Model number (optional)</label>
              <input
                id="equipment-model"
                type="text"
                autoComplete="off"
                value={values.model}
                aria-invalid={errors.model === undefined ? undefined : true}
                aria-describedby={
                  replaces('model') === undefined ? undefined : 'equipment-model-replaces'
                }
                onChange={(event) => {
                  onChange('model', event.target.value);
                }}
              />
              {replacesNote('model')}
              {errors.model === undefined ? null : (
                <span role="alert" className="field-error">
                  {errors.model}
                </span>
              )}
            </p>
            <p>
              <label htmlFor="equipment-serial">Serial number (optional)</label>
              <input
                id="equipment-serial"
                type="text"
                autoComplete="off"
                value={values.serial}
                aria-invalid={errors.serial === undefined ? undefined : true}
                aria-describedby={
                  replaces('serial') === undefined ? undefined : 'equipment-serial-replaces'
                }
                onChange={(event) => {
                  onChange('serial', event.target.value);
                }}
              />
              {replacesNote('serial')}
              {errors.serial === undefined ? null : (
                <span role="alert" className="field-error">
                  {errors.serial}
                </span>
              )}
            </p>
          </div>
          {nothingTyped ? (
            <p role="alert" className="field-error">
              Type a number to save, or press “Add a different item”.
            </p>
          ) : null}
          {equipmentNotice}
          <p className="actions">
            <button
              id="equipment-save"
              className={unfinished === undefined ? 'secondary' : undefined}
              type="submit"
              disabled={busy}
            >
              {main}
            </button>
            {unfinished === undefined ? null : (
              <button className="secondary" type="button" disabled={busy} onClick={onDifferentItem}>
                Add a different item
              </button>
            )}
          </p>
        </form>
      )}
      <p>
        <button
          className={added ? undefined : 'secondary'}
          type="button"
          disabled={busy}
          onClick={onFinish}
        >
          {later ? 'Back to the equipment list' : added ? 'Finish' : 'Skip for now'}
        </button>
      </p>
    </>
  );
}
