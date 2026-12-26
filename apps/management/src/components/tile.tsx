'use client';

import Link from 'next/link';
import { useId } from 'react';

/**
 * One way into a section: its picture, its name and one line about it. Only the name is the link, so
 * what is seen is what is announced; the line describes it, and the link's area covers the card.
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
    <div className="tile">
      <span className="icon-chip" data-icon={icon} aria-hidden="true" />
      <div className="tile-text">
        <Link href={href} aria-describedby={id}>
          {title}
        </Link>
        <span className="tile-note" id={id}>
          {note}
        </span>
      </div>
    </div>
  );
}
