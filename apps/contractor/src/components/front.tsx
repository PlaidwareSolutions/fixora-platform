import type { ReactNode } from 'react';

import { WorkPicture } from './work-picture';

/** What the app is for, in the words of its own sections. */
const POINTS = [
  { icon: 'briefcase', title: 'Your jobs', note: 'How many, and how far along' },
  { icon: 'team', title: 'Your technicians', note: 'Who does the jobs, and who is ready' },
  { icon: 'shield', title: 'Your paperwork', note: 'Licences, certificates and insurance' },
] as const;

/**
 * The frame of the screens before sign-in: the task on one side, the picture and what the app is
 * for on the other. Presentation only.
 */
export function Front({
  children,
  points = true,
}: {
  readonly children: ReactNode;
  /** Off where the reader is not somebody who runs a company (an invited technician). */
  readonly points?: boolean;
}) {
  return (
    <div className="front">
      <div className="front-task">{children}</div>
      <div className="front-side">
        <WorkPicture />
        {points ? (
          <ul className="front-points">
            {POINTS.map((point) => (
              <li key={point.title}>
                <span className="icon-chip" data-icon={point.icon} aria-hidden="true" />
                <span className="tile-text">
                  <strong>{point.title}</strong>
                  <span className="tile-note">{point.note}</span>
                </span>
              </li>
            ))}
          </ul>
        ) : null}
      </div>
    </div>
  );
}
