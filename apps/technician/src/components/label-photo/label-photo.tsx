'use client';

import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';

import { isOnline, watchConnection } from '../../lib/connectivity';
import { type LabelPicture, labelPicture } from '../../lib/label-photo/picture';
import {
  type LabelField,
  type LabelTexts,
  type ReadLabel,
  LABEL_FIELDS,
  fillFrom,
} from '../../lib/label-photo/read';
import { type LabelPhase, LabelPhotoView } from './label-photo-view';

/** The ids of the form's fields, to find the one the person is in and to lead them to typing. */
const FIELD_IDS: Readonly<Record<LabelField, string>> = Object.freeze({
  manufacturer: 'part-manufacturer',
  modelNumber: 'part-model',
  serialNumber: 'part-serial',
});

/**
 * Fills Maker, Model number and Serial number of the part form from a photo of the label
 * (FIX-TECH-023). It records nothing: the form's own button does. Text the technician typed or
 * corrected is never replaced. The photo is held here only, while the form is open; when the form goes
 * (a record, a new read of the parts, another person), a read still running ends and its answer is not
 * used. Renders nothing where `read` is not given (D-1).
 */
export function LabelPhoto({
  read,
  current,
  onFill,
}: {
  readonly read: ReadLabel | undefined;
  readonly current: LabelTexts;
  readonly onFill: (values: Partial<Record<LabelField, string>>) => void;
}) {
  const [phase, setPhase] = useState<LabelPhase>({ kind: 'ready' });
  const online = useSyncExternalStore(watchConnection, isOnline, () => true);
  const running = useRef<AbortController | undefined>(undefined);
  /** What a photo put in the form and nobody has changed since: a later photo may replace it, unlike typed text. */
  const byPhoto = useRef<Partial<Record<LabelField, string>>>({});
  /** The form as it is when an answer arrives, not as it was at the press. */
  const form = useRef({ current, onFill });
  const camera = useRef<HTMLInputElement>(null);
  const library = useRef<HTMLInputElement>(null);
  const heading = useRef<HTMLElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const live = useRef<HTMLParagraphElement>(null);
  /** Where the focus was when the state changed; undefined when nobody has to be told. */
  const moved = useRef<{ inside: boolean; seen: boolean } | undefined>(undefined);

  useEffect(() => {
    form.current = { current, onFill };
    // once the person has changed a value from a photo it is theirs, also when they put it back
    byPhoto.current = Object.fromEntries(
      Object.entries(byPhoto.current).filter(
        ([name, text]) => current[name as LabelField] === text,
      ),
    );
  });
  useEffect(() => () => running.current?.abort(), []);
  // A new state has a new heading. The focus goes there only from inside the panel (its button or the old
  // heading is gone), and the page scrolls only when what had the focus was on the screen. A person who has gone
  // on, to a field or by tapping the page, stays where they are and the change is announced instead. It is done
  // before the new state is painted: later, it would pull the focus out of a field tapped in the meantime
  useLayoutEffect(() => {
    const from = moved.current;
    moved.current = undefined;
    const title = heading.current;
    if (from === undefined || title === null) return;
    const at = document.activeElement;
    // between the change and now the person may have gone on to a field
    const goneOn = at !== null && at !== document.body && panel.current?.contains(at) !== true;
    const follow = from.inside && !goneOn;
    if (follow) title.focus({ preventScroll: !from.seen });
    if (live.current !== null)
      live.current.textContent = follow ? '' : `Photo of the label: ${title.textContent}`;
  }, [phase]);

  if (read === undefined) return null;

  const show = (next: LabelPhase): void => {
    const at = document.activeElement;
    const box = at?.getBoundingClientRect();
    moved.current = {
      inside: panel.current?.contains(at) === true,
      seen: box !== undefined && box.bottom > 0 && box.top < window.innerHeight,
    };
    setPhase(next);
  };
  const fill = (found: Extract<LabelPhase, { kind: 'read' }>['found']): void => {
    const at = document.activeElement?.id;
    const busyField = LABEL_FIELDS.find((field) => FIELD_IDS[field] === at);
    const values = fillFrom(found, form.current.current, byPhoto.current, busyField);
    if (Object.keys(values).length === 0) return;
    byPhoto.current = { ...byPhoto.current, ...values };
    form.current.onFill(values);
  };
  /** A new read ends the one before it. */
  const begin = (): AbortController => {
    running.current?.abort();
    running.current = new AbortController();
    return running.current;
  };

  const send = async (picture: LabelPicture, controller: AbortController): Promise<void> => {
    if (!isOnline()) {
      show({ kind: 'problem', problem: 'offline', picture });
      return;
    }
    show({ kind: 'reading', picture });
    const outcome = await read(picture.base64, controller.signal);
    if (controller.signal.aborted) return;
    switch (outcome.kind) {
      case 'read':
        fill(outcome.found);
        show({ kind: 'read', picture, found: outcome.found });
        return;
      case 'problem':
        show({ ...outcome, picture });
        return;
      case 'not_available':
        show({ kind: 'not_available' });
        return;
      case 'cancelled':
        show({ kind: 'ready' });
    }
  };

  const picked = async (input: HTMLInputElement): Promise<void> => {
    const file = input.files?.[0];
    if (file === undefined) return;
    const controller = begin();
    show({ kind: 'reading' });
    const picture = await labelPicture(file);
    input.value = ''; // the same file may be chosen again, and the page holds no original
    if (controller.signal.aborted) return;
    if (picture === undefined) show({ kind: 'problem', problem: 'refused_picture' });
    else await send(picture, controller);
  };

  const field = (ref: typeof camera, testId: string, capture: boolean) => (
    <input
      ref={ref}
      type="file"
      accept="image/*"
      hidden
      data-testid={testId}
      {...(capture ? { capture: 'environment' as const } : {})}
      onChange={(event) => void picked(event.currentTarget)}
    />
  );
  return (
    <>
      <div ref={panel}>
        {field(camera, 'label-camera', true)}
        {field(library, 'label-library', false)}
        <LabelPhotoView
          phase={phase}
          current={current}
          online={online}
          headingRef={(element) => {
            heading.current = element;
          }}
          actions={{
            onTake: () => camera.current?.click(),
            onChoose: () => library.current?.click(),
            onCancel: () => {
              running.current?.abort();
              show({ kind: 'ready' });
            },
            onFillEmpty: () => {
              if (phase.kind !== 'read') return;
              fill(phase.found);
              heading.current?.focus(); // the pressed button goes away
            },
            onAgain: () => {
              if (phase.kind === 'problem' && phase.picture !== undefined)
                void send(phase.picture, begin());
            },
            onType: () => {
              setPhase({ kind: 'ready' });
              const next =
                LABEL_FIELDS.find((name) => current[name].trim() === '') ?? 'manufacturer';
              document.getElementById(FIELD_IDS[next])?.focus();
            },
          }}
        />
      </div>
      <p ref={live} role="status" className="label-news" data-testid="label-news" />
    </>
  );
}
