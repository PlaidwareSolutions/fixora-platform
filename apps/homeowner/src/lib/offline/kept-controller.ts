import type { DataState } from '../property-dashboard/revalidating-load';
import type { SessionController, SignInProvider } from '@fixora/auth-client';

import { type KeptKind, type KeptPage, type KeptReads, ownerTag } from './kept-reads';
import { forgetsKept, freshAnswer } from './kept-state';

/**
 * The decisions of a screen's kept read (FIX-HO-019 plan D-5, D-6; review M-1), free of React so
 * each rule is tested: `use-kept-read.ts` only calls these and stores what they return.
 */
export interface KeptDeps {
  readonly kept: Pick<KeptReads, 'read' | 'keep' | 'forget' | 'retain'>;
  /**
   * True while the person the screen was mounted for is still the one signed in on this tab and
   * the session says `signed_in` (review m-2: checked before and after every read and write).
   */
  readonly current: () => boolean;
  /** The owner tag of the person signed in now; undefined when unknown (nothing kept or shown). */
  readonly owner: () => Promise<string | undefined>;
}

/**
 * The dependencies of one mounted screen (D-15; review m-c): bound to the person signed in when the
 * screen mounted, and current only while that person still holds the tab AND the session says
 * `signed_in` (an expired or ended session reads and writes nothing).
 */
export function keptDeps(
  kept: KeptDeps['kept'],
  session: Pick<SessionController, 'bind' | 'getState'>,
  provider: Pick<SignInProvider, 'subject'>,
): KeptDeps {
  const bound = session.bind();
  return {
    kept,
    current: () => bound.current() && session.getState().status === 'signed_in',
    owner: () => {
      let subject: string | undefined;
      try {
        subject = provider.subject?.();
      } catch {
        subject = undefined;
      }
      return ownerTag(subject);
    },
  };
}

/** The kept copy of this home for the person signed in now, or undefined (D-6). */
export async function loadKept(
  deps: KeptDeps,
  kind: KeptKind,
  propertyId: string,
): Promise<KeptPage | undefined> {
  if (!deps.current()) return undefined;
  const owner = await deps.owner();
  if (owner === undefined || !deps.current()) return undefined;
  const page = await deps.kept.read(kind, propertyId, owner);
  // a person change (or a sign-out) while the store answered: nothing of it is shown
  return deps.current() ? page : undefined;
}

export type Settled =
  /** A fresh server answer: written (when it builds a page of this home); the page to hold. */
  | { readonly kind: 'answered'; readonly page: KeptPage | undefined }
  /** A 403 or 404: the home's copies are forgotten and nothing is held. */
  | { readonly kind: 'forgotten' }
  | { readonly kind: 'none' };

/** What a load state does to the kept copy (D-4, D-5). */
export async function settleKept<T>(
  deps: KeptDeps,
  state: DataState<T>,
  propertyId: string,
  build: (data: T, at: number) => KeptPage | undefined,
  now: number,
): Promise<Settled> {
  if (freshAnswer(state)) {
    const built = build(state.data, now);
    const page = built?.propertyId === propertyId ? built : undefined;
    if (page !== undefined && deps.current()) {
      const owner = await deps.owner();
      if (owner !== undefined) await deps.kept.keep(page, owner, deps.current);
    }
    return { kind: 'answered', page: deps.current() ? page : undefined };
  }
  if (state.phase === 'error' && forgetsKept(state.state)) {
    await deps.kept.forget(propertyId);
    return { kind: 'forgotten' };
  }
  return { kind: 'none' };
}

/** The server's list of the person's homes: every other home's copies are forgotten (D-4). */
export async function retainListed(
  deps: Pick<KeptDeps, 'kept'>,
  state: DataState<{ readonly properties: readonly { readonly property_id: string }[] }>,
): Promise<boolean> {
  if (!freshAnswer(state)) return false;
  await deps.kept.retain(state.data.properties.map((property) => property.property_id));
  return true;
}
