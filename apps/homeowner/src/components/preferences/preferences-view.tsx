import Link from 'next/link';

import type { Change } from '../../lib/preferences/change';
import { offeredChange } from '../../lib/preferences/confirm';
import { CONFIRM_HEADING_ID, choiceControlId, choiceHeadingId } from '../../lib/preferences/focus';
import { type Choice, byChannel, choiceKey } from '../../lib/preferences/read';
import {
  CHANGE_COPY,
  PREFERENCE_WORDS,
  channelName,
  confirmWords,
  topicName,
  topicNote,
} from '../../lib/preferences/words';
import { ROUTES } from '../../lib/routes';
import { type ReadSince, useReadSince, withNewest } from '../../lib/property-dashboard/read-since';
import { StateView, type ViewState } from '../state-view';
import { TryAgain } from '../try-again';

/**
 * The preference screen's presentation (FIX-HO-017 Part 2, plan D-19, D-20, D-23, D-25). It renders
 * exactly the choices the server stated, in its order, grouped by channel; a control appears only
 * where the server offers the change (`enabled` to switch off; `can_enable` to switch on). Nothing
 * here says a topic cannot be switched off (OD-ENG-002-02 placeholder A).
 */

export interface ItemFailure {
  readonly state: ViewState;
  readonly reference?: string;
}

/** The outcome shown in the polite region, from the server's answer only. */
export type PreferenceNotice =
  | { readonly kind: 'recorded'; readonly topic: string; readonly enabled: boolean }
  | { readonly kind: 'conflict' }
  | { readonly kind: 'refused' }
  | { readonly kind: 'unreadable_answer' }
  | { readonly kind: 'unconfirmed' }
  /** Review MINOR-3: the confirm state for this choice closed because a read changed it. */
  | { readonly kind: 'confirm_closed'; readonly key: string }
  | undefined;

export function preferenceNoticeWords(
  notice: PreferenceNotice,
  since: ReadSince = 'landed',
): string {
  if (notice === undefined) return '';
  switch (notice.kind) {
    case 'recorded':
      return CHANGE_COPY.recorded(notice);
    case 'conflict':
      return withNewest(CHANGE_COPY.conflict, since);
    case 'refused':
      return withNewest(CHANGE_COPY.refused, since);
    case 'unreadable_answer':
      return withNewest(CHANGE_COPY.unreadable, since);
    case 'unconfirmed':
      return withNewest(CHANGE_COPY.unconfirmed, since);
    case 'confirm_closed':
      return CHANGE_COPY.confirmClosed;
  }
}

export function PreferenceNoticeRegion({
  notice,
  reads,
}: {
  readonly notice: PreferenceNotice;
  readonly reads: { readonly failed: boolean; readonly running: boolean };
}) {
  const since = useReadSince(notice, reads);
  return (
    <p aria-live="polite" data-testid="preference-outcome">
      {preferenceNoticeWords(notice, since)}
    </p>
  );
}

export function PreferencesUnreadable({ onRetry }: { readonly onRetry: () => void }) {
  return (
    <section data-testid="preferences-unreadable">
      <p>{PREFERENCE_WORDS.unreadable}</p>
      <TryAgain onRetry={onRetry} />
    </section>
  );
}

export interface PreferenceListProps {
  readonly choices: readonly Choice[];
  readonly stale: boolean;
  /** The confirm state shown, when one is open and still holds. */
  readonly confirming: Change | undefined;
  /** The choices whose change is being sent. */
  readonly sending: ReadonlySet<string>;
  readonly failures: ReadonlyMap<string, ItemFailure>;
  readonly onChoose: (change: Change) => void;
  readonly onConfirm: () => void;
  readonly onBack: () => void;
  /** Reads the choices again, from the note that they may be out of date. */
  readonly onReadAgain: () => unknown;
}

function ConfirmState({
  change,
  sending,
  onConfirm,
  onBack,
}: {
  readonly change: Change;
  readonly sending: boolean;
  readonly onConfirm: () => void;
  readonly onBack: () => void;
}) {
  const words = confirmWords(change, change.enabled);
  return (
    <section
      data-testid="preference-confirm"
      data-enabled={change.enabled ? 'true' : 'false'}
      aria-labelledby={CONFIRM_HEADING_ID}
    >
      <h4 id={CONFIRM_HEADING_ID} tabIndex={-1}>
        {words.heading}
      </h4>
      <p>{words.body}</p>
      <p className="actions">
        <button
          type="button"
          data-testid="preference-confirm-send"
          disabled={sending}
          onClick={onConfirm}
        >
          {PREFERENCE_WORDS.confirm}
        </button>{' '}
        <button
          className="secondary"
          type="button"
          data-testid="preference-confirm-back"
          disabled={sending}
          onClick={onBack}
        >
          {PREFERENCE_WORDS.back}
        </button>
      </p>
    </section>
  );
}

export function ChoiceView({
  choice,
  confirming,
  sending,
  failure,
  locked,
  onChoose,
  onConfirm,
  onBack,
}: {
  readonly choice: Choice;
  /** The confirm state, when it is open for this choice. */
  readonly confirming: Change | undefined;
  readonly sending: boolean;
  readonly failure: ItemFailure | undefined;
  /** A confirm state is open (for any choice) or a send is in flight: no other change starts. */
  readonly locked: boolean;
  readonly onChoose: (change: Change) => void;
  readonly onConfirm: () => void;
  readonly onBack: () => void;
}) {
  const key = choiceKey(choice);
  const name = topicName(choice.topic);
  const note = topicNote(choice.topic);
  const offered = offeredChange(choice);
  return (
    <article
      aria-labelledby={choiceHeadingId(key)}
      data-testid="preference-choice"
      data-channel={choice.channel}
      data-topic={choice.topic}
      data-enabled={choice.enabled ? 'true' : 'false'}
      data-can-enable={choice.canEnable ? 'true' : 'false'}
    >
      <div className="choice-text">
        <div className="notice-head">
          <h3 id={choiceHeadingId(key)} tabIndex={-1}>
            {name}
          </h3>
          <p
            className="chip"
            data-tone={choice.enabled ? 'good' : undefined}
            data-testid="preference-state"
          >
            {choice.enabled ? PREFERENCE_WORDS.on : PREFERENCE_WORDS.off}
          </p>
        </div>
        {note === undefined ? null : <p className="help">{note}</p>}
      </div>
      {offered === undefined ? (
        <p className="help" data-testid="preference-not-now">
          {PREFERENCE_WORDS.notNow}
          {/* a choice with a note waits for something on the Privacy page */}
          {note !== undefined ? (
            <>
              {' '}
              <Link
                className="in-text"
                href={ROUTES.accountPrivacy}
                data-testid="preference-consent-link"
              >
                {PREFERENCE_WORDS.toConsent}
              </Link>
            </>
          ) : null}
        </p>
      ) : (
        <p className="choice-switch">
          <button
            className="secondary"
            type="button"
            id={choiceControlId(key)}
            data-testid="preference-toggle"
            aria-label={`${offered.enabled ? PREFERENCE_WORDS.switchOn : PREFERENCE_WORDS.switchOff}: ${name}`}
            disabled={locked || sending}
            onClick={() => {
              onChoose(offered);
            }}
          >
            {offered.enabled ? PREFERENCE_WORDS.switchOn : PREFERENCE_WORDS.switchOff}
          </button>
        </p>
      )}
      {confirming === undefined ? null : (
        <ConfirmState change={confirming} sending={sending} onConfirm={onConfirm} onBack={onBack} />
      )}
      {failure === undefined ? null : (
        <StateView
          state={failure.state}
          change
          {...(failure.reference === undefined ? {} : { reference: failure.reference })}
        />
      )}
    </article>
  );
}

export function PreferenceList(props: PreferenceListProps) {
  const stale = props.stale ? (
    <p className="notice stale" data-testid="preferences-stale">
      {PREFERENCE_WORDS.stale} <TryAgain onRetry={props.onReadAgain} />
    </p>
  ) : null;
  if (props.choices.length === 0) {
    return (
      <>
        {stale}
        <section className="empty">
          <span aria-hidden="true" className="icon-chip" data-icon="bell" />
          <p data-testid="preferences-none">{PREFERENCE_WORDS.none}</p>
        </section>
      </>
    );
  }
  const locked = props.confirming !== undefined || props.sending.size > 0;
  return (
    <>
      {stale}
      <div data-testid="preference-list" className="grid wide-cards">
        {byChannel(props.choices).map((group) => (
          <section
            key={group.channel}
            data-testid="preference-channel"
            data-channel={group.channel}
            aria-labelledby={`channel-${group.channel}`}
          >
            <h2 id={`channel-${group.channel}`}>{channelName(group.channel)}</h2>
            {group.choices.map((choice) => {
              const key = choiceKey(choice);
              const confirming =
                props.confirming !== undefined && choiceKey(props.confirming) === key
                  ? props.confirming
                  : undefined;
              return (
                <ChoiceView
                  key={key}
                  choice={choice}
                  confirming={confirming}
                  sending={props.sending.has(key)}
                  failure={props.failures.get(key)}
                  locked={locked}
                  onChoose={props.onChoose}
                  onConfirm={props.onConfirm}
                  onBack={props.onBack}
                />
              );
            })}
          </section>
        ))}
      </div>
    </>
  );
}

export function PreferenceLinks() {
  return (
    <p className="foot-links">
      <Link href={ROUTES.notifications}>{PREFERENCE_WORDS.inbox}</Link> ·{' '}
      <Link href={ROUTES.accountPrivacy}>{PREFERENCE_WORDS.privacy}</Link>
    </p>
  );
}
