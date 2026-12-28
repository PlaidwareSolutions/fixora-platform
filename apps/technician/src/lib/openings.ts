/**
 * Numbers each opening of a step that reads before it can be used. The answer of an opening that was
 * closed, sent or opened again belongs to nothing on the screen and is ignored.
 */
export interface Openings {
  /** A new opening; the function says whether it is still the one on the screen. */
  open(): () => boolean;
  /** The step is gone: no answer still on its way is wanted. */
  close(): void;
}

export function createOpenings(): Openings {
  let latest = 0;
  return {
    open() {
      latest += 1;
      const mine = latest;
      return () => mine === latest;
    },
    close() {
      latest += 1;
    },
  };
}
