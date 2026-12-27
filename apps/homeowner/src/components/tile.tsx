'use client';

import Link from 'next/link';
import { useId } from 'react';

/**
 * One way on: its picture, its name and, where there is one, a line about it. Only the name is the
 * link, so what is seen is what is announced; the line describes it, and the link covers the card.
 */
export function Tile({
  href,
  icon,
  title,
  note,
  testId,
}: {
  readonly href: string;
  readonly icon: string;
  readonly title: string;
  readonly note?: string;
  readonly testId?: string;
}) {
  const id = useId();
  return (
    <div className="tile">
      <span className="icon-chip" data-icon={icon} aria-hidden="true" />
      <div className="tile-text">
        <Link
          href={href}
          data-testid={testId}
          aria-describedby={note === undefined ? undefined : id}
        >
          {title}
        </Link>
        {note === undefined ? null : (
          <span className="tile-note" id={id}>
            {note}
          </span>
        )}
      </div>
    </div>
  );
}
