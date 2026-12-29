'use client';

import type { ReactNode } from 'react';

import { formatInstant } from '../../lib/property-dashboard/time';
import { confirmHeadingId, fieldId, openerId, outcomeId, reviewId } from '../../lib/records/focus';
import {
  type Draft,
  type FieldErrors,
  type FieldName,
  type SubjectChoice,
  subjectFromValue,
  subjectValue,
} from '../../lib/records/form';
import { type RecordNotice, noticeState, noticeWords } from '../../lib/records/notice';
import {
  type RecordChain,
  type RecordEntry,
  sourceLabel,
  statusLabel,
} from '../../lib/records/read';
import { INTERIM_LABEL, RECORD_WORDS } from '../../lib/records/words';
import { useReadSince } from '../../lib/property-dashboard/read-since';
import { StateView } from '../state-view';

/**
 * The presentational pieces of the record screens (FIX-HO-016 plan D-4 to D-10, D-14): props in,
 * markup out. Every sentence comes from `lib/records/words.ts` (the approved wording list, D-3).
 * Dates are shown exactly as the server returns them (D-5); `recorded_at` in the property's zone.
 */

/** A subject the forms offer and the entries name (D-8). */
export interface SubjectOption {
  readonly choice: SubjectChoice;
  readonly name: string;
}

export function subjectName(subject: SubjectChoice, options: readonly SubjectOption[]): string {
  if (subject.type === 'property') return RECORD_WORDS.subjectHome;
  const known = options.find(
    (option) => option.choice.type === subject.type && option.choice.id === subject.id,
  );
  return known?.name ?? RECORD_WORDS.subjectUnlisted;
}

/** The interim label every record screen carries (D-2; FD-13 statement 4). */
export function InterimMarker() {
  return (
    <p className="help" role="note" data-status="not-for-release" data-testid="records-interim">
      <strong>{INTERIM_LABEL}</strong>. {RECORD_WORDS.interimNote}
    </p>
  );
}

/** What a production build shows instead of the records (D-2). */
export function RecordsNotAvailable() {
  return (
    <section className="empty">
      <span aria-hidden="true" className="icon-chip" data-icon="calendar" />
      <p data-testid="records-not-available" role="status">
        {RECORD_WORDS.notAvailable}
      </p>
    </section>
  );
}

const shownDate = (value: string | null): string => value ?? RECORD_WORDS.notEntered;

/** The record kind, decided outside the markup (a key, not wording; review M-2). */
function isWarranty<T extends { readonly kind: string }>(
  value: T,
): value is Extract<T, { readonly kind: 'warranty' }> {
  return value.kind === 'warranty';
}

/** One entry with its source, status and values as entered. */
export function EntryView({
  entry,
  options,
  zone,
}: {
  readonly entry: RecordEntry;
  readonly options: readonly SubjectOption[];
  readonly zone: string | null;
}) {
  return (
    <dl className="values" data-testid="record-values">
      <dt>{RECORD_WORDS.subjectLabel}</dt>
      <dd data-testid="record-subject">{subjectName(entry.subject, options)}</dd>
      {isWarranty(entry) ? (
        <>
          <dt>{RECORD_WORDS.providerLabel}</dt>
          <dd data-testid="record-provider">{entry.providerName}</dd>
          <dt>{RECORD_WORDS.startLabel}</dt>
          <dd data-testid="record-start">{shownDate(entry.startDate)}</dd>
          <dt>{RECORD_WORDS.endLabel}</dt>
          <dd data-testid="record-end">{shownDate(entry.endDate)}</dd>
        </>
      ) : (
        <>
          <dt>{RECORD_WORDS.performedLabel}</dt>
          <dd data-testid="record-performed">{entry.performedOn}</dd>
          <dt>{RECORD_WORDS.descriptionLabel}</dt>
          <dd data-testid="record-description" className="record-text">
            {entry.description}
          </dd>
        </>
      )}
      <dt>{RECORD_WORDS.recordedLabel}</dt>
      <dd>{formatInstant(entry.recordedAt, zone)}</dd>
      <dt>{RECORD_WORDS.sourceTerm}</dt>
      <dd data-testid="record-source">{sourceLabel(entry)}</dd>
      <dt>{RECORD_WORDS.statusTerm}</dt>
      <dd data-testid="record-status">{statusLabel(entry)}</dd>
    </dl>
  );
}

/** A current entry, its controls, and its earlier versions on request (D-7). */
export function ChainView({
  chain,
  options,
  zone,
  expanded,
  onToggle,
  children,
}: {
  readonly chain: RecordChain;
  readonly options: readonly SubjectOption[];
  readonly zone: string | null;
  readonly expanded: boolean;
  readonly onToggle: () => void;
  /** The correct control or the open correction form. */
  readonly children?: ReactNode;
}) {
  const { head, earlier } = chain;
  return (
    <li
      data-testid="record-entry"
      data-id={head.id}
      data-status={head.status}
      data-earlier={String(earlier.length)}
    >
      <EntryView entry={head} options={options} zone={zone} />
      {children}
      {earlier.length === 0 ? null : (
        <div>
          <button
            className="secondary"
            type="button"
            data-testid="record-earlier-toggle"
            aria-expanded={expanded}
            onClick={onToggle}
          >
            {expanded ? RECORD_WORDS.hideEarlier : RECORD_WORDS.showEarlier}
          </button>
          {expanded ? (
            <section aria-label={RECORD_WORDS.earlierHeading}>
              <ul data-testid="record-earlier" className="entries">
                {earlier.map((entry) => (
                  <li key={entry.id} data-testid="record-earlier-entry" data-id={entry.id}>
                    <EntryView entry={entry} options={options} zone={zone} />
                  </li>
                ))}
              </ul>
            </section>
          ) : null}
        </div>
      )}
    </li>
  );
}

/** The section's polite live region: the outcome of the last answer, focusable (D-14). */
export function OutcomeRegion({
  list,
  notice,
  reads = { failed: false, running: false },
}: {
  readonly list: string;
  readonly notice: RecordNotice;
  readonly reads?: { readonly failed: boolean; readonly running: boolean };
}) {
  const since = useReadSince(notice, reads);
  const failed = noticeState(notice);
  return (
    <div>
      <p
        id={outcomeId(list)}
        tabIndex={-1}
        role="status"
        aria-live="polite"
        data-testid="record-outcome"
      >
        {noticeWords(notice, since)}
      </p>
      {failed === undefined ? null : (
        <StateView
          state={failed.state}
          {...(failed.reference === undefined ? {} : { reference: failed.reference })}
        />
      )}
    </div>
  );
}

/** The button that opens a form; focus returns to it after Go back or Cancel (D-14). */
export function OpenFormButton({
  form,
  label,
  disabled,
  onOpen,
}: {
  readonly form: string;
  readonly label: string;
  readonly disabled: boolean;
  readonly onOpen: () => void;
}) {
  return (
    <p>
      <button
        className="secondary"
        type="button"
        id={openerId(form)}
        data-testid="record-open-form"
        data-form={form}
        disabled={disabled}
        onClick={onOpen}
      >
        {label}
      </button>
    </p>
  );
}

function Field({
  form,
  name,
  label,
  hint,
  error,
  children,
}: {
  readonly form: string;
  readonly name: FieldName | 'subject';
  readonly label: string;
  readonly hint?: string;
  readonly error?: string | undefined;
  readonly children: (ids: {
    readonly id: string;
    readonly describedBy: string | undefined;
    readonly invalid: boolean;
  }) => ReactNode;
}) {
  const id = fieldId(form, name);
  const hintId = hint === undefined ? undefined : `${id}-hint`;
  const errorId = error === undefined ? undefined : `${id}-error`;
  const describedBy = [hintId, errorId].filter((part) => part !== undefined).join(' ') || undefined;
  return (
    <div className="field">
      <label htmlFor={id}>{label}</label>
      {hint === undefined ? null : (
        <p id={hintId} className="help">
          {hint}
        </p>
      )}
      {children({ id, describedBy, invalid: error !== undefined })}
      {error === undefined ? null : (
        <p id={errorId} className="field-error" data-testid="record-field-error" data-field={name}>
          {error}
        </p>
      )}
    </div>
  );
}

/** The add or correct form (D-9): values in, changes out; nothing is sent from here. */
export function RecordForm({
  form,
  draft,
  errors,
  options,
  fixedSubject,
  onChange,
  onReview,
  onCancel,
}: {
  readonly form: string;
  readonly draft: Draft;
  readonly errors: FieldErrors;
  readonly options: readonly SubjectOption[];
  /** The equipment page's item: no subject choice is offered. */
  readonly fixedSubject: boolean;
  readonly onChange: (draft: Draft) => void;
  readonly onReview: () => void;
  readonly onCancel: () => void;
}) {
  return (
    <form
      data-testid="record-form"
      className="inner-form"
      data-form={form}
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        onReview();
      }}
    >
      {fixedSubject ? null : (
        <Field form={form} name="subject" label={RECORD_WORDS.formSubject}>
          {({ id }) => (
            <select
              id={id}
              data-testid="record-subject-input"
              value={subjectValue(draft.subject)}
              onChange={(event) => {
                const subject = subjectFromValue(event.target.value);
                if (subject !== undefined) onChange({ ...draft, subject });
              }}
            >
              <option value="property">{RECORD_WORDS.subjectHome}</option>
              {options.map((option) => (
                <option key={subjectValue(option.choice)} value={subjectValue(option.choice)}>
                  {option.name}
                </option>
              ))}
            </select>
          )}
        </Field>
      )}
      {isWarranty(draft) ? (
        <>
          <Field
            form={form}
            name="providerName"
            label={RECORD_WORDS.formProvider}
            hint={RECORD_WORDS.formProviderHint}
            error={errors.providerName}
          >
            {({ id, describedBy, invalid }) => (
              <input
                id={id}
                type="text"
                data-testid="record-provider-input"
                value={draft.providerName}
                aria-invalid={invalid}
                aria-describedby={describedBy}
                onChange={(event) => {
                  onChange({ ...draft, providerName: event.target.value });
                }}
              />
            )}
          </Field>
          <Field
            form={form}
            name="startDate"
            label={RECORD_WORDS.formStart}
            error={errors.startDate}
          >
            {({ id, describedBy, invalid }) => (
              <input
                id={id}
                type="date"
                data-testid="record-start-input"
                value={draft.startDate}
                aria-invalid={invalid}
                aria-describedby={describedBy}
                onChange={(event) => {
                  onChange({ ...draft, startDate: event.target.value });
                }}
              />
            )}
          </Field>
          <Field form={form} name="endDate" label={RECORD_WORDS.formEnd} error={errors.endDate}>
            {({ id, describedBy, invalid }) => (
              <input
                id={id}
                type="date"
                data-testid="record-end-input"
                value={draft.endDate}
                aria-invalid={invalid}
                aria-describedby={describedBy}
                onChange={(event) => {
                  onChange({ ...draft, endDate: event.target.value });
                }}
              />
            )}
          </Field>
        </>
      ) : (
        <>
          <Field
            form={form}
            name="performedOn"
            label={RECORD_WORDS.formPerformed}
            error={errors.performedOn}
          >
            {({ id, describedBy, invalid }) => (
              <input
                id={id}
                type="date"
                data-testid="record-performed-input"
                value={draft.performedOn}
                aria-invalid={invalid}
                aria-describedby={describedBy}
                onChange={(event) => {
                  onChange({ ...draft, performedOn: event.target.value });
                }}
              />
            )}
          </Field>
          <Field
            form={form}
            name="description"
            label={RECORD_WORDS.formDescription}
            hint={RECORD_WORDS.formDescriptionHint}
            error={errors.description}
          >
            {({ id, describedBy, invalid }) => (
              <textarea
                id={id}
                rows={4}
                data-testid="record-description-input"
                value={draft.description}
                aria-invalid={invalid}
                aria-describedby={describedBy}
                onChange={(event) => {
                  onChange({ ...draft, description: event.target.value });
                }}
              />
            )}
          </Field>
        </>
      )}
      <p className="actions">
        <button type="submit" id={reviewId(form)} data-testid="record-review">
          {RECORD_WORDS.review}
        </button>{' '}
        <button className="secondary" type="button" data-testid="record-cancel" onClick={onCancel}>
          {RECORD_WORDS.cancel}
        </button>
      </p>
    </form>
  );
}

/** The in-place confirm state (D-10): names the action and every value; nothing is sent before Confirm. */
export function ConfirmView({
  form,
  draft,
  correction,
  options,
  sending,
  onConfirm,
  onBack,
}: {
  readonly form: string;
  readonly draft: Draft;
  readonly correction: boolean;
  readonly options: readonly SubjectOption[];
  readonly sending: boolean;
  readonly onConfirm: () => void;
  readonly onBack: () => void;
}) {
  const id = confirmHeadingId(form);
  return (
    <section data-testid="record-confirm" data-form={form} aria-labelledby={id}>
      <h3 id={id} tabIndex={-1}>
        {correction ? RECORD_WORDS.confirmCorrectHeading : RECORD_WORDS.confirmAddHeading}
      </h3>
      <dl className="values">
        <dt>{RECORD_WORDS.subjectLabel}</dt>
        <dd>{subjectName(draft.subject, options)}</dd>
        {isWarranty(draft) ? (
          <>
            <dt>{RECORD_WORDS.providerLabel}</dt>
            <dd data-testid="confirm-provider">{draft.providerName}</dd>
            <dt>{RECORD_WORDS.startLabel}</dt>
            <dd>{draft.startDate === '' ? RECORD_WORDS.notEntered : draft.startDate}</dd>
            <dt>{RECORD_WORDS.endLabel}</dt>
            <dd>{draft.endDate === '' ? RECORD_WORDS.notEntered : draft.endDate}</dd>
          </>
        ) : (
          <>
            <dt>{RECORD_WORDS.performedLabel}</dt>
            <dd>{draft.performedOn}</dd>
            <dt>{RECORD_WORDS.descriptionLabel}</dt>
            <dd className="record-text" data-testid="confirm-description">
              {draft.description}
            </dd>
          </>
        )}
      </dl>
      {correction ? <p>{RECORD_WORDS.confirmCorrectNote}</p> : null}
      <p className="actions">
        <button
          type="button"
          data-testid="record-confirm-send"
          disabled={sending}
          onClick={onConfirm}
        >
          {sending ? RECORD_WORDS.sending : RECORD_WORDS.confirm}
        </button>{' '}
        <button
          className="secondary"
          type="button"
          data-testid="record-confirm-back"
          disabled={sending}
          onClick={onBack}
        >
          {RECORD_WORDS.back}
        </button>
      </p>
    </section>
  );
}

export function RecordsUnreadable({ onRetry }: { readonly onRetry: () => void }) {
  return (
    <section data-testid="records-unreadable">
      <p>{RECORD_WORDS.unreadable}</p>
      <button className="secondary" type="button" onClick={onRetry}>
        {RECORD_WORDS.tryAgain}
      </button>
    </section>
  );
}

export function RecordsStale({ onRetry }: { readonly onRetry: () => void }) {
  return (
    <p className="notice stale" data-testid="records-stale" role="status">
      {RECORD_WORDS.stale}{' '}
      <button className="secondary" type="button" onClick={onRetry}>
        {RECORD_WORDS.tryAgain}
      </button>
    </p>
  );
}
