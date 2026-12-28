'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useRef, useState } from 'react';

import { deviceStorage } from '../../lib/pwa/start';
import { ROUTES } from '../../lib/routes';
import { tourOffer } from '../../lib/tour/tour-offer';
import { RowIcon, type RowIconName } from '../account/row-icon';
import { HousePicture } from '../house-picture';
import { Protected } from '../protected';
import { StepsBar } from '../steps-bar';

interface Step {
  /** Absent on the first step, which shows the house. */
  readonly icon?: RowIconName;
  readonly title: string;
  readonly text: string;
  /** A place the step speaks of. */
  readonly link?: { readonly href: string; readonly label: string };
}

/** The four steps: each says only what this app does today. */
export const TOUR_STEPS: readonly Step[] = Object.freeze([
  {
    title: 'Welcome to Fixora',
    text: 'Add your home, or start with a problem. Photos and a short video show what needs fixing.',
  },
  {
    icon: 'calendar',
    title: 'You choose the times',
    text: 'Say when you are free, and Fixora looks for a technician who can do the work. If the work has to change, nothing changes until you answer.',
  },
  {
    icon: 'homes',
    title: 'Your home passport',
    text: 'Keep your home and its equipment in one place, so the next repair starts with what is already known.',
    link: { href: ROUTES.property, label: 'Open your homes' },
  },
  {
    icon: 'bell',
    title: 'You always know where it stands',
    text: 'Updates about your services wait under the bell. You choose which ones you get.',
    link: { href: ROUTES.accountPreferences, label: 'Choose your updates' },
  },
]);

/** How far a finger travels sideways before it turns the page. */
const SWIPE = 56;

export function TourView({
  index,
  onStep,
  onLeave,
}: {
  readonly index: number;
  readonly onStep: (index: number) => void;
  readonly onLeave: () => void;
}) {
  const heading = useRef<HTMLHeadingElement>(null);
  const shown = useRef(index);
  const from = useRef<{ readonly x: number; readonly y: number } | undefined>(undefined);
  useEffect(() => {
    // a new step is read from its name; the first one is left to the page load
    if (shown.current !== index) heading.current?.focus();
    shown.current = index;
  }, [index]);
  const of = TOUR_STEPS.length;
  const step = TOUR_STEPS[index];
  if (step === undefined) return null;
  const last = index === of - 1;
  return (
    <section
      className="tour plain"
      aria-label="How Fixora works"
      data-testid="tour"
      data-step={index + 1}
      onTouchStart={({ touches }) => {
        const touch = touches[0];
        from.current =
          touch === undefined || touches.length > 1
            ? undefined
            : { x: touch.clientX, y: touch.clientY };
      }}
      onTouchEnd={({ changedTouches }) => {
        const touch = changedTouches[0];
        const start = from.current;
        from.current = undefined;
        if (touch === undefined || start === undefined) return;
        const across = touch.clientX - start.x;
        if (Math.abs(across) < SWIPE || Math.abs(across) < 2 * Math.abs(touch.clientY - start.y)) {
          return;
        }
        const next = across < 0 ? index + 1 : index - 1;
        if (next >= 0 && next < of) onStep(next);
      }}
    >
      <div className="tour-head">
        <p className="step-words">
          Step {index + 1} of {of}
        </p>
        <button type="button" className="secondary" onClick={onLeave}>
          Skip
        </button>
      </div>
      <StepsBar now={index + 1} of={of} />
      <div className="tour-picture" data-picture={step.icon ?? 'house'}>
        {step.icon === undefined ? <HousePicture /> : <RowIcon name={step.icon} />}
      </div>
      <h1 ref={heading} tabIndex={-1}>
        {step.title}
      </h1>
      <p className="lead">{step.text}</p>
      {step.link === undefined ? null : (
        <p>
          <Link href={step.link.href}>{step.link.label}</Link>
        </p>
      )}
      <p className="actions">
        {index === 0 ? null : (
          <button
            type="button"
            className="secondary"
            onClick={() => {
              onStep(index - 1);
            }}
          >
            Back
          </button>
        )}
        <button
          type="button"
          onClick={() => {
            if (last) onLeave();
            else onStep(index + 1);
          }}
        >
          {last ? 'Go to your home page' : 'Next'}
        </button>
      </p>
    </section>
  );
}

function Tour() {
  const router = useRouter();
  const [index, setIndex] = useState(0);
  useEffect(() => {
    // whoever opened the tour is not offered it again on this device; the Account page keeps it
    tourOffer.answer(deviceStorage());
  }, []);
  return (
    <TourView
      index={index}
      onStep={setIndex}
      onLeave={() => {
        router.push(ROUTES.home);
      }}
    />
  );
}

export function TourPage() {
  return (
    <Protected>
      <Tour />
    </Protected>
  );
}
