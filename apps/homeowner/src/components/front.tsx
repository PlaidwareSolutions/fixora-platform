import type { ReactNode } from 'react';

import { HousePicture } from './house-picture';

/** The frame of a page before signing in: the house with a few words, and beside it one card. */
export function Front({
  words,
  children,
}: {
  readonly words: string;
  readonly children: ReactNode;
}) {
  return (
    <div className="front-split">
      <div className="hero front-hero">
        <p className="front-words">{words}</p>
        <HousePicture />
      </div>
      <div className="front-card">{children}</div>
    </div>
  );
}

/** A line under a form that leads to another page. */
export function FrontFoot({ children }: { readonly children: ReactNode }) {
  return <div className="front-foot">{children}</div>;
}
