'use client';

import { type EquipmentResponse, isUuid } from '@fixora/api-client';
import { useRouter, useSearchParams } from 'next/navigation';
import { useEffect, useRef, useState } from 'react';

import { useServices } from '../../lib/app-context';
import {
  currentSystemCategory,
  equipmentLabel,
  equipmentPayload,
  fittingEquipment,
  identifierError,
  identifierPayload,
  systemLabel,
  systemPayload,
} from '../../lib/onboarding-property/equipment';
import { useAlive } from '../../lib/onboarding-property/use-alive';
import { useCommandBook } from '../../lib/onboarding-property/use-command-book';
import { usePropertyAccess } from '../../lib/onboarding-property/use-property-access';
import { ROUTES } from '../../lib/routes';
import { LabelPhoto } from '../label-photo/label-photo';
import { ArchivedHome, ReadingAgain } from '../property-edit/edit-gate';
import { StateView, type ViewState } from '../state-view';
import {
  EquipmentStepView,
  type EquipmentValues,
  type UnfinishedItem,
} from './equipment-step-view';
import { TryAgain } from '../try-again';

interface Notice {
  readonly state: ViewState;
  readonly reference: string;
  readonly mismatch: boolean;
  readonly retryAfterMs?: number | undefined;
}

const NUMBERS = ['model', 'serial'] as const;

/** `/property/onboard/equipment`: system, equipment, optional model and serial (FIX-HO-002 D5). */
export function EquipmentFlow() {
  const { api, reporter } = useServices();
  const router = useRouter();
  const query = useSearchParams();
  const raw = query.get('property');
  // opened from a home that is already set up: no longer a step of adding it
  const later = query.get('back') === 'list';
  const propertyId = isUuid(raw) ? raw : undefined;
  const { access, recheck, reread: readHomeAgain } = usePropertyAccess(propertyId);
  const alive = useAlive();
  const commands = useCommandBook(readHomeAgain);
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
  // an item that was added while one of its numbers could not be saved: everything goes to it until
  // it is finished or the person says that they are adding another one
  const [kept, setUnfinished] = useState<UnfinishedItem | undefined>(undefined);
  /** Unfinished items, for the list at once: a new read could fail too, and take the form away. */
  const [created, setCreated] = useState<readonly EquipmentResponse[]>([]);
  // an item whose reply was lost may exist: the same request again answers with it, never with a second
  const [asked, setAsked] = useState<{ kind: string; version: number } | undefined>(undefined);
  /** Something failed for this item, so the page cannot know that nothing is saved. */
  const [tried, setTried] = useState(false);
  const [nothingTyped, setNothingTyped] = useState(false);
  const heading = useRef<HTMLHeadingElement>(null);
  const restarted = useRef(false);
  useEffect(() => {
    if (restarted.current) heading.current?.focus();
    restarted.current = false;
  }, [kept]);
  // the pressed button is switched off while it saves, or is gone: after a failure the focus is not lost
  useEffect(() => {
    if (equipmentNotice === undefined && !nothingTyped) return;
    if (document.activeElement === document.body)
      document.getElementById('equipment-save')?.focus();
  }, [equipmentNotice, nothingTyped]);
  useEffect(() => {
    if (systemNotice === undefined) return;
    if (document.activeElement === document.body) document.getElementById('system-save')?.focus();
  }, [systemNotice]);
  // a success is heard as well: the focus goes to the heading that says what was added, unless the
  // person has gone on to something else since the press
  const [justAdded, setJustAdded] = useState<
    { readonly text: string; readonly pressedFrom: Element | null } | undefined
  >(undefined);
  const addedHeading = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    if (justAdded === undefined) return;
    const { activeElement } = document;
    if (activeElement === document.body || activeElement === justAdded.pressedFrom)
      addedHeading.current?.focus();
  }, [justAdded]);
  // the label photo of one item: a new one after each item that was added
  const [round, setRound] = useState(0);

  if (propertyId === undefined)
    return <StateView state="not_found" pageHeading="Tell us about your equipment" />;
  if (access.phase === 'loading') return <StateView state="loading" />;
  if (access.phase === 'pending')
    return (
      <section role="status" data-testid="access-pending">
        <p>Your home is saved. We are still finishing setting up access.</p>
        <TryAgain inRegion onRetry={recheck} label="Check again" />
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

  if (access.twin.property.status === 'ARCHIVED')
    return (
      <>
        <h1>Tell us about your equipment</h1>
        <ArchivedHome propertyId={propertyId} />
      </>
    );
  const known = new Set(access.twin.equipment.map((item) => item.equipment_id));
  const twin = {
    ...access.twin,
    equipment: [
      ...access.twin.equipment,
      ...created.filter((item) => !known.has(item.equipment_id)),
    ],
  };
  const version = Math.max(lastVersion, twin.property.version);
  // another device may have saved numbers for the item: a read that is new enough says what is saved
  const reread =
    twin.property.version >= lastVersion
      ? access.twin.equipment.find((item) => item.equipment_id === kept?.equipmentId)?.identifiers
      : undefined;
  const unfinished: UnfinishedItem | undefined =
    kept === undefined || reread === undefined
      ? kept
      : {
          ...kept,
          saved: {
            ...(reread.model === null ? {} : { model: reread.model }),
            ...(reread.serial === null ? {} : { serial: reread.serial }),
          },
        };
  const systemId =
    unfinished?.systemId ??
    (twin.systems.some((system) => system.system_id === values.systemId)
      ? values.systemId
      : (twin.systems[twin.systems.length - 1]?.system_id ?? ''));
  // the server refuses a kind that does not belong to the system: hold one that fits at all times
  const equipmentCategory =
    unfinished?.category ??
    fittingEquipment(currentSystemCategory(twin, systemId), values.equipmentCategory);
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
    setJustAdded(undefined);
    const pressedFrom = document.activeElement;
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
    setJustAdded({ text: `System added: ${systemLabel(values.systemCategory)}`, pressedFrom });
    recheck();
  };

  /** The numbers the next press would save. */
  const pending = NUMBERS.filter((type) => {
    const value = values[type].trim();
    return value !== '' && value !== unfinished?.saved[type];
  });

  const startAnother = (): void => {
    setUnfinished(undefined);
    setAsked(undefined);
    setTried(false);
    setNothingTyped(false);
    setEquipmentNotice(undefined);
    setValues((current) => ({ ...current, model: '', serial: '' }));
    setRound((current) => current + 1);
  };

  const addEquipment = async (): Promise<void> => {
    setEquipmentNotice(undefined);
    setJustAdded(undefined);
    const pressedFrom = document.activeElement;
    setNothingTyped(unfinished !== undefined && pending.length === 0);
    if (errors.model !== undefined || errors.serial !== undefined || systemId === '') return;
    if (unfinished !== undefined && pending.length === 0) return;
    let item = unfinished;
    let added: EquipmentResponse | undefined;
    let running = version;
    const fail = (outcome: Parameters<typeof toNotice>[0]) => {
      setTried(true);
      setEquipmentNotice(toNotice(outcome));
      setUnfinished(item);
      const shown = added;
      if (shown !== undefined) setCreated((before) => [...before, shown]);
    };
    if (item === undefined) {
      const kind = `${systemId}|${equipmentCategory}`;
      const expected = asked?.kind === kind ? asked.version : running;
      const outcome = await commands.run('equipment', `${String(expected)}|${kind}`, (intent) =>
        api.call('addEquipment', {
          params: { propertyId },
          body: equipmentPayload(expected, systemId, equipmentCategory),
          idempotencyKey: intent.idempotencyKey,
          correlationId: intent.correlationId,
        }),
      );
      if (!alive()) return;
      if (!outcome.ok) {
        // refused as out of date: it was not added, and the next press starts from the new version
        setAsked(outcome.state === 'conflict' ? undefined : { kind, version: expected });
        setValues((current) => ({ ...current, systemId }));
        fail(outcome);
        return;
      }
      setAsked(undefined);
      running = Math.max(running, outcome.data.version);
      setLastVersion(running);
      added = outcome.data.equipment;
      item = {
        equipmentId: added.equipment_id,
        systemId,
        category: equipmentCategory,
        saved: {},
      };
      setAddedAny(true);
    }
    const { equipmentId } = item;
    for (const type of pending) {
      const expected = running;
      const value = values[type].trim();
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
        return;
      }
      running = outcome.data.version;
      setLastVersion(running);
      item = { ...item, saved: { ...item.saved, [type]: value } };
    }
    startAnother();
    setJustAdded({ text: `Equipment added: ${equipmentLabel(item.category)}`, pressedFrom });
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
          change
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
      unfinished={unfinished}
      pending={pending}
      nothingTyped={nothingTyped && pending.length === 0}
      headingRef={heading}
      justAdded={justAdded?.text}
      addedRef={addedHeading}
      onDifferentItem={() => {
        restarted.current = true;
        setJustAdded(undefined);
        startAnother();
      }}
      systemNotice={
        <>
          <ReadingAgain on={commands.rereading === 'system'} />
          {notice(systemNotice, () => void addSystem())}
        </>
      }
      equipmentNotice={
        <>
          <ReadingAgain on={commands.rereading !== undefined && commands.rereading !== 'system'} />
          {notice(equipmentNotice, () => void addEquipment())}
        </>
      }
      labelPhoto={
        <LabelPhoto
          key={round}
          propertyId={propertyId}
          wanted={['model', 'serial']}
          current={values}
          saved={unfinished === undefined ? '' : JSON.stringify(unfinished)}
          nothingSaved={!tried}
          onUse={(numbers) => {
            setValues((current) => ({ ...current, ...numbers }));
          }}
          onType={() => {
            document.getElementById('equipment-model')?.focus();
          }}
        />
      }
    />
  );
}
