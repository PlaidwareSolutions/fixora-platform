'use client';

import { runCommand } from '@fixora/api-client';
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';

import { useServices } from '../../lib/app-context';
import { consentGranted } from '../../lib/capture/steps';
import { isExpiredAnswer, submitCommand } from '../../lib/commands';
import { type LabelPicture, labelPicture } from '../../lib/label-photo/picture';
import { type LabelNumber, labelOutcome } from '../../lib/label-photo/read';
import { useAlive } from '../../lib/onboarding-property/use-alive';
import { type LabelPhase, LabelPhotoView } from './label-photo-view';

/** What the person took over from the photo; a number it did not show is absent. */
export type LabelNumbers = Readonly<Partial<Record<LabelNumber, string>>>;
const NAMES: Readonly<Record<LabelNumber, string>> = {
  model: 'model number',
  serial: 'serial number',
};

/**
 * Reads the model and serial number from a photo of the label (FIX-HO-023). It fills nothing in by
 * itself and saves nothing: `onUse` is called from the person's press, and the form they are in saves.
 * What the person typed is theirs: it is never replaced, and an answer never takes the focus from it.
 * The photo is held here only while the panel is open. Renders nothing where the setting is off (D-1).
 */
export function LabelPhoto({
  propertyId,
  wanted,
  current,
  saved,
  nothingSaved,
  onUse,
  onType,
}: {
  readonly propertyId: string;
  /** The numbers the form has a field for. */
  readonly wanted: readonly LabelNumber[];
  /** What the form's fields hold now. */
  readonly current: LabelNumbers;
  /** Changes when the form has saved something: the numbers in it are no longer new. */
  readonly saved: string | number;
  /** False after any attempt to save, also a failed one: its reply may be what was lost. */
  readonly nothingSaved: boolean;
  readonly onUse: (numbers: LabelNumbers) => void;
  /** The person would rather type: the form puts them in its first number. */
  readonly onType: () => void;
}) {
  const { api, session, settings } = useServices();
  const offered = settings.labelPhoto;
  const alive = useAlive();
  // every request of this panel goes out for the person it was opened for (G-CMD-RETRY-PERSON-1)
  const [owner] = useState(() => session.bind());
  const [phase, setPhase] = useState<LabelPhase>({ kind: 'ready' });
  const [allowed, setAllowed] = useState(false);
  const [busy, setBusy] = useState(false);
  /** What an earlier photo put in the form: the next one may replace it, unlike typed text. */
  const [filled, setFilled] = useState<LabelNumbers>({});
  const [seen, setSeen] = useState(saved);
  const running = useRef<AbortController | undefined>(undefined);
  const camera = useRef<HTMLInputElement>(null);
  const library = useRef<HTMLInputElement>(null);
  const heading = useRef<HTMLElement>(null);
  /** Where the focus was when the state changed; undefined when nobody has to be told. */
  const moved = useRef<{ inside: boolean; seen: boolean } | undefined>(undefined);
  const panel = useRef<HTMLDivElement>(null);
  const live = useRef<HTMLParagraphElement>(null);

  const readConsent = useCallback(async (): Promise<boolean | undefined> => {
    const answer = await owner.withRenewal(
      () => api.call('getEffectiveConsent', {}),
      isExpiredAnswer,
    );
    return answer.ok ? consentGranted(answer.data.consents, 'media_capture') : undefined;
  }, [api, owner]);

  // asked when the panel opens, because a browser opens the camera only from the press itself
  useEffect(() => {
    if (!offered) return;
    void readConsent().then((granted) => {
      if (alive() && granted === true) setAllowed(true);
    });
  }, [offered, readConsent, alive]);
  // leaving the page ends a read that is still running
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

  if (saved !== seen) {
    setSeen(saved);
    if (phase.kind === 'used') setPhase({ kind: 'ready' });
  }
  // once the person has changed a value from a photo it is theirs, also when they put it back
  const kept = Object.entries(filled).filter(
    ([name, text]) => current[name as LabelNumber]?.trim() === text,
  );
  if (kept.length < Object.keys(filled).length) setFilled(Object.fromEntries(kept));
  if (!offered) return null;

  const show = (next: LabelPhase): void => {
    const at = document.activeElement;
    const box = at?.getBoundingClientRect();
    moved.current = {
      inside: panel.current?.contains(at) === true,
      seen: box !== undefined && box.bottom > 0 && box.top < window.innerHeight,
    };
    setPhase(next);
  };
  const open = (input: HTMLInputElement | null): void => {
    if (allowed) input?.click();
    else show({ kind: 'consent' });
  };

  const allow = async (): Promise<void> => {
    heading.current?.focus(); // the pressed button is off while this runs, which would lose the focus
    setBusy(true);
    // granted elsewhere since the panel opened, or its first read failed: nothing to record again
    let granted = await readConsent();
    if (granted === false && alive()) {
      const outcome = await submitCommand({
        session: owner,
        send: (intent) =>
          api.call('grantConsent', {
            params: { consentType: 'media_capture' },
            body: {},
            idempotencyKey: intent.idempotencyKey,
            correlationId: intent.correlationId,
          }),
      });
      granted = outcome.ok;
    }
    if (!alive()) return;
    setBusy(false);
    setAllowed(granted === true);
    show(granted === true ? { kind: 'ready' } : { kind: 'consent', failed: true });
  };

  const read = async (picture: LabelPicture, controller: AbortController): Promise<void> => {
    if (!navigator.onLine) {
      show({ kind: 'problem', problem: 'offline', picture });
      return;
    }
    show({ kind: 'reading', picture });
    // each press is one paid read: a new key, and never a second attempt by itself (D-8)
    const outcome = labelOutcome(
      await runCommand(
        (intent) =>
          owner.withRenewal(
            () =>
              api.call('readEquipmentLabel', {
                params: { propertyId },
                body: { purpose: 'HOMEOWNER_EQUIPMENT', photo_base64: picture.base64 },
                idempotencyKey: intent.idempotencyKey,
                correlationId: intent.correlationId,
                signal: controller.signal,
              }),
            isExpiredAnswer,
          ),
        { attempts: 1, stillCurrent: owner.current },
      ),
      wanted,
    );
    if (!alive() || controller.signal.aborted) return;
    switch (outcome.kind) {
      case 'read':
        show({ kind: 'read', picture, found: outcome.found });
        return;
      case 'problem':
        show({ ...outcome, picture });
        return;
      case 'consent':
        setAllowed(false);
        show({ kind: 'consent' });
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
    const controller = new AbortController();
    running.current?.abort();
    running.current = controller;
    show({ kind: 'reading' });
    const picture = await labelPicture(file);
    input.value = ''; // the same file may be chosen again, and the page holds no original
    if (!alive() || controller.signal.aborted) return;
    if (picture === undefined) show({ kind: 'problem', problem: 'refused_picture' });
    else await read(picture, controller);
  };

  const typed = (name: LabelNumber): string | undefined => {
    const text = current[name]?.trim() ?? '';
    return text === '' || text === filled[name] ? undefined : text;
  };
  const use = (): void => {
    if (phase.kind !== 'read') return;
    const { found, picture } = phase;
    const numbers: Partial<Record<LabelNumber, string>> = {};
    const unsure: string[] = [];
    for (const name of wanted) {
      const value = found[name];
      if (value === null || value === undefined || typed(name) !== undefined) continue;
      numbers[name] = value.value;
      if (value.unsure) unsure.push(NAMES[name]);
    }
    setFilled((before) => ({ ...before, ...numbers }));
    show({ kind: 'used', picture, unsure });
    onUse(numbers);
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
  // the form may have saved one of the numbers since the photo was read
  const shown: LabelPhase =
    phase.kind === 'read'
      ? { ...phase, found: Object.fromEntries(wanted.map((name) => [name, phase.found[name]])) }
      : phase;
  return (
    <>
      <div ref={panel}>
        {field(camera, 'label-camera', true)}
        {field(library, 'label-library', false)}
        <LabelPhotoView
          phase={shown}
          nothingSaved={nothingSaved}
          typed={{ model: typed('model'), serial: typed('serial') }}
          busy={busy}
          headingRef={(element) => {
            heading.current = element;
          }}
          actions={{
            onTake: () => {
              open(camera.current);
            },
            onChoose: () => {
              open(library.current);
            },
            onAllow: () => void allow(),
            onCancel: () => {
              running.current?.abort();
              show({ kind: 'ready' });
            },
            onUse: use,
            onAgain: () => {
              if (phase.kind !== 'problem' || phase.picture === undefined) return;
              const controller = new AbortController();
              running.current = controller;
              void read(phase.picture, controller);
            },
            onType: () => {
              setPhase({ kind: 'ready' });
              onType();
            },
          }}
        />
      </div>
      <p ref={live} role="status" className="unseen" data-testid="label-news" />
    </>
  );
}
