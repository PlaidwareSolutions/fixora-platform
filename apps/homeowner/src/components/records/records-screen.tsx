'use client';

import { type PropertyTwinResponse, isUuid } from '@fixora/api-client';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { type ReactNode, Suspense, useEffect, useRef, useState } from 'react';

import { useServices } from '../../lib/app-context';
import { createInFlight } from '../../lib/notifications/actions';
import { currentSystemCategory } from '../../lib/onboarding-property/equipment';
import { useCommandBook } from '../../lib/onboarding-property/use-command-book';
import { categoryLabel } from '../../lib/property-dashboard/fact-detail';
import { useRevalidatingLoad } from '../../lib/property-dashboard/use-revalidating-load';
import { chooseView, pickerItems } from '../../lib/property-dashboard/views';
import { sendOnce } from '../../lib/records/actions';
import {
  confirmHolds,
  formHolds,
  correctFormKey,
  formKey,
  newFormKey,
  withAnswer,
} from '../../lib/records/confirm';
import { type FocusTarget, applyFocus } from '../../lib/records/focus';
import {
  type Draft,
  type FieldErrors,
  HOME_SUBJECT,
  type SubjectChoice,
  emptyMaintenanceDraft,
  emptyWarrantyDraft,
  firstInvalidField,
  hasErrors,
  validateDraft,
} from '../../lib/records/form';
import { loadRecordList, loadTwin } from '../../lib/records/load';
import type { RecordNotice } from '../../lib/records/notice';
import {
  type RecordEntry,
  type RecordKind,
  aboutSubject,
  chains,
  statesEmpty,
} from '../../lib/records/read';
import { recordScreensShown } from '../../lib/records/release';
import {
  type RecordAction,
  actionPayload,
  actionStep,
  closesForm,
  rereads,
  sendAction,
  settleAction,
} from '../../lib/records/send';
import { RECORD_WORDS } from '../../lib/records/words';
import { ROUTES } from '../../lib/routes';
import { PropertyPicker } from '../property/property-views';
import { Protected } from '../protected';
import { StateView } from '../state-view';
import { Tile } from '../tile';
import {
  ChainView,
  ConfirmView,
  InterimMarker,
  OpenFormButton,
  OutcomeRegion,
  RecordForm,
  RecordsNotAvailable,
  RecordsStale,
  RecordsUnreadable,
  type SubjectOption,
} from './records-view';

/**
 * The maintenance and warranty screens (FIX-HO-016): `/maintenance` for one home, and the warranty
 * section of an equipment item's page. Every list is the server's read (D-6), every outcome the
 * server's answer (D-12); a write is confirmed in place (D-10) and sent once per intent (D-11).
 * In a production build none of it is shown (D-2). Nothing is stored on the device (D-15).
 */

interface Editing {
  readonly form: string;
  readonly draft: Draft;
  readonly correcting?: string;
  readonly errors: FieldErrors;
}

const draftFrom = (entry: RecordEntry): Draft =>
  entry.kind === 'warranty'
    ? {
        kind: 'warranty',
        subject: entry.subject,
        providerName: entry.providerName,
        startDate: entry.startDate ?? '',
        endDate: entry.endDate ?? '',
      }
    : {
        kind: 'maintenance',
        subject: entry.subject,
        performedOn: entry.performedOn,
        description: entry.description,
      };

interface SectionProps {
  readonly kind: RecordKind;
  readonly propertyId: string;
  readonly zone: string | null;
  /** The subjects the home lists (the twin's systems and equipment, or the page's one item). */
  readonly options: readonly SubjectOption[];
  /** The equipment page's item: the list shows its entries only and the forms record about it. */
  readonly fixedSubject?: SubjectChoice;
  readonly heading: string;
  readonly empty: string;
  readonly addLabel: string;
}

function RecordSection(props: SectionProps) {
  const { kind, propertyId, zone, options, fixedSubject } = props;
  const { api } = useServices();
  const list = `${kind}-${fixedSubject === undefined ? 'home' : 'item'}`;
  const [pages, setPages] = useState(1);
  const { state, retry, reading } = useRevalidatingLoad(
    (correlationId, signal) => loadRecordList(api, propertyId, kind, pages, correlationId, signal),
    `records:${list}:${propertyId}:${String(pages)}`,
  );
  const commands = useCommandBook(retry);
  // one send per form at a time, guarded outside React state (the FIX-HO-017 guard)
  const guard = useRef(createInFlight());
  const [sending, setSending] = useState<ReadonlySet<string>>(new Set());
  const [editing, setEditing] = useState<Editing | undefined>(undefined);
  const [confirming, setConfirming] = useState<RecordAction | undefined>(undefined);
  const [notice, setNotice] = useState<RecordNotice>(undefined);
  // the forms with a send that may have arrived: of these it is never said that nothing was sent
  const [unanswered, setUnanswered] = useState<ReadonlySet<string>>(new Set());
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(new Set());
  const focus = useRef<FocusTarget>(undefined);
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);
  useEffect(() => {
    if (focus.current !== undefined && applyFocus(focus.current, document)) {
      focus.current = undefined;
    }
  });

  const subjects: readonly SubjectChoice[] =
    fixedSubject === undefined ? options.map((option) => option.choice) : [fixedSubject];
  const entries =
    state.phase === 'success' && state.data.kind === 'list' ? state.data.entries : undefined;
  // D-10: a re-read that no longer shows what the confirm state names closes it, said so; derived,
  // so no send can name an entry the page no longer shows
  const closed =
    // a read that cannot be read shows no change: what is open is kept until one can
    entries !== undefined &&
    sending.size === 0 &&
    (confirming === undefined
      ? // the form of an entry corrected meanwhile has no place on the page any more
        editing !== undefined && !formHolds(editing.correcting, entries)
      : !confirmHolds(confirming, entries, subjects));
  const open = closed ? undefined : confirming;
  if (closed) {
    setConfirming(undefined);
    // a correction of an entry corrected meanwhile cannot be sent as it is: its form closes too
    if (editing?.correcting !== undefined) setEditing(undefined);
    setNotice({
      kind: 'confirm_closed',
      unclear: editing !== undefined && unanswered.has(editing.form),
      correction: editing?.correcting !== undefined,
    });
  }
  // and focus moves to the outcome that says so
  const closedNotice = notice?.kind === 'confirm_closed' ? notice : undefined;
  useEffect(() => {
    if (closedNotice !== undefined) applyFocus({ kind: 'outcome', list }, document);
  }, [closedNotice, list]);

  const heading = (
    <h2 id={`records-heading-${list}`} tabIndex={-1}>
      {props.heading}
    </h2>
  );
  const shell = (body: ReactNode) => (
    <section
      aria-labelledby={`records-heading-${list}`}
      data-testid="records-section"
      data-list={list}
    >
      {heading}
      <OutcomeRegion
        list={list}
        notice={notice}
        reads={{
          failed:
            state.phase === 'error' ||
            (state.phase === 'success' && (state.stale || state.data.kind === 'unreadable')),
          running: reading,
        }}
      />
      {body}
    </section>
  );

  if (state.phase === 'loading' || state.phase === 'pending') {
    return shell(<StateView state="loading" />);
  }
  if (state.phase === 'error') {
    return shell(
      <StateView state={state.state} reference={state.failure.correlationId} onRetry={retry} />,
    );
  }
  if (state.data.kind === 'unreadable') return shell(<RecordsUnreadable onRetry={retry} />);
  const shown = state.data.entries;
  const more = state.data.more;
  const visible = chains(
    fixedSubject === undefined ? shown : shown.filter((entry) => aboutSubject(entry, fixedSubject)),
  );
  const locked = editing !== undefined || sending.size > 0;

  function openForm(form: string, draft: Draft, correcting?: string): void {
    setNotice(undefined);
    setEditing({ form, draft, errors: {}, ...(correcting === undefined ? {} : { correcting }) });
  }

  function cancel(): void {
    if (editing !== undefined) focus.current = { kind: 'opener', form: editing.form };
    setEditing(undefined);
    setConfirming(undefined);
  }

  function review(): void {
    if (editing === undefined) return;
    const errors = validateDraft(editing.draft);
    setEditing({ ...editing, errors });
    // D-9: nothing is sent, and no confirm opens, while a field would be refused
    if (hasErrors(errors)) {
      // review m-2: the first refused field takes focus, so its linked message is read out
      const field = firstInvalidField(errors);
      if (field !== undefined) focus.current = { kind: 'field', form: editing.form, field };
      return;
    }
    setNotice(undefined);
    setConfirming({
      propertyId,
      draft: editing.draft,
      ...(editing.correcting === undefined ? {} : { correcting: editing.correcting }),
    });
    focus.current = { kind: 'confirm', form: editing.form };
  }

  function back(): void {
    // Go back: the form again, the values kept, nothing sent; focus on its Review button (m-1)
    if (editing !== undefined) focus.current = { kind: 'review', form: editing.form };
    setConfirming(undefined);
  }

  function confirm(): Promise<boolean> {
    const action = open;
    if (action === undefined || !confirmHolds(action, shown, subjects)) {
      return Promise.resolve(false);
    }
    return sendOnce(
      guard.current,
      {
        send: async (target) =>
          settleAction(
            await commands.run(actionStep(target), actionPayload(target), (intent) =>
              sendAction(api, target, intent),
            ),
            target,
          ),
        alive: () => alive.current,
        sending: setSending,
        begin: () => {
          setNotice(undefined);
        },
        settled: (target, result) => {
          const correction = target.correcting !== undefined;
          setNotice({ kind: 'result', result, correction });
          setUnanswered((now) => withAnswer(now, formKey(target), result));
          focus.current = { kind: 'outcome', list };
          if (result.kind === 'failed') {
            // the confirm stays open: Confirm again retries the same body with the same key
          } else if (closesForm(result) || (result.kind === 'subject_gone' && correction)) {
            setConfirming(undefined);
            setEditing(undefined);
          } else {
            // archived, refused, invalid, an unknown subject: back to the form, values kept
            setConfirming(undefined);
          }
          if (rereads(result)) retry();
        },
      },
      action,
    );
  }

  const formFor = (form: string) =>
    editing?.form !== form ? null : open !== undefined && formKey(open) === form ? (
      <ConfirmView
        form={form}
        draft={open.draft}
        correction={open.correcting !== undefined}
        options={options}
        sending={sending.has(form)}
        onConfirm={() => {
          void confirm();
        }}
        onBack={back}
      />
    ) : (
      <RecordForm
        form={form}
        draft={editing.draft}
        errors={editing.errors}
        options={options}
        fixedSubject={fixedSubject !== undefined}
        onChange={(draft) => {
          setEditing({ ...editing, draft });
        }}
        onReview={review}
        onCancel={cancel}
      />
    );

  const newForm = newFormKey(kind);
  const subject = fixedSubject ?? HOME_SUBJECT;
  return shell(
    <>
      {state.stale ? <RecordsStale onRetry={retry} /> : null}
      {visible.length === 0 ? (
        statesEmpty(visible.length, more) ? (
          <div className="empty small">
            <span aria-hidden="true" className="icon-chip" data-icon="calendar" />
            <p data-testid="records-empty">{props.empty}</p>
          </div>
        ) : null
      ) : (
        <ul aria-label={props.heading} data-testid="records-list" className="entries">
          {visible.map((chain) => {
            const form = correctFormKey(kind, chain.head.id);
            return (
              <ChainView
                key={chain.head.id}
                chain={chain}
                options={options}
                zone={zone}
                expanded={expanded.has(chain.head.id)}
                onToggle={() => {
                  setExpanded((current) => {
                    const next = new Set(current);
                    if (next.has(chain.head.id)) next.delete(chain.head.id);
                    else next.add(chain.head.id);
                    return next;
                  });
                }}
              >
                {chain.head.status !== 'REPORTED' ? null : editing?.form === form ? (
                  formFor(form)
                ) : (
                  <OpenFormButton
                    form={form}
                    label={RECORD_WORDS.correct}
                    disabled={locked}
                    onOpen={() => {
                      openForm(form, draftFrom(chain.head), chain.head.id);
                    }}
                  />
                )}
              </ChainView>
            );
          })}
        </ul>
      )}
      {more ? (
        <p>
          <button
            className="secondary"
            type="button"
            data-testid="records-older"
            onClick={() => {
              setPages((value) => value + 1);
            }}
          >
            {RECORD_WORDS.showOlder}
          </button>
        </p>
      ) : null}
      {editing?.form === newForm ? (
        formFor(newForm)
      ) : (
        <OpenFormButton
          form={newForm}
          label={props.addLabel}
          disabled={locked}
          onOpen={() => {
            openForm(
              newForm,
              kind === 'warranty' ? emptyWarrantyDraft(subject) : emptyMaintenanceDraft(subject),
            );
          }}
        />
      )}
    </>,
  );
}

/** The subjects of a home, named as the dashboard names them (D-8). */
export function subjectOptions(
  twin: Pick<PropertyTwinResponse, 'systems' | 'equipment' | 'facts'>,
) {
  const options: SubjectOption[] = [];
  for (const system of twin.systems) {
    options.push({
      choice: { type: 'system', id: system.system_id },
      name: `System: ${categoryLabel(currentSystemCategory(twin, system.system_id))}`,
    });
  }
  for (const item of twin.equipment) {
    const model = item.identifiers.model;
    options.push({
      choice: { type: 'equipment', id: item.equipment_id },
      name:
        model === null
          ? categoryLabel(item.category_key)
          : `${categoryLabel(item.category_key)} (${model})`,
    });
  }
  return Object.freeze(options);
}

function CenterScreen({ propertyId }: { readonly propertyId: string }) {
  const { api } = useServices();
  const { state, retry } = useRevalidatingLoad(
    (correlationId, signal) => loadTwin(api, propertyId, correlationId, signal),
    `records-twin:${propertyId}`,
  );
  if (state.phase === 'loading' || state.phase === 'pending') return <StateView state="loading" />;
  if (state.phase === 'error') {
    return (
      <>
        <StateView state={state.state} reference={state.failure.correlationId} onRetry={retry} />
        <p>
          <Link href={ROUTES.property}>{RECORD_WORDS.backToHome}</Link>
        </p>
      </>
    );
  }
  const twin = state.data;
  const zone = twin.property.geography.time_zone;
  const options = subjectOptions(twin);
  return (
    <>
      <p className="lead">{RECORD_WORDS.pageIntro}</p>
      {state.stale ? <RecordsStale onRetry={retry} /> : null}
      <div className="grid wide-cards">
        <RecordSection
          kind="maintenance"
          propertyId={propertyId}
          zone={zone}
          options={options}
          heading={RECORD_WORDS.maintenanceHeading}
          empty={RECORD_WORDS.maintenanceEmpty}
          addLabel={RECORD_WORDS.addMaintenance}
        />
        <RecordSection
          kind="warranty"
          propertyId={propertyId}
          zone={zone}
          options={options}
          heading={RECORD_WORDS.warrantyHeading}
          empty={RECORD_WORDS.warrantyEmpty}
          addLabel={RECORD_WORDS.addWarranty}
        />
      </div>
      <p className="foot-links">
        <Link href={ROUTES.propertyFor(propertyId)}>{RECORD_WORDS.backToHome}</Link>
      </p>
    </>
  );
}

function ChooseHome() {
  const { api } = useServices();
  const { state, retry } = useRevalidatingLoad(
    (correlationId) => api.call('listProperties', { correlationId }),
    'records-homes',
  );
  if (state.phase === 'loading' || state.phase === 'pending') return <StateView state="loading" />;
  if (state.phase === 'error') {
    return (
      <StateView state={state.state} reference={state.failure.correlationId} onRetry={retry} />
    );
  }
  const choice = chooseView(state.data.properties, null);
  if (choice.kind === 'twin') return <CenterScreen propertyId={choice.propertyId} />;
  if (choice.kind === 'empty') {
    return (
      <section className="empty">
        <span aria-hidden="true" className="icon-chip" data-icon="property" />
        <p>{RECORD_WORDS.noHomes}</p>
        <p>
          <Link href={ROUTES.propertyOnboarding} className="button">
            {RECORD_WORDS.addHome}
          </Link>
        </p>
      </section>
    );
  }
  return (
    <>
      <p className="lead">{RECORD_WORDS.chooseHome}</p>
      <PropertyPicker items={pickerItems(state.data.properties)} hrefFor={ROUTES.maintenanceFor} />
    </>
  );
}

function CenterShown() {
  const selected = useSearchParams().get('property');
  return (
    <>
      <h1>{RECORD_WORDS.pageHeading}</h1>
      <InterimMarker />
      {selected === null ? (
        <ChooseHome />
      ) : isUuid(selected) ? (
        <CenterScreen propertyId={selected} />
      ) : (
        <StateView state="not_found" />
      )}
    </>
  );
}

function CenterHome() {
  const { settings } = useServices();
  if (!recordScreensShown(settings.appEnv)) {
    // D-2: a production build shows none of the interim record wording and reads nothing
    return (
      <>
        <h1>{RECORD_WORDS.navLabel}</h1>
        <RecordsNotAvailable />
      </>
    );
  }
  return <CenterShown />;
}

/** `/maintenance?property=` (FIX-HO-016 Primary Flow 1). */
export function MaintenancePage() {
  return (
    <Protected>
      <Suspense fallback={<StateView state="loading" />}>
        <CenterHome />
      </Suspense>
    </Protected>
  );
}

/** The warranty section of an equipment item's page (Primary Flow 2); nothing in production (D-2). */
export function EquipmentWarranties({
  propertyId,
  equipmentId,
  name,
  zone,
}: {
  readonly propertyId: string;
  readonly equipmentId: string;
  readonly name: string;
  readonly zone: string | null;
}) {
  const { settings } = useServices();
  if (!recordScreensShown(settings.appEnv)) return null;
  const subject: SubjectChoice = { type: 'equipment', id: equipmentId };
  return (
    <>
      <InterimMarker />
      <RecordSection
        kind="warranty"
        propertyId={propertyId}
        zone={zone}
        options={[{ choice: subject, name }]}
        fixedSubject={subject}
        heading={RECORD_WORDS.itemWarrantyHeading}
        empty={RECORD_WORDS.itemWarrantyEmpty}
        addLabel={RECORD_WORDS.addWarranty}
      />
      <p className="foot-links">
        <Link href={ROUTES.maintenanceFor(propertyId)}>{RECORD_WORDS.linkToCenter}</Link>
      </p>
    </>
  );
}

/** The dashboard's link to the center; nothing in production (D-2, D-17). */
export function RecordsLink({ propertyId }: { readonly propertyId: string }) {
  const { settings } = useServices();
  if (!recordScreensShown(settings.appEnv)) return null;
  return (
    <Tile
      href={ROUTES.maintenanceFor(propertyId)}
      icon="calendar"
      title={RECORD_WORDS.linkToCenter}
      testId="records-link"
    />
  );
}
