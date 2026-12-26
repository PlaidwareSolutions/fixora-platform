'use client';

import Link from 'next/link';
import { useId } from 'react';

/**
 * One way into a section: its picture, its name and one line about it, as one link. The link's name
 * is the title alone; the line describes it.
 */
export function Tile({
  href,
  icon,
  title,
  note,
}: {
  readonly href: string;
  readonly icon: string;
  readonly title: string;
  readonly note: string;
}) {
  const id = useId();
  return (
    <Link
      className="tile"
      href={href}
      aria-labelledby={`${id}-title`}
      aria-describedby={`${id}-note`}
    >
      <span className="icon-chip" data-icon={icon} aria-hidden="true" />
      <span className="tile-text">
        <span id={`${id}-title`}>{title}</span>
        <span className="tile-note" id={`${id}-note`}>
          {note}
        </span>
      </span>
    </Link>
  );
}
