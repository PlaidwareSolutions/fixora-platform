'use client';

import { isUuid } from '@fixora/api-client';
import { useRouter, useSearchParams } from 'next/navigation';
import { useState } from 'react';

import { useServices } from '../../lib/app-context';
import {
  equipmentPayload,
  fittingEquipment,
  identifierError,
  identifierPayload,
  systemPayload,
} from '../../lib/onboarding-property/equipment';
import { useAlive } from '../../lib/onboarding-property/use-alive';
import { useCommandBook } from '../../lib/onboarding-property/use-command-book';
import { usePropertyAccess } from '../../lib/onboarding-property/use-property-access';
import { ROUTES } from '../../lib/routes';
import { ArchivedHome } from '../property-edit/edit-gate';
import { StateView, type ViewState } from '../state-view';
import { EquipmentStepView, type EquipmentValues } from './equipment-step-view';

interface Notice {
  readonly state: ViewState;
  readonly reference: string;
  readonly mismatch: boolean;
  readonly retryAfterMs?: number | undefined;
}

interface Progress {
  readonly signature: string;
  equipmentId?: string;
  modelDone: boolean;
  serialDone: boolean;
}

/** `/property/onboard/equipment`: system, equipment, optional model and serial (FIX-HO-002 D5). */
export function EquipmentFlow() {
  const { api, reporter } = useServices();
  const router = useRouter();
  const query = useSearchParams();
  const raw = query.get('property');
  // opened from a home that is already set up: no longer a step of adding it
  const later = query.get('back') === 'list';
  const propertyId = isUuid(raw) ? raw : undefined;
  const { access, recheck } = usePropertyAccess(propertyId);
  const alive = useAlive();
  const commands = useCommandBook(recheck);
  const [values, setValues] = useState<EquipmentValues>({
    systemCategory: 'heating_cooling',
    systemId: '',
    equipmentCategory: 'furnace',
    model: '',
    serial: '',
  });
  const [systemNotice, setSystemNotice] = useState<Notice | undefined>(undefined);
  const [equipmentNotice, setEquipmentNotice] = useState<Notice | undefined>(undefined);
  const [addedAny, setAddedAny] = useState(false);
  const [lastVersion, setLastVersion] = useState(0);
  const [progress, setProgress] = useState<Progress | undefined>(undefined);

  if (propertyId === undefined)
    return <StateView state="not_found" pageHeading="Tell us about your equipment" />;
  if (access.phase === 'loading') return <StateView state="loading" />;
  if (access.phase === 'pending')
    return (
      <section role="status" data-testid="access-pending">
        <p>Your home is saved. We are still finishing setting up access.</p>
        <button className="secondary" type="button" onClick={recheck}>
          Check again
        </button>
      </section>
    );
  if (access.phase === 'error')
    return (
      <StateView
        state={access.state}
        reference={access.failure.correlationId}
        onRetry={recheck}
        pageHeading="Tell us about your equipment"
      />
    );

  const { twin } = access;
  if (twin.property.status === 'ARCHIVED')
    return (
      <>
        <h1>Tell us about your equipment</h1>
        <ArchivedHome propertyId={propertyId} />
      </>
    );
  const version = Math.max(lastVersion, twin.property.version);
  const systemId = twin.systems.some((system) => system.system_id === values.systemId)
    ? values.systemId
    : (twin.systems[twin.systems.length - 1]?.system_id ?? '');
  // the server refuses a kind that does not belong to the system: hold one that fits at all times
  const equipmentCategory = fittingEquipment(
    twin.systems.find((system) => system.system_id === systemId)?.category_key ?? '',
    values.equipmentCategory,
  );
  const errors = {
    model: identifierError(values.model),
    serial: identifierError(values.serial),
  };

  const toNotice = (outcome: {
    state: ViewState;
    failure: { correlationId: string; kind: string; code?: string };
    retryAfterMs?: number | undefined;
  }): Notice => ({
    state: outcome.state,
    reference: outcome.failure.correlationId,
    mismatch:
      outcome.failure.kind === 'api' && outcome.failure.code === 'HOME_EQUIPMENT_CATEGORY_MISMATCH',
    retryAfterMs: outcome.retryAfterMs,
  });

  const addSystem = async (): Promise<void> => {
    setSystemNotice(undefined);
    const expected = version;
    const outcome = await commands.run(
      'system',
      `${String(expected)}|${values.systemCategory}`,
      (intent) =>
        api.call('addPropertySystem', {
          params: { propertyId },
          body: systemPayload(expected, values.systemCategory),
          idempotencyKey: intent.idempotencyKey,
          correlationId: intent.correlationId,
        }),
    );
    if (!alive()) return;
    if (!outcome.ok) {
      setSystemNotice(toNotice(outcome));
      return;
    }
    setLastVersion(outcome.data.version);
    setAddedAny(true);
    recheck();
  };

  const addEquipment = async (): Promise<void> => {
    setEquipmentNotice(undefined);
    if (errors.model !== undefined || errors.serial !== undefined || systemId === '') return;
    const signature = `${systemId}|${equipmentCategory}|${values.model.trim()}|${values.serial.trim()}`;
    const state: Progress =
      progress?.signature === signature
        ? { ...progress }
        : { signature, modelDone: false, serialDone: false };
    const running = { version };
    const fail = (outcome: Parameters<typeof toNotice>[0]) => {
      setEquipmentNotice(toNotice(outcome));
    };
    if (state.equipmentId === undefined) {
      const expected = running.version;
      const outcome = await commands.run(
        'equipment',
        `${String(expected)}|${signature}`,
        (intent) =>
          api.call('addEquipment', {
            params: { propertyId },
            body: equipmentPayload(expected, systemId, equipmentCategory),
            idempotencyKey: intent.idempotencyKey,
            correlationId: intent.correlationId,
          }),
      );
      if (!alive()) return;
      if (!outcome.ok) {
        fail(outcome);
        setProgress(state);
        return;
      }
      running.version = outcome.data.version;
      setLastVersion(running.version);
      state.equipmentId = outcome.data.equipment.equipment_id;
      setAddedAny(true);
    }
    const equipmentId = state.equipmentId;
    for (const type of ['model', 'serial'] as const) {
      const value = values[type].trim();
      if (value === '' || (type === 'model' ? state.modelDone : state.serialDone)) continue;
      const expected = running.version;
      const outcome = await commands.run(
        type,
        `${String(expected)}|${equipmentId}|${value}`,
        (intent) =>
          api.call('identifyEquipment', {
            params: { propertyId, equipmentId },
            body: identifierPayload(expected, type, value),
            idempotencyKey: intent.idempotencyKey,
            correlationId: intent.correlationId,
          }),
      );
      if (!alive()) return;
      if (!outcome.ok) {
        fail(outcome);
        setProgress(state);
        return;
      }
      running.version = outcome.data.version;
      setLastVersion(outcome.data.version);
      if (type === 'model') state.modelDone = true;
      else state.serialDone = true;
    }
    setProgress(undefined);
    setValues((current) => ({ ...current, model: '', serial: '' }));
    recheck();
  };

  const finish = () => {
    if (later) {
      router.push(ROUTES.propertyEquipmentList(propertyId));
      return;
    }
    reporter.report({
      kind: 'funnel',
      name: addedAny ? 'equipment_step_completed' : 'equipment_step_skipped',
      route:
        ROUTES.propertyOnboardEquipment(propertyId).split('?')[0] ?? '/property/onboard/equipment',
    });
    router.push(ROUTES.propertyOnboardDone(propertyId));
  };

  const notice = (value: Notice | undefined, retry: () => void) =>
    value === undefined ? null : (
      <>
        {value.mismatch ? (
          <p role="alert">
            That kind of equipment does not fit the chosen system. Pick another type or system.
          </p>
        ) : null}
        <StateView
          state={value.mismatch ? 'validation' : value.state}
          reference={value.reference}
          retryAfterMs={value.retryAfterMs}
          alwaysRetry
          onRetry={retry}
        />
      </>
    );

  return (
    <EquipmentStepView
      twin={twin}
      later={later}
      values={{ ...values, systemId, equipmentCategory }}
      errors={errors}
      busy={commands.pending !== undefined}
      onChange={(name, value) => {
        setValues((current) => ({ ...current, [name]: value }));
      }}
      onAddSystem={() => void addSystem()}
      onAddEquipment={() => void addEquipment()}
      onFinish={finish}
      systemNotice={notice(systemNotice, () => void addSystem())}
      equipmentNotice={notice(equipmentNotice, () => void addEquipment())}
    />
  );
}
