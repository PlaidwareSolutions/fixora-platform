import { useContext, useEffect, useState } from 'react';

import { AppContext } from '../app-context';
import type { AbandonStage, UnsentHolder } from './abandonment';

/**
 * FIX-TECH-019 Part 2 D-4, D-5: the ONE shared `holdsUnsent` signal of a form screen (the tracker is
 * `abandonment.ts`). Every form screen calls it once with its route template and what it holds now.
 */

const NO_HOLDER: UnsentHolder = Object.freeze({
  set: () => undefined,
  release: () => undefined,
  attach: () => undefined,
  detach: () => undefined,
});

/** What a screen does with its signal. */
export interface UnsentSignal {
  /** Nothing is held until the person changes something (`revision` changes): call on "Forget it". */
  readonly release: () => void;
}

/**
 * The ONE shared signal of a form screen (D-4): `route` is the screen's route template, `stage` what
 * it holds now (its own pure `unsentStage`), `revision` the identity of its draft (D-5). Set after
 * every commit, so a departure sees what the screen showed. Outside the app's providers (the static
 * component tests render a form alone) the signal does nothing.
 */
export function useHoldsUnsent(
  route: string,
  stage: AbandonStage | undefined,
  revision?: unknown,
): UnsentSignal {
  const services = useContext(AppContext);
  const [holder] = useState<UnsentHolder>(() => services?.abandonment.holder(route) ?? NO_HOLDER);
  useEffect(() => {
    holder.attach();
    return () => {
      holder.detach();
    };
  }, [holder]);
  // every commit: a release binds to the revision of the commit that follows it
  useEffect(() => {
    holder.set(stage, revision);
  });
  const [signal] = useState<UnsentSignal>(() =>
    Object.freeze({
      release: () => {
        holder.release();
      },
    }),
  );
  return signal;
}
