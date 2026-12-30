import type { ReactNode, RefCallback } from 'react';

import type { LabelPicture } from '../../lib/label-photo/picture';
import type {
  LabelNumber,
  LabelProblem,
  Suggestion,
  Suggestions,
} from '../../lib/label-photo/read';

/** The states of the label photo panel (FIX-HO-023, plan section 3). Typing is under every one of them. */
export type LabelPhase =
  | { readonly kind: 'ready' }
  | { readonly kind: 'consent'; readonly failed?: boolean }
  | { readonly kind: 'reading'; readonly picture?: LabelPicture }
  | { readonly kind: 'read'; readonly picture: LabelPicture; readonly found: Suggestions }
  | { readonly kind: 'used'; readonly picture: LabelPicture; readonly unsure: readonly string[] }
  | {
      readonly kind: 'problem';
      readonly problem: LabelProblem;
      readonly retryAfterMs?: number | undefined;
      /** Kept when the same picture may be sent again. */
      readonly picture?: LabelPicture | undefined;
    }
  | { readonly kind: 'not_available' };

const PROBLEMS: Readonly<
  Record<LabelProblem, { readonly title: string; readonly body: string; readonly again: boolean }>
> = {
  unreadable: {
    title: 'We could not read this label',
    body: 'Move closer, hold the phone still and avoid glare. A worn label is often easier to type.',
    again: false,
  },
  no_numbers: {
    title: 'No number found on this photo',
    body: 'Look for the label that says “Model” and “Serial”. It is often on the side, the back or behind a panel you can open by hand.',
    again: false,
  },
  refused_picture: {
    title: 'This picture cannot be used',
    body: 'Take a new photo, or choose a JPEG or PNG picture.',
    again: false,
  },
  offline: {
    title: 'You are offline',
    body: 'Connect to the internet to read the photo, or type the numbers.',
    again: true,
  },
  too_many: {
    title: 'Too many photos for now',
    body: 'Please wait before you try another one, or type the numbers.',
    again: false,
  },
  day_full: {
    title: 'No more photos today',
    body: 'Please type the numbers. You can try a photo again in a day.',
    again: false,
  },
  failed: {
    title: 'The photo could not be read this time',
    body: 'Try again, or type the numbers.',
    again: true,
  },
};

/** What happens to the photo outside Fixora: FD-14 statement 7 as amended on 2026-11-14. Draft for counsel. */
const PHOTO_NOTE =
  'An AI service reads the numbers from your photo. Fixora does not store the photo. The AI company may keep it for up to 30 days, and longer if its safety systems flag it.';

function waitText(ms: number): string {
  const minutes = Math.max(1, Math.ceil(ms / 60_000));
  return minutes === 1 ? '1 minute' : `${String(minutes)} minutes`;
}

function Picture({ picture }: { readonly picture: LabelPicture }) {
  // eslint-disable-next-line @next/next/no-img-element -- a picture held in memory; nothing to optimise
  return <img className="label-picture" src={picture.url} alt="The photo of your label" />;
}

function Found({
  name,
  found,
  typed,
}: {
  readonly name: string;
  readonly found: Suggestion | null | undefined;
  readonly typed: string | undefined;
}) {
  if (found === undefined) return null; // the form does not need it
  return (
    <div>
      <dt>{name}</dt>
      <dd>
        {found === null ? (
          'Not found on the photo'
        ) : (
          <>
            <code>{found.value}</code>
            {found.unsure ? (
              <span className="help">Not every character was clear. Look twice.</span>
            ) : null}
            {typed === undefined ? null : (
              <span className="help">
                {typed === found.value
                  ? 'The same as in your form.'
                  : `Your form keeps “${typed}”, which you typed. Clear that field to use this number.`}
              </span>
            )}
          </>
        )}
      </dd>
    </div>
  );
}

export interface LabelPhotoActions {
  readonly onTake: () => void;
  readonly onChoose: () => void;
  readonly onAllow: () => void;
  readonly onCancel: () => void;
  readonly onUse: () => void;
  readonly onAgain: () => void;
  readonly onType: () => void;
}

export function LabelPhotoView({
  phase,
  typed = {},
  nothingSaved = true,
  busy,
  headingRef,
  actions,
}: {
  readonly phase: LabelPhase;
  /** False once the form has tried to save: the panel then says nothing about it. */
  readonly nothingSaved?: boolean;
  /** Numbers the person typed: they stay, and the panel says so before "Use these numbers". */
  readonly typed?: Readonly<Partial<Record<LabelNumber, string | undefined>>>;
  readonly busy: boolean;
  /** What the focus goes to in this state. */
  readonly headingRef?: RefCallback<HTMLElement>;
  readonly actions: LabelPhotoActions;
}) {
  // the key makes other words another element: the focus then really moves, and a screen reader reads it
  const heading = (text: string) => (
    <h3 key={text} ref={headingRef} tabIndex={-1}>
      {text}
    </h3>
  );
  const button = (text: string, onClick: () => void, main = false): ReactNode => (
    <button
      type="button"
      className={main ? undefined : 'secondary'}
      onClick={onClick}
      disabled={busy}
    >
      {text}
    </button>
  );
  const type = button('Type the numbers instead', actions.onType);
  const another = button('Take another photo', actions.onTake);

  if (phase.kind === 'not_available') {
    return (
      <p
        ref={headingRef}
        tabIndex={-1}
        className="notice"
        data-testid="label-photo"
        data-phase={phase.kind}
      >
        Photos of labels cannot be read right now. Please type the numbers.
      </p>
    );
  }
  let content: ReactNode;
  switch (phase.kind) {
    case 'ready':
      content = (
        <>
          {heading('Let the label fill this in')}
          <p>
            Take a photo of the label with the model and serial number. Hold the phone straight in
            front of it, so that the label fills the picture.
          </p>
          <p>{PHOTO_NOTE} (Placeholder)</p>
          <p className="actions">
            {button('Take a photo of the label', actions.onTake, true)}
            {button('Choose a photo', actions.onChoose)}
          </p>
          <p className="help">Or type the numbers below.</p>
        </>
      );
      break;
    case 'consent':
      content = (
        <>
          {heading('May Fixora use your photos?')}
          <p>{PHOTO_NOTE}</p>
          <p>
            Your permission covers the photos and videos you add in this app, and you can take it
            back on the Privacy page. (Placeholder)
          </p>
          {phase.failed === true ? (
            <p role="alert">Your permission could not be saved or checked. Please try again.</p>
          ) : null}
          <p className="actions">
            {button('Allow photos', actions.onAllow, true)}
            {type}
          </p>
        </>
      );
      break;
    case 'reading':
      content = (
        <>
          {heading('Reading the label')}
          <div className="label-read">
            {phase.picture === undefined ? null : <Picture picture={phase.picture} />}
            <div>
              <p>This takes a few seconds.</p>
              <p className="actions">
                <button type="button" className="secondary" onClick={actions.onCancel}>
                  Cancel
                </button>
              </p>
            </div>
          </div>
        </>
      );
      break;
    case 'read': {
      const { found } = phase;
      const usable = (['model', 'serial'] as const).some(
        (name) => (found[name] ?? null) !== null && typed[name] === undefined,
      );
      content = (
        <>
          {heading('Check these numbers')}
          <div className="label-read">
            <Picture picture={phase.picture} />
            <div>
              <dl className="values">
                <Found name="Model number" found={phase.found.model} typed={typed.model} />
                <Found name="Serial number" found={phase.found.serial} typed={typed.serial} />
              </dl>
              <p>Compare every character with your photo. You can still change them.</p>
              <p className="actions">
                {usable ? button('Use these numbers', actions.onUse, true) : null}
                {another}
                {type}
              </p>
            </div>
          </div>
        </>
      );
      break;
    }
    case 'used':
      content = (
        <>
          {heading('Now in the form below')}
          <div className="label-read">
            <Picture picture={phase.picture} />
            <div>
              <p>
                {phase.unsure.length === 0
                  ? 'Compare them with your photo and correct them below.'
                  : `Look twice at the ${phase.unsure.join(' and the ')}: not every character was clear.`}
                {nothingSaved ? ' Nothing is saved yet.' : null}
              </p>
              <p className="actions">{another}</p>
            </div>
          </div>
        </>
      );
      break;
    case 'problem': {
      const { title, body, again } = PROBLEMS[phase.problem];
      content = (
        <>
          {heading(title)}
          <p>{body}</p>
          {phase.retryAfterMs === undefined ? null : (
            <p>You can try again in about {waitText(phase.retryAfterMs)}.</p>
          )}
          <p className="actions">
            {again && phase.picture !== undefined
              ? button('Try again', actions.onAgain, true)
              : null}
            {phase.problem === 'too_many' || phase.problem === 'day_full' ? null : another}
            {type}
          </p>
        </>
      );
    }
  }
  return (
    <section
      className="label-photo"
      aria-label="Photo of the label"
      data-testid="label-photo"
      data-phase={phase.kind}
    >
      {content}
    </section>
  );
}
