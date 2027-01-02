'use client';

import { type ClientState, classifyFailure, createCorrelation } from '@fixora/api-client';
import Link from 'next/link';
import {
  type ReactNode,
  type Ref,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';

import { useMountBinding, useServices } from '../lib/app-context';
import { isRequestId } from '../lib/brief';
import { isOnline } from '../lib/connectivity';
import { findWorkOrder } from '../lib/findings';
import {
  type PartBody,
  type PartIntent,
  type PartIntentStore,
  devicePartIntentStore,
} from '../lib/part-intents';
import {
  type EquipmentItem,
  type EquipmentState,
  type NamedField,
  type PartSettled,
  type PartView,
  type PartsView,
  type QuantityProblem,
  MAX_DESCRIPTION,
  MAX_DETAIL,
  correctedIds,
  detailProblem,
  detailValue,
  equipmentLabel,
  isRefusal,
  listedItem,
  loadEquipment,
  loadParts,
  offeredEquipment,
  offeredItem,
  readQuantity,
  resolvesPart,
  sendPart,
  settlePart,
} from '../lib/parts';
import { type ReadLabel, readLabelFor } from '../lib/label-photo/read';
import { jobSendRefusal, ownerAllows } from '../lib/owner';
import { type ReadGate, createReadGate } from '../lib/read-gate';
import {
  type AccountRefusal,
  accountRefusalOf,
  isAccountRefusal,
  isReadRefusal,
} from '../lib/refusal';
import { ROUTES, scopeChangePath, scopePath } from '../lib/routes';
import { type TextProblem, textProblem } from '../lib/text-bound';
import { whenHere } from '../lib/time';
import { isExpiredAnswer } from '../lib/use-load';
import { keptSend, refusedForget } from '../lib/kept-sends';
import { endedElsewhere, stillStored, storedOutcome } from '../lib/shown-send';
import type { AbandonStage } from '../lib/telemetry/abandonment';
import { useHoldsUnsent } from '../lib/telemetry/use-holds-unsent';
import { LabelPhoto } from './label-photo/label-photo';
import { StateView } from './state-view';
import { type SendNoticeKind, useSendNotice } from './send-notice';

/**
 * The parts screen (FIX-TECH-011). "Parts recorded on this job" lists every part as the server holds
 * it, superseded ones included and marked only by the server's own link (invariant 6: a correction is
 * a new entry, never an edit); the form is offered exactly when the server says a part may be
 * recorded (`can_record_part`) and "Correct this part" exactly on the parts it lists as correctable,
 * only while the form is empty (it fills the form; it never replaces typed words). Every answer is
 * the server's; the words being typed are kept on every refusal and every unknown outcome; nothing is
 * sent while the device says it is offline and nothing is kept to send later (OD-W5-12 option A).
 * No money field exists anywhere on the screen (OD-W5-04).
 *
 * FIX-SVC-008 Part B: "Fitted to" names the home equipment item a part went on, chosen only among the
 * items the server's equipment list offers (OD-SVC-008-B1: the items it gave a category); "None of
 * these" is always allowed and sends no equipment. The choice is bound to the list it was made from.
 */

/** The part being written and the part it corrects, if any. In memory only. */
export interface Draft {
  readonly description: string;
  readonly quantity: string;
  readonly manufacturer: string;
  readonly modelNumber: string;
  readonly serialNumber: string;
  readonly correcting: string | null;
  /** FIX-SVC-008 Part B D-2: the chosen equipment item's id, or null for "None of these". */
  readonly equipmentId: string | null;
}
export const EMPTY_DRAFT: Draft = Object.freeze({
  description: '',
  quantity: '',
  manufacturer: '',
  modelNumber: '',
  serialNumber: '',
  correcting: null,
  equipmentId: null,
});

/** The form refilled from a stored send (a refusal or "Forget it"): a correction stays a correction. */
export function draftOfSent(body: PartBody): Draft {
  return Object.freeze({
    description: body.description,
    quantity: String(body.quantity),
    manufacturer: body.manufacturer ?? '',
    modelNumber: body.model_number ?? '',
    serialNumber: body.serial_number ?? '',
    correcting: body.supersedes_installed_part_id,
    equipmentId: body.equipment_id,
  });
}

/**
 * Nothing typed in any field and no equipment chosen: only then may a tap fill the form (rule 5:
 * typed words and a choice are never replaced).
 */
export const isEmptyDraft = (draft: Draft): boolean =>
  draft.equipmentId === null &&
  [
    draft.description,
    draft.quantity,
    draft.manufacturer,
    draft.modelNumber,
    draft.serialNumber,
  ].every((t) => t.trim() === '');

/** The problems of the form found before any send, one per field at most. */
export interface Problems {
  readonly description?: TextProblem;
  readonly quantity?: QuantityProblem;
  readonly manufacturer?: 'too_long';
  readonly modelNumber?: 'too_long';
  readonly serialNumber?: 'too_long';
}
const NO_PROBLEMS: Problems = Object.freeze({});
export const hasProblems = (p: Problems): boolean => Object.keys(p).length > 0;

/** The form's own checks, by the server's count and bounds, before anything is stored or sent. */
export function problemsOf(draft: Draft): Problems {
  const description = textProblem(draft.description, MAX_DESCRIPTION);
  const quantity = readQuantity(draft.quantity);
  const manufacturer = detailProblem(draft.manufacturer);
  const modelNumber = detailProblem(draft.modelNumber);
  const serialNumber = detailProblem(draft.serialNumber);
  return Object.freeze({
    ...(description === undefined ? {} : { description }),
    ...('problem' in quantity ? { quantity: quantity.problem } : {}),
    ...(manufacturer === undefined ? {} : { manufacturer }),
    ...(modelNumber === undefined ? {} : { modelNumber }),
    ...(serialNumber === undefined ? {} : { serialNumber }),
  });
}

/** The screen's whole state: a function of what the server said, plus what is in flight. */
export type Screen =
  | { readonly phase: 'loading' }
  | { readonly phase: 'error'; readonly state: ClientState; readonly reference: string }
  /** The person's own lists name no work order of this job (one answer for every reason). */
  | { readonly phase: 'absent' }
  /** The parts read was refused (403 or 404: one answer, no reason claimed). */
  | { readonly phase: 'refused' }
  /** The server answered with a body this app cannot show safely. */
  | { readonly phase: 'unreadable' }
  /** FIX-SVC-008 Part B D-3: the parts and the equipment list of one read, applied together. */
  | { readonly phase: 'ready'; readonly view: PartsView; readonly equipment: EquipmentState };

/** The device said it was offline at the tap: nothing was stored or sent (never queued). */
export type Settled = PartSettled | { readonly kind: 'offline' };

export type Outcome =
  | { readonly kind: 'sending' }
  /** A stored send whose answer is not known (or that Fixora said it could not take). */
  | {
      readonly kind: 'pending';
      readonly intent: PartIntent;
      /** Fixora answered that it could not take it now: a definite "not saved". */
      readonly notTaken?: boolean;
      /** An answer this app does not know: the support reference. */
      readonly reference?: string;
      /** Found on load: it does not take focus. */
      readonly initial?: boolean;
    }
  | { readonly kind: 'settled'; readonly settled: Settled };

export interface PartsHandlers {
  readonly edit: (draft: Draft) => void;
  /** "Correct this part": fills the form; `gone` says why the earlier part's item is not chosen now. */
  readonly correct: (draft: Draft, gone: EquipmentGone | undefined) => void;
  readonly save: () => void;
  readonly check: () => void;
  readonly forget: () => void;
  readonly reload: () => void;
  /** FIX-TECH-023: reads a photo of a label; absent where it is not offered. */
  readonly readLabel?: ReadLabel | undefined;
}

const VISUALLY_HIDDEN = {
  position: 'absolute',
  width: 1,
  height: 1,
  overflow: 'hidden',
  clip: 'rect(0 0 0 0)',
  whiteSpace: 'nowrap',
} as const;

/** A refusal says what THIS request did (nothing); the job is read again and shown as Fixora holds it. */
export const SETTLED_TITLES: Readonly<Record<Settled['kind'], string>> = Object.freeze({
  saved: 'Part recorded. Fixora confirmed it.',
  forbidden: 'Fixora did not let you record this part',
  not_now: 'Parts cannot be recorded on this job right now',
  correction_stale: 'The part you were correcting has already been corrected',
  changed: 'The job changed, so this request saved nothing',
  invalid: 'Fixora did not accept this part as written',
  key_reused: 'This request saved nothing',
  not_delivered: 'Fixora could not take this part right now',
  unconfirmed: 'We could not confirm whether this part was recorded',
  failed: 'We could not confirm whether this part was recorded',
  offline: 'You are offline, so nothing was sent',
});

export const SETTLED_BODIES: Readonly<Record<Settled['kind'], string>> = Object.freeze({
  saved: 'It is listed under Parts recorded on this job as Fixora holds it.',
  forbidden:
    'Nothing was saved. Fixora does not say why here. If you think this is wrong, contact your company or Fixora.',
  not_now:
    'Nothing was saved. Your words are kept below so you do not lose them. The scope screen shows where the job stands.',
  correction_stale:
    'Nothing was saved. The parts are shown again as Fixora holds them; your words are kept below.',
  changed:
    'Nothing was saved by this request. The parts are shown again as Fixora holds them; your words are kept below. If your part is not listed, record it again.',
  invalid: 'Nothing was saved. Your words are kept below.',
  key_reused:
    'Nothing was saved by this request. The parts are shown again as Fixora holds them; your words are kept below. If your part is not listed, record it again.',
  not_delivered: 'It was not saved. Try again in a moment; your words are kept.',
  unconfirmed:
    'It may or may not have been saved. Checking with Fixora sends the same part again and cannot record it twice.',
  failed:
    'It may or may not have been saved. Checking with Fixora sends the same part again and cannot record it twice.',
  offline:
    'Nothing was kept to send later. Your words are kept on this page; record the part once you are connected.',
});

/** The fields a 400 named, in plain words. */
const FIELD_WORDS: Readonly<Record<NamedField, string>> = Object.freeze({
  description: 'the part (what was used)',
  quantity: 'the quantity',
  installed_at: 'the time it was recorded',
  manufacturer: 'the maker',
  model_number: 'the model number',
  serial_number: 'the serial number',
  supersedes_installed_part_id: 'the part you were correcting',
  equipment_id: 'the equipment it was fitted to',
});

/** FIX-SVC-008 Part B D-3: said when a re-read no longer offers the item the person chose. */
export const EQUIPMENT_GONE =
  'The equipment item you chose is no longer listed by Fixora. Choose again, or record the part without it.';

/**
 * Review m1: said when a choice is cleared because the list could not be read just now (a failed
 * or unreadable read). It claims only that: nothing about whether Fixora still lists the item.
 */
export const EQUIPMENT_NOT_READ =
  'The equipment list could not be read just now, so Fitted to was set back to None of these. Read the parts again to choose the item again, or record the part without it.';

/** Review m2: said after "Correct this part" when the list does not offer the earlier part's item. */
export const EQUIPMENT_EARLIER_GONE =
  'The equipment item on the earlier part is no longer offered, so Fitted to is set to None of these.';

/**
 * Review m-4: said after "Correct this part" when the list could not be read, so the earlier part's
 * item cannot be offered; nothing was chosen on this form, so nothing is said to be "set back".
 */
export const EQUIPMENT_EARLIER_NOT_READ =
  "The equipment list could not be read just now, so Fitted to is set to None of these for this correction. Read the parts again to choose the earlier part's item, or record the part without it.";

/**
 * Why "Fitted to" was set back to none (FIX-SVC-008 Part B D-3, review m1 and m2): the list was
 * answered and does not offer the item; the list could not be read; or a correction's earlier item
 * is not offered.
 */
export type EquipmentGone = 'not_offered' | 'not_read' | 'earlier_not_offered' | 'earlier_not_read';

const GONE_WORDS: Readonly<Record<EquipmentGone, string>> = Object.freeze({
  not_offered: EQUIPMENT_GONE,
  not_read: EQUIPMENT_NOT_READ,
  earlier_not_offered: EQUIPMENT_EARLIER_GONE,
  earlier_not_read: EQUIPMENT_EARLIER_NOT_READ,
});

/**
 * Second review min-2: a list Fixora answered clears a notice that only said the list could not be
 * read ("Read the parts again" must not leave it standing); any other notice stays.
 */
export function goneAfterRead(
  gone: EquipmentGone | undefined,
  equipment: EquipmentState,
): EquipmentGone | undefined {
  const answered = equipment.kind === 'list' || equipment.kind === 'not_listed';
  return answered && (gone === 'not_read' || gone === 'earlier_not_read') ? undefined : gone;
}

/** The words of a gone notice. */
export function goneWords(gone: EquipmentGone): string {
  return GONE_WORDS[gone];
}

/**
 * Why an item is not offered by this list: an answer from Fixora (a list, or "not listed here")
 * says so; any other state only says the list could not be read (review m1).
 */
export function goneReason(equipment: EquipmentState, correction: boolean): EquipmentGone {
  if (equipment.kind === 'list' || equipment.kind === 'not_listed') {
    return correction ? 'earlier_not_offered' : 'not_offered';
  }
  return correction ? 'earlier_not_read' : 'not_read';
}

/** The label of an item by id in the current list, or the words for an item this list cannot name. */
function fittedWords(equipment: EquipmentState, id: string, gone: string): string {
  const item = listedItem(equipment, id);
  if (item !== undefined) return equipmentLabel(item);
  return equipment.kind === 'list' ? gone : 'a home equipment item';
}

/** What the persistent live region says; empty while nothing has changed yet. */
export function announcementOf(outcome: Outcome | undefined): string {
  if (outcome === undefined) return '';
  if (outcome.kind === 'sending') return 'Recording the part. It is not recorded yet.';
  if (outcome.kind === 'pending') {
    if (outcome.initial === true) return '';
    return outcome.notTaken === true
      ? 'Fixora could not take this part right now. It was not saved.'
      : 'We could not confirm whether this part was recorded. It may or may not have been saved.';
  }
  return SETTLED_TITLES[outcome.settled.kind];
}

function Result({
  kind,
  title,
  children,
  focusRef,
}: {
  readonly kind: string;
  readonly title: string;
  readonly children: ReactNode;
  readonly focusRef?: Ref<HTMLElement> | undefined;
}) {
  return (
    <section
      className="profile"
      data-part-state={kind}
      data-testid="part-result"
      aria-labelledby="part-result-heading"
      tabIndex={-1}
      ref={focusRef}
    >
      <h2 id="part-result-heading">{title}</h2>
      {children}
    </section>
  );
}

function SentPart({
  body,
  equipment,
}: {
  readonly body: PartBody;
  readonly equipment: EquipmentState;
}) {
  return (
    <>
      <p>You sent:</p>
      <blockquote className="part-text" data-testid="part-sent-text">
        {body.description}
      </blockquote>
      <p className="notice">Quantity {String(body.quantity)}</p>
      <p className="notice" data-testid="part-sent-equipment">
        Fitted to:{' '}
        <span className="part-text">
          {body.equipment_id === null
            ? 'none'
            : fittedWords(equipment, body.equipment_id, 'a home equipment item')}
        </span>
      </p>
    </>
  );
}

function OutcomeView({
  outcome,
  equipment,
  handlers,
  focusRef,
}: {
  readonly outcome: Outcome;
  readonly equipment: EquipmentState;
  readonly handlers: PartsHandlers;
  readonly focusRef?: Ref<HTMLElement> | undefined;
}) {
  if (outcome.kind === 'sending') {
    return (
      <Result kind="sending" title="Recording the part" focusRef={focusRef}>
        <p>It is not recorded yet.</p>
      </Result>
    );
  }
  if (outcome.kind === 'pending') {
    const notTaken = outcome.notTaken === true;
    const kind: Settled['kind'] = notTaken
      ? 'not_delivered'
      : outcome.reference === undefined
        ? 'unconfirmed'
        : 'failed';
    return (
      <Result kind={kind} title={SETTLED_TITLES[kind]} focusRef={focusRef}>
        <p>{SETTLED_BODIES[kind]}</p>
        <SentPart body={outcome.intent.body} equipment={equipment} />
        {outcome.reference === undefined ? null : (
          <p>
            Support reference: <code data-testid="support-reference">{outcome.reference}</code>
          </p>
        )}
        <p>
          <button type="button" onClick={handlers.check} data-testid="part-check">
            {notTaken ? 'Try again' : 'Check with Fixora'}
          </button>{' '}
          <button type="button" onClick={handlers.forget} data-testid="part-forget">
            Forget it on this device
          </button>
        </p>
        <p className="notice">
          Forgetting it removes it from this device only. If Fixora already took it, it stays
          recorded.
        </p>
      </Result>
    );
  }
  const { settled } = outcome;
  return (
    <Result kind={settled.kind} title={SETTLED_TITLES[settled.kind]} focusRef={focusRef}>
      <p>{SETTLED_BODIES[settled.kind]}</p>
      {settled.kind === 'invalid' && settled.fields.length > 0 ? (
        <p data-testid="part-invalid-fields">
          Fixora named what it did not accept:{' '}
          {settled.fields.map((f) => FIELD_WORDS[f]).join(', ')}.
        </p>
      ) : null}
    </Result>
  );
}

function Detail({ label, value }: { readonly label: string; readonly value: string | null }) {
  if (value === null) return null;
  return (
    <p className="notice">
      {label}: <span className="part-text">{value}</span>
    </p>
  );
}

function PartItem({
  part,
  equipment,
  corrected,
  correctable,
  onCorrect,
}: {
  readonly part: PartView;
  readonly equipment: EquipmentState;
  readonly corrected: boolean;
  readonly correctable: boolean;
  readonly onCorrect: () => void;
}) {
  return (
    <li data-testid="part" data-corrected={corrected ? 'yes' : 'no'}>
      <p className="part-text" data-testid="part-text">
        {part.description}
      </p>
      <p className="notice" data-testid="part-item-quantity">
        Quantity {String(part.quantity)}
      </p>
      <Detail label="Maker" value={part.manufacturer} />
      <Detail label="Model number" value={part.modelNumber} />
      <Detail label="Serial number" value={part.serialNumber} />
      {part.equipmentId === null ? null : (
        <p className="notice" data-testid="part-equipment">
          Fitted to:{' '}
          <span className="part-text">
            {fittedWords(
              equipment,
              part.equipmentId,
              'a home equipment item that Fixora no longer lists',
            )}
          </span>
        </p>
      )}
      <p className="notice">
        Recorded as installed <time dateTime={part.installedAt}>{whenHere(part.installedAt)}</time>
      </p>
      {part.corrects === null ? null : (
        <p className="notice" data-testid="part-corrects">
          This corrects an earlier entry.
        </p>
      )}
      {corrected ? (
        <p data-testid="part-corrected">
          <strong>Corrected by a later entry.</strong>
        </p>
      ) : null}
      {correctable ? (
        <p>
          <button type="button" onClick={onCorrect} data-testid="correct-part">
            Correct this part
          </button>
        </p>
      ) : null}
    </li>
  );
}

const QUANTITY_WORDS: Readonly<Record<QuantityProblem, string>> = Object.freeze({
  missing: 'Write how many were used before recording the part.',
  not_whole: 'Write the quantity as a whole number, 1 or more.',
  too_large: 'The quantity is larger than Fixora can record.',
});

function Field({
  id,
  label,
  help,
  value,
  problem,
  multiline = false,
  numeric = false,
  inputRef,
  onChange,
}: {
  readonly id: string;
  readonly label: string;
  readonly help: string;
  readonly value: string;
  readonly problem: string | undefined;
  readonly multiline?: boolean;
  readonly numeric?: boolean;
  readonly inputRef?: Ref<HTMLTextAreaElement & HTMLInputElement> | undefined;
  readonly onChange: (value: string) => void;
}) {
  const described = problem === undefined ? `${id}-help` : `${id}-help ${id}-problem`;
  const common = {
    id,
    'data-testid': id,
    value,
    'aria-describedby': described,
    'aria-invalid': problem === undefined ? undefined : true,
    ref: inputRef,
  } as const;
  return (
    <>
      <label htmlFor={id}>{label}</label>
      <p id={`${id}-help`} className="notice">
        {help}
      </p>
      {multiline ? (
        <textarea
          {...common}
          rows={4}
          onChange={(event) => {
            onChange(event.target.value);
          }}
        />
      ) : (
        <input
          {...common}
          type="text"
          {...(numeric ? { inputMode: 'numeric' as const } : {})}
          autoComplete="off"
          onChange={(event) => {
            onChange(event.target.value);
          }}
        />
      )}
      {problem === undefined ? null : (
        <p id={`${id}-problem`} className="notice" data-testid={`${id}-problem`}>
          {problem}
        </p>
      )}
    </>
  );
}

/** Why no item radio is drawn (D-5), or nothing when the list offers at least one item. */
function noItemsNotice(
  equipment: EquipmentState,
  offered: readonly EquipmentItem[],
): { readonly id: string; readonly words: string } | undefined {
  if (equipment.kind === 'list') {
    return offered.length > 0
      ? undefined
      : {
          id: 'part-equipment-empty',
          words:
            'Fixora lists no equipment item to choose for this home, so the part is recorded without naming one.',
        };
  }
  if (equipment.kind === 'not_listed') {
    return {
      id: 'part-equipment-not-listed',
      words:
        "Fixora does not list this home's equipment here, so the part is recorded without naming one.",
    };
  }
  return {
    id: 'part-equipment-unavailable',
    words:
      "The home's equipment could not be read just now, so the part can only be recorded without naming one. Read the parts again to try again.",
  };
}

/** FIX-SVC-008 Part B D-1: "Fitted to", one radio group; the items drawn only from the offered list. */
function FittedTo({
  draft,
  equipment,
  gone,
  onChoose,
}: {
  readonly draft: Draft;
  readonly equipment: EquipmentState;
  readonly gone: EquipmentGone | undefined;
  readonly onChoose: (equipmentId: string | null) => void;
}) {
  const offered = equipment.kind === 'list' ? offeredEquipment(equipment.items) : [];
  const notice = noItemsNotice(equipment, offered);
  const described = [
    'part-equipment-help',
    notice?.id,
    gone !== undefined ? 'part-equipment-gone' : undefined,
  ]
    .filter((id) => id !== undefined)
    .join(' ');
  return (
    <fieldset data-testid="part-equipment-choice" aria-describedby={described}>
      <legend>Fitted to</legend>
      <p id="part-equipment-help" className="notice" data-testid="part-equipment-help">
        Optional. Choose the home equipment item this part went on. If it is not listed here, choose
        None of these.
      </p>
      <p>
        <input
          type="radio"
          id="part-equipment-none"
          name="part-equipment"
          value=""
          checked={draft.equipmentId === null}
          data-testid="part-equipment-none"
          onChange={() => {
            onChoose(null);
          }}
        />{' '}
        <label htmlFor="part-equipment-none">None of these, or not listed</label>
      </p>
      {offered.map((item) => {
        const id = `part-equipment-${String(item.number)}`;
        return (
          <p key={item.id}>
            <input
              type="radio"
              id={id}
              name="part-equipment"
              value={item.id}
              checked={draft.equipmentId === item.id}
              data-testid={id}
              onChange={() => {
                onChoose(item.id);
              }}
            />{' '}
            <label htmlFor={id}>
              <span className="part-text">{equipmentLabel(item)}</span>
            </label>
          </p>
        );
      })}
      {notice === undefined ? null : (
        <p id={notice.id} className="notice" data-testid={notice.id}>
          {notice.words}
        </p>
      )}
      {gone !== undefined ? (
        <p
          id="part-equipment-gone"
          className="notice"
          data-testid="part-equipment-gone"
          data-gone={gone}
        >
          {goneWords(gone)}
        </p>
      ) : null}
    </fieldset>
  );
}

function PartForm({
  draft,
  view,
  equipment,
  gone,
  handlers,
  problems,
  inputRef,
}: {
  readonly draft: Draft;
  readonly view: PartsView;
  readonly equipment: EquipmentState;
  readonly gone: EquipmentGone | undefined;
  readonly handlers: PartsHandlers;
  readonly problems: Problems;
  readonly inputRef?: Ref<HTMLTextAreaElement & HTMLInputElement> | undefined;
}) {
  const correcting =
    draft.correcting === null ? undefined : view.parts.find((p) => p.id === draft.correcting);
  const set = (patch: Partial<Draft>) => {
    handlers.edit({ ...draft, ...patch });
  };
  const tooLong = `Shorten it to ${String(MAX_DETAIL)} characters or fewer before recording.`;
  return (
    <form
      data-testid="part-form"
      aria-labelledby="part-form-heading"
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        handlers.save();
      }}
    >
      <h3 id="part-form-heading">
        {correcting === undefined ? 'Record a part' : 'Correct a part'}
      </h3>
      {correcting === undefined ? null : (
        <p data-testid="part-correcting">
          You are correcting an earlier entry. Fixora keeps the earlier entry in the history, marked
          as corrected; your correction is recorded as a new entry.{' '}
          <button
            type="button"
            onClick={() => {
              set({ correcting: null });
            }}
            data-testid="part-correct-cancel"
          >
            Record a new part instead
          </button>
        </p>
      )}
      <Field
        id="part-description"
        label="Part used"
        help={`What you installed, in your own words. Up to ${String(MAX_DESCRIPTION)} characters. Words not recorded are lost if you leave this page.`}
        value={draft.description}
        multiline
        problem={
          problems.description === undefined
            ? undefined
            : problems.description === 'empty'
              ? 'Write what part was used before recording it.'
              : `The part is longer than ${String(MAX_DESCRIPTION)} characters. Shorten it before recording.`
        }
        inputRef={inputRef}
        onChange={(description) => {
          set({ description });
        }}
      />
      <Field
        id="part-quantity"
        label="Quantity"
        help="How many were installed, as a whole number."
        value={draft.quantity}
        numeric
        problem={problems.quantity === undefined ? undefined : QUANTITY_WORDS[problems.quantity]}
        onChange={(quantity) => {
          set({ quantity });
        }}
      />
      <fieldset>
        <legend>Optional details</legend>
        <LabelPhoto
          key={draft.correcting ?? ''}
          read={handlers.readLabel}
          current={draft}
          onFill={set}
        />
        <Field
          id="part-manufacturer"
          label="Maker"
          help={`Optional. Up to ${String(MAX_DETAIL)} characters.`}
          value={draft.manufacturer}
          problem={problems.manufacturer === undefined ? undefined : tooLong}
          onChange={(manufacturer) => {
            set({ manufacturer });
          }}
        />
        <Field
          id="part-model"
          label="Model number"
          help={`Optional. Up to ${String(MAX_DETAIL)} characters.`}
          value={draft.modelNumber}
          problem={problems.modelNumber === undefined ? undefined : tooLong}
          onChange={(modelNumber) => {
            set({ modelNumber });
          }}
        />
        <Field
          id="part-serial"
          label="Serial number"
          help={`Optional. Up to ${String(MAX_DETAIL)} characters.`}
          value={draft.serialNumber}
          problem={problems.serialNumber === undefined ? undefined : tooLong}
          onChange={(serialNumber) => {
            set({ serialNumber });
          }}
        />
        <FittedTo
          draft={draft}
          equipment={equipment}
          gone={gone}
          onChoose={(equipmentId) => {
            set({ equipmentId });
          }}
        />
      </fieldset>
      <p className="notice" data-testid="part-time-note">
        The installed time sent is this device&apos;s clock when you tap Record; Fixora keeps the
        time it is sent.
      </p>
      <p>
        <button type="submit" data-testid="record-part">
          {correcting === undefined ? 'Record the part' : 'Record the correction'}
        </button>
      </p>
    </form>
  );
}

/** Words the person typed that were not recorded, kept visible where no form is offered. */
function UnsavedPart({
  draft,
  equipment,
}: {
  readonly draft: Draft;
  readonly equipment: EquipmentState;
}) {
  if (isEmptyDraft(draft)) return null;
  const words = [
    draft.description,
    draft.quantity,
    draft.manufacturer,
    draft.modelNumber,
    draft.serialNumber,
  ]
    .filter((t) => t.trim() !== '')
    .join('\n');
  return (
    <section aria-labelledby="part-unsaved-heading" data-testid="part-unsaved">
      <h3 id="part-unsaved-heading">Your part that was not recorded</h3>
      <p className="notice">It is kept on this page only, so you can copy it.</p>
      {words === '' ? null : (
        <blockquote className="part-text" data-testid="part-unsaved-text">
          {words}
        </blockquote>
      )}
      {draft.equipmentId === null ? null : (
        <p className="notice" data-testid="part-unsaved-equipment">
          Fitted to:{' '}
          <span className="part-text">
            {fittedWords(equipment, draft.equipmentId, 'a home equipment item')}
          </span>
        </p>
      )}
    </section>
  );
}

/**
 * "Correct this part" fills the form from the earlier part (FIX-TECH-011 D-5). FIX-SVC-008 Part B
 * D-2: its equipment item is filled only when the current list offers it; otherwise the choice is
 * none and `gone` says so (the person is told, never left to assume the item is kept).
 */
export function correctionOf(
  part: PartView,
  equipment: EquipmentState,
): { readonly draft: Draft; readonly gone: EquipmentGone | undefined } {
  const fitted = part.equipmentId === null ? undefined : offeredItem(equipment, part.equipmentId);
  return {
    draft: Object.freeze({
      description: part.description,
      quantity: String(part.quantity),
      manufacturer: part.manufacturer ?? '',
      modelNumber: part.modelNumber ?? '',
      serialNumber: part.serialNumber ?? '',
      correcting: part.id,
      equipmentId: fitted?.id ?? null,
    }),
    gone:
      part.equipmentId !== null && fitted === undefined ? goneReason(equipment, true) : undefined,
  };
}

/** The parts of the job and the form, from the server's read. */
export function PartsRegion({
  view,
  equipment,
  gone,
  draft,
  outcome,
  handlers,
  problems = NO_PROBLEMS,
  inputRef,
  refreshing = false,
}: {
  readonly view: PartsView;
  readonly equipment: EquipmentState;
  /** A re-read no longer offers the item the person chose (D-3): the notice is shown. */
  readonly gone?: EquipmentGone | undefined;
  readonly draft: Draft;
  readonly outcome: Outcome | undefined;
  readonly handlers: PartsHandlers;
  readonly problems?: Problems;
  readonly inputRef?: Ref<HTMLTextAreaElement & HTMLInputElement> | undefined;
  /** A re-read after an answer is in flight; no action is offered from the old view. */
  readonly refreshing?: boolean;
}) {
  const corrected = correctedIds(view.parts);
  const busy = outcome?.kind === 'sending' || outcome?.kind === 'pending' || refreshing;
  // rule 5: a tap that fills the form is offered only while nothing is typed in it
  const offerCorrect = !busy && isEmptyDraft(draft);
  return (
    <section className="profile" aria-labelledby="parts-heading" data-testid="parts">
      <h2 id="parts-heading">Parts recorded on this job</h2>
      {view.parts.length === 0 ? (
        <p data-testid="parts-empty">No parts are recorded on this job.</p>
      ) : (
        <ul className="plain" data-testid="parts-list">
          {view.parts.map((part) => (
            <PartItem
              key={part.id}
              part={part}
              equipment={equipment}
              corrected={corrected.has(part.id)}
              correctable={offerCorrect && view.correctable.includes(part.id)}
              onCorrect={() => {
                const next = correctionOf(part, equipment);
                handlers.correct(next.draft, next.gone);
              }}
            />
          ))}
        </ul>
      )}
      {busy ? null : view.canRecord ? (
        <PartForm
          draft={draft}
          view={view}
          equipment={equipment}
          gone={gone}
          handlers={handlers}
          problems={problems}
          inputRef={inputRef}
        />
      ) : (
        <>
          <p data-testid="parts-closed">
            Fixora does not offer recording a part on this job right now. The scope screen shows
            where the job stands.
          </p>
          <UnsavedPart draft={draft} equipment={equipment} />
        </>
      )}
    </section>
  );
}

/** The links to the neighbouring screens; drawn only when no send or re-read is in flight. */
function Neighbours({ requestId }: { readonly requestId: string }) {
  const scope = scopePath(requestId);
  const changes = scopeChangePath(requestId);
  return (
    <nav aria-label="This job" data-testid="parts-links">
      {scope === undefined ? null : (
        <p>
          <Link href={scope} data-testid="parts-scope-link">
            The scope of this job
          </Link>
        </p>
      )}
      {changes === undefined ? null : (
        <p>
          <Link href={changes} data-testid="parts-scope-change-link">
            Changes to this scope
          </Link>
        </p>
      )}
      <p>
        <Link href={ROUTES.jobs} data-testid="back-to-jobs">
          Back to My jobs
        </Link>
      </p>
    </nav>
  );
}

/** The presentational body (static-markup testable). */
export function PartsBody({
  screen,
  draft,
  outcome,
  handlers,
  requestId,
  problems = NO_PROBLEMS,
  focusRef,
  inputRef,
  refreshing = false,
  rereadFailed = false,
  gone,
}: {
  readonly screen: Screen;
  readonly draft: Draft;
  readonly outcome: Outcome | undefined;
  readonly handlers: PartsHandlers;
  readonly requestId: string;
  readonly problems?: Problems;
  readonly focusRef?: Ref<HTMLElement> | undefined;
  readonly inputRef?: Ref<HTMLTextAreaElement & HTMLInputElement> | undefined;
  readonly refreshing?: boolean;
  /** A background re-read failed: the last view is kept with a small notice (rule 6). */
  readonly rereadFailed?: boolean;
  /** FIX-SVC-008 Part B D-3: the chosen item is no longer offered. */
  readonly gone?: EquipmentGone | undefined;
}) {
  const equipment: EquipmentState =
    screen.phase === 'ready' ? screen.equipment : { kind: 'not_read' };
  const busy = outcome?.kind === 'sending' || refreshing;
  const reread = busy ? null : (
    <p>
      <button type="button" onClick={handlers.reload} data-testid="parts-refresh">
        Read the parts again
      </button>
    </p>
  );
  const result =
    outcome === undefined ? null : (
      <OutcomeView
        outcome={outcome}
        equipment={equipment}
        handlers={handlers}
        focusRef={focusRef}
      />
    );
  let content: ReactNode;
  switch (screen.phase) {
    case 'loading':
      content = <StateView state="loading" />;
      break;
    case 'error':
      content = (
        <>
          {result}
          <StateView
            state={screen.state}
            reference={screen.reference}
            onRetry={handlers.reload}
            alwaysRetry
          />
          <UnsavedPart draft={draft} equipment={equipment} />
        </>
      );
      break;
    case 'absent':
    case 'refused':
    case 'unreadable':
      content = (
        <>
          {result}
          <section
            className="profile"
            data-testid={`parts-${screen.phase}`}
            aria-labelledby="parts-closed-heading"
          >
            <h2 id="parts-closed-heading">
              {screen.phase === 'unreadable'
                ? 'The parts could not be shown'
                : 'The parts of this job are not available to you'}
            </h2>
            <p>
              {screen.phase === 'absent'
                ? 'Fixora lists no work order of this job for you, so no part can be recorded here. My jobs shows the jobs Fixora holds for you.'
                : screen.phase === 'refused'
                  ? 'Fixora is not showing the parts of this job to you. My jobs shows the jobs Fixora holds for you.'
                  : 'Fixora sent an answer this app cannot show safely. Nothing from it is displayed.'}
            </p>
            {reread}
          </section>
          <UnsavedPart draft={draft} equipment={equipment} />
        </>
      );
      break;
    case 'ready':
      content = (
        <>
          {result}
          {rereadFailed ? (
            <p className="notice" data-testid="parts-reread-failed">
              The latest check with Fixora failed, so what is shown may not be the newest record.
              Read the parts again to check.
            </p>
          ) : null}
          <PartsRegion
            view={screen.view}
            equipment={screen.equipment}
            gone={gone}
            draft={draft}
            outcome={outcome}
            handlers={handlers}
            problems={problems}
            refreshing={refreshing}
            inputRef={inputRef}
          />
          {reread}
        </>
      );
      break;
  }
  // a live region mounted from the first render whose text changes; it reuses no app-wide selector
  return (
    <>
      <div aria-live="polite" aria-atomic="true" data-testid="parts-live" style={VISUALLY_HIDDEN}>
        {[
          announcementOf(outcome),
          gone !== undefined && screen.phase === 'ready' ? goneWords(gone) : '',
        ]
          .filter((t) => t !== '')
          .join(' ')}
      </div>
      {content}
      {busy ? null : <Neighbours requestId={requestId} />}
    </>
  );
}

/** Whether an outcome replaced the controls and so should take focus. */
export function takesFocus(outcome: Outcome | undefined): boolean {
  if (outcome === undefined) return false;
  return outcome.kind !== 'pending' || outcome.initial !== true;
}

/** The first field with a problem, by the form's order: the one that takes focus. */
export function firstProblemField(problems: Problems): string | undefined {
  if (problems.description !== undefined) return 'part-description';
  if (problems.quantity !== undefined) return 'part-quantity';
  if (problems.manufacturer !== undefined) return 'part-manufacturer';
  if (problems.modelNumber !== undefined) return 'part-model';
  if (problems.serialNumber !== undefined) return 'part-serial';
  return undefined;
}

/**
 * FIX-TECH-019 Part 2 D-4: what the parts screen holds unsent: any field typed or an equipment item
 * chosen, with no send in flight or waiting for an answer, in every phase of the screen.
 */
export function unsentStage(draft: Draft, outcome: Outcome | undefined): AbandonStage | undefined {
  // the part stays on the page in every phase (a failed read shows it as not saved)
  if (isEmptyDraft(draft)) return undefined;
  return outcome?.kind === 'sending' || outcome?.kind === 'pending' ? undefined : 'entry_unsent';
}

/** The parts of one job: find its work order, read the parts, record one at a time, show the server's answer. */
export function PartsScreen({ requestId }: { readonly requestId: string }) {
  const { api, session, reporter, settings } = useServices();
  // G-CMD-RETRY-PERSON-1: the screen's ONE binding, taken at mount (plan section 0)
  const bound = useMountBinding();
  const valid = isRequestId(requestId);
  const [screen, setScreen] = useState<Screen>({ phase: 'loading' });
  const [draft, setDraft] = useState<Draft>(EMPTY_DRAFT);
  const [outcome, setOutcome] = useState<Outcome | undefined>(undefined);
  const [problems, setProblems] = useState<Problems>(NO_PROBLEMS);
  const [attempt, setAttempt] = useState(0);
  const [focusTick, setFocusTick] = useState(0);
  const [refreshing, setRefreshing] = useState(false);
  const [rereadFailed, setRereadFailed] = useState(false);
  const [gone, setGone] = useState<EquipmentGone | undefined>(undefined);
  const [store] = useState<PartIntentStore>(() => devicePartIntentStore());
  const [gate] = useState<ReadGate>(() => createReadGate());
  const mounted = useRef(true);
  const sendingRef = useRef(false);
  /** The read now running is a background re-read after an answer (its failure keeps the view). */
  const backgroundRef = useRef(false);
  const viewRef = useRef<PartsView | undefined>(undefined);
  /** FIX-SVC-008 Part B: the equipment list of the read now shown (the choice is checked against it). */
  const equipmentRef = useRef<EquipmentState>({ kind: 'not_read' });
  /** The draft as last rendered, for the load effect's check of the choice (D-3). */
  const draftRef = useRef<Draft>(EMPTY_DRAFT);
  const ownerRef = useRef<string | undefined>(undefined);
  const focusRef = useRef<HTMLElement>(null);
  const { node: sendNotice, say, clear: clearNotice } = useSendNotice();
  /** The send the page shows: its buttons mean that one, never another stored since. */
  const shownKey = outcome?.kind === 'pending' ? outcome.intent.idempotencyKey : undefined;
  const shownKeyRef = useRef(shownKey);
  useLayoutEffect(() => {
    shownKeyRef.current = shownKey;
  }, [shownKey]);
  const inputRef = useRef<HTMLTextAreaElement & HTMLInputElement>(null);
  const route = '/jobs/[requestId]/parts';
  // FIX-TECH-019 Part 2: the screen's one holdsUnsent signal
  const unsent = useHoldsUnsent(route, unsentStage(draft, outcome), draft);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      gate.close();
    };
  }, [gate]);

  useEffect(() => {
    draftRef.current = draft;
  }, [draft]);

  /** The owner's unresolved send of this job; nothing while the owner is not known. */
  const held = useCallback((): PartIntent | undefined => {
    const owner = ownerRef.current;
    return owner === undefined ? undefined : store.peek(requestId, owner);
  }, [store, requestId]);

  const announce = useCallback((next: Outcome | undefined) => {
    if (!mounted.current) return;
    setOutcome(next);
    setFocusTick((n) => n + 1);
  }, []);

  /** After any answer: read again, offering no action until the new read has applied. */
  const reread = useCallback(() => {
    if (!mounted.current) return;
    backgroundRef.current = true;
    setRefreshing(true);
    setAttempt((n) => n + 1);
  }, []);

  /** The send on the page is not the stored one any more: what is stored now is shown, nothing is sent. */
  const showStored = useCallback(
    (why: SendNoticeKind = 'elsewhere') => {
      const now = held();
      announce(now === undefined ? undefined : { kind: 'pending', intent: now, initial: true });
      say(why);
      reread();
    },
    [announce, held, reread, say],
  );

  /**
   * A send heard that the account is refused: nothing of the job stays on the page, and a read still
   * out brings nothing back. The stored send and the words typed are kept.
   */
  const refused = useCallback(
    (refusal: AccountRefusal) => {
      if (!mounted.current) return;
      gate.begin();
      viewRef.current = undefined;
      equipmentRef.current = { kind: 'not_read' };
      setScreen({ phase: 'error', ...refusal });
      setRefreshing(false);
    },
    [gate],
  );

  /** Sends the stored intent; the screen only ever shows what the server answered. */
  const run = useCallback(
    async (intent: PartIntent) => {
      if (sendingRef.current) return;
      sendingRef.current = true;
      // shown at once, so an earlier answer is never left on the page while the person is read
      // again; a refusal drops it
      clearNotice();
      announce({ kind: 'sending' });
      try {
        // G-OWNER-BIND-2: what a send stopped by the owner check does (lib/owner.ts)
        const refusal = jobSendRefusal({
          clearOutcome: () => {
            if (mounted.current) setOutcome(undefined);
          },
          forget: () => {
            if (!mounted.current) return;
            setDraft(EMPTY_DRAFT);
            setOutcome(undefined);
            setProblems(NO_PROBLEMS);
            setGone(undefined);
          },
          show: (next) => {
            if (!mounted.current) return;
            if (next.phase === 'error' && isAccountRefusal(next.state)) {
              refused(next);
              return;
            }
            setScreen(next);
            setRefreshing(false);
          },
          reload: () => {
            if (mounted.current) setAttempt((n) => n + 1);
          },
        });
        // G-OWNER-BIND-2: the person signed in is read again right before the stored key goes out;
        // anyone else (or no answer) and nothing is sent
        const gate = await ownerAllows(
          api,
          bound,
          intent.ownerId,
          createCorrelation().correlationId,
          refusal,
          keptSend(
            () =>
              ownerRef.current === intent.ownerId
                ? store.standing(intent.ownerId, intent.idempotencyKey)
                : 'gone',
            showStored,
          ),
        );
        if (gate === undefined) return;
        const outcomeOf = await sendPart(api, gate.session, intent);
        // G-OWNER-BIND-2: a retry dropped after a renewal to someone else: nothing more is done here
        if (gate.stopped()) return;
        const settled = settlePart(outcomeOf);
        const heard = accountRefusalOf(outcomeOf);
        if (heard !== undefined) refused(heard);
        if (resolvesPart(settled)) store.resolve(requestId, intent.idempotencyKey, intent.ownerId);
        if (!resolvesPart(settled)) {
          announce({
            kind: 'pending',
            intent,
            ...(settled.kind === 'not_delivered' ? { notTaken: true } : {}),
            ...(settled.kind === 'failed' ? { reference: settled.reference } : {}),
          });
          return;
        }
        if (settled.kind === 'saved') {
          reporter.report({ kind: 'funnel', name: 'installed_part_recorded', route });
          if (mounted.current) {
            setDraft(EMPTY_DRAFT);
            setGone(undefined);
          }
        } else if (isRefusal(settled) && mounted.current) {
          // a refusal loses no words: what was sent is what is kept, unless the person typed since
          const sent = intent.body;
          setDraft((current) => (isEmptyDraft(current) ? draftOfSent(sent) : current));
        }
        announce({ kind: 'settled', settled });
        if (heard === undefined) reread();
      } finally {
        sendingRef.current = false;
      }
    },
    [api, bound, reporter, requestId, store, announce, refused, reread, showStored, clearNotice],
  );

  useEffect(() => {
    const token = gate.begin();
    const latest = (): boolean => gate.isLatest(token);
    const background = backgroundRef.current;
    backgroundRef.current = false;
    const { correlationId } = createCorrelation();
    /** The new screen, only if this is still the latest read; the re-read is then over. */
    const apply = (next: Screen): void => {
      if (!latest()) return;
      setScreen(next);
      setRefreshing(false);
      setRereadFailed(false);
    };
    /** A failed read: a background re-read keeps the last view with a notice; any other shows the error. */
    const failed = (state: ClientState, reference: string): void => {
      if (!latest()) return;
      reporter.report({ kind: 'error', name: 'load_failed', route, state, correlationId });
      if (background && viewRef.current !== undefined && !isReadRefusal(state)) {
        setRefreshing(false);
        setRereadFailed(true);
        return;
      }
      apply({ phase: 'error', state, reference });
    };
    void (async () => {
      if (!valid) {
        apply({ phase: 'absent' });
        return;
      }
      const found = await session.withRenewal(
        () => findWorkOrder(api, requestId, correlationId),
        isExpiredAnswer,
      );
      if (!latest()) return;
      if (!found.ok) {
        failed(classifyFailure(found.failure), found.failure.correlationId);
        return;
      }
      const owner = found.data.userId;
      if (owner === undefined) {
        apply({ phase: 'unreadable' });
        return;
      }
      if (ownerRef.current !== undefined && ownerRef.current !== owner) {
        // another person now: nothing of the earlier person stays on the screen
        setDraft(EMPTY_DRAFT);
        setOutcome(undefined);
        setGone(undefined);
      }
      ownerRef.current = owner;
      // a stored send is shown first (never resent by itself)
      const still = store.get(requestId, owner);
      // the send on the page ended in another tab: it does not go without a sentence
      const ended = sendingRef.current
        ? undefined
        : endedElsewhere([store], requestId, owner, shownKeyRef.current);
      if (ended !== undefined) say(ended);
      if (!sendingRef.current) setOutcome((current) => storedOutcome(current, still));
      if (found.data.kind === 'absent') {
        viewRef.current = undefined;
        apply({ phase: 'absent' });
        return;
      }
      const { workOrderId } = found.data;
      const read = await session.withRenewal(
        () => loadParts(api, workOrderId, correlationId),
        isExpiredAnswer,
      );
      if (!latest()) return;
      if (!read.ok) {
        failed(classifyFailure(read.failure), read.failure.correlationId);
        return;
      }
      if (read.data.kind !== 'parts') {
        viewRef.current = undefined;
        equipmentRef.current = { kind: 'not_read' };
        apply({ phase: read.data.kind });
        return;
      }
      const { view } = read.data;
      // FIX-SVC-008 Part B D-3: the equipment list, in the same read and under the same gate, only
      // when the screen needs it (the form is offered, a part names an item, or an item is chosen)
      const needed =
        view.canRecord ||
        view.parts.some((p) => p.equipmentId !== null) ||
        draftRef.current.equipmentId !== null;
      let equipment: EquipmentState = { kind: 'not_read' };
      if (needed) {
        const listed = await session.withRenewal(
          () => loadEquipment(api, requestId, correlationId),
          isExpiredAnswer,
        );
        if (!latest()) return;
        const refusal = accountRefusalOf(listed);
        if (refusal !== undefined) {
          failed(refusal.state, refusal.reference);
          return;
        }
        equipment = listed.ok ? listed.data : { kind: 'failed' };
      }
      viewRef.current = view;
      equipmentRef.current = equipment;
      setGone((current) => goneAfterRead(current, equipment));
      // the choice is bound to the list it was made from: an item no longer offered goes back to
      // none, and the person is told (never dropped silently)
      const chosen = draftRef.current.equipmentId;
      if (view.canRecord && chosen !== null && offeredItem(equipment, chosen) === undefined) {
        setDraft((current) =>
          current.equipmentId === chosen ? { ...current, equipmentId: null } : current,
        );
        setGone(goneReason(equipment, false));
      }
      // a correction whose target the server no longer offers starts over as a new part (words kept)
      setDraft((current) =>
        current.correcting !== null && !view.correctable.includes(current.correcting)
          ? { ...current, correcting: null }
          : current,
      );
      reporter.report({ kind: 'funnel', name: 'parts_viewed', route });
      apply({ phase: 'ready', view, equipment });
    })();
  }, [api, session, reporter, requestId, attempt, store, valid, gate, say]);

  // the controls that had focus are gone once a result replaces them: focus moves to the result
  const focusKey = takesFocus(outcome)
    ? `${outcome?.kind ?? ''}:${outcome?.kind === 'settled' ? outcome.settled.kind : ''}:${String(focusTick)}`
    : '';
  useEffect(() => {
    if (focusKey !== '') focusRef.current?.focus();
  }, [focusKey]);

  const handlers: PartsHandlers = {
    edit: (next) => {
      // a new choice answers the notice that the earlier one is no longer listed
      if (next.equipmentId !== draft.equipmentId) setGone(undefined);
      setDraft(next);
      if (hasProblems(problems)) setProblems(problemsOf(next));
    },
    correct: (next, itemGone) => {
      setGone(itemGone);
      setDraft(next);
      if (hasProblems(problems)) setProblems(problemsOf(next));
    },
    save: () => {
      const view = viewRef.current;
      const owner = ownerRef.current;
      if (view === undefined || owner === undefined || refreshing) return;
      if (!view.canRecord || sendingRef.current) return;
      // the server's own count and bounds, checked before anything is stored or sent
      const found = problemsOf(draft);
      const quantity = readQuantity(draft.quantity);
      if (hasProblems(found) || !('quantity' in quantity)) {
        setProblems(found);
        const first = firstProblemField(found);
        if (first !== undefined) document.getElementById(first)?.focus();
        return;
      }
      // FIX-SVC-008 Part B D-8: a chosen item must be one the current list offers
      const fitted =
        draft.equipmentId === null ? null : offeredItem(equipmentRef.current, draft.equipmentId);
      if (fitted === undefined) {
        setDraft({ ...draft, equipmentId: null });
        setGone(goneReason(equipmentRef.current, false));
        return;
      }
      // OD-W5-12 option A: nothing is stored or sent while the device says it is offline
      if (!isOnline()) {
        announce({ kind: 'settled', settled: { kind: 'offline' } });
        return;
      }
      const body: PartBody = {
        expected_version: view.version,
        description: draft.description,
        quantity: quantity.quantity,
        // the time of the tap, fixed in the intent so every retry sends the same instant
        installed_at: new Date().toISOString(),
        manufacturer: detailValue(draft.manufacturer),
        model_number: detailValue(draft.modelNumber),
        serial_number: detailValue(draft.serialNumber),
        supersedes_installed_part_id:
          draft.correcting !== null && view.correctable.includes(draft.correcting)
            ? draft.correcting
            : null,
        equipment_id: fitted === null ? null : fitted.id,
      };
      const begun = store.begin(requestId, owner, view.workOrderId, 'record', body);
      if (begun.kind === 'unreadable') {
        say('unchecked');
        return;
      }
      if (begun.kind === 'blocked') {
        // another send of this job is unresolved on this device: show it, send nothing new
        const other = held();
        if (other !== undefined) announce({ kind: 'pending', intent: other });
        return;
      }
      void run(begun.intent);
    },
    // "Check with Fixora" / "Try again": the same stored key and body, so the server returns the prior result
    check: () => {
      const mine = stillStored(held(), shownKey);
      if (mine !== undefined) {
        store.takeBack(mine.ownerId, mine.idempotencyKey);
        void run(mine);
      } else showStored();
    },
    // the person may drop their own stored send; it undoes nothing on the server
    forget: () => {
      // Part 2 D-5: after "Forget it" nothing is reported until the person changes the form
      unsent.release();
      const mine = stillStored(held(), shownKey);
      if (mine === undefined) {
        showStored();
        return;
      }
      if (!store.forget(requestId, mine.idempotencyKey, mine.ownerId)) {
        // the device refused the removal, or cannot say: the send is still kept, and the page says so
        showStored(refusedForget(store.standing(mine.ownerId, mine.idempotencyKey)));
        return;
      }
      if (isEmptyDraft(draft)) {
        // review m3: a forgotten correction comes back as the correction (the re-read drops the
        // target if the server no longer offers it)
        setDraft(draftOfSent(mine.body));
      }
      clearNotice();
      announce(undefined);
      reread();
    },
    reload: () => {
      setScreen({ phase: 'loading' });
      setAttempt((n) => n + 1);
    },
    // FIX-TECH-023: the read fills the form only; for another person the screen starts over
    readLabel: settings.labelPhoto
      ? (photoBase64, signal) => {
          const view = viewRef.current;
          const ownerId = ownerRef.current;
          if (view === undefined || ownerId === undefined)
            return Promise.resolve({ kind: 'cancelled' });
          return readLabelFor({
            api,
            bound,
            ownerId,
            workOrderId: view.workOrderId,
            photoBase64,
            signal,
            startOver: () => {
              setDraft(EMPTY_DRAFT);
              setProblems(NO_PROBLEMS);
              setGone(undefined);
              handlers.reload();
            },
            onRefused: refused,
          });
        }
      : undefined,
  };

  return (
    <>
      {sendNotice}
      <PartsBody
        screen={screen}
        draft={draft}
        outcome={outcome}
        handlers={handlers}
        requestId={requestId}
        problems={problems}
        focusRef={focusRef}
        inputRef={inputRef}
        refreshing={refreshing}
        rereadFailed={rereadFailed}
        gone={gone}
      />
    </>
  );
}
