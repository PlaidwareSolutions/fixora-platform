import type { ReactNode } from 'react';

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
  systemNotice,
  equipmentNotice,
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
  readonly systemNotice?: ReactNode;
  readonly equipmentNotice?: ReactNode;
}) {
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
      {added ? (
        <section aria-labelledby="added-heading">
          <h2 id="added-heading">Added so far</h2>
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
        <button className={added ? 'secondary' : undefined} type="submit" disabled={busy}>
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
          <h2 id="equipment-heading">Add equipment</h2>
          <div className="fields pairs">
            <p>
              <label htmlFor="equipment-system">System</label>
              <select
                id="equipment-system"
                value={values.systemId}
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
            <p>
              <label htmlFor="equipment-model">Model number (optional)</label>
              <input
                id="equipment-model"
                type="text"
                autoComplete="off"
                value={values.model}
                aria-invalid={errors.model === undefined ? undefined : true}
                onChange={(event) => {
                  onChange('model', event.target.value);
                }}
              />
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
                onChange={(event) => {
                  onChange('serial', event.target.value);
                }}
              />
              {errors.serial === undefined ? null : (
                <span role="alert" className="field-error">
                  {errors.serial}
                </span>
              )}
            </p>
          </div>
          {equipmentNotice}
          <button className="secondary" type="submit" disabled={busy}>
            Add equipment
          </button>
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
