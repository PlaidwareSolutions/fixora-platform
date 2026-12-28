import {
  type Rejection,
  type StorageLike,
  type VersionedRecord,
  readVersioned,
  writeVersioned,
} from '../pwa/local-state';

/**
 * Whether the home page offers the short tour. It is offered until it was opened or refused once on
 * this device. Nothing is offered before the device has answered, so no card appears and vanishes; a
 * device that keeps nothing is offered it again on its next page load.
 */
export const TOUR_FLAG: VersionedRecord<{ readonly answered: true }> = Object.freeze({
  key: 'fixora.homeowner.tour',
  version: 1,
  parse: (raw: Readonly<Record<string, unknown>>) =>
    raw.answered === true ? { answered: true as const } : undefined,
});

export function createTourOffer() {
  let storage: StorageLike | undefined;
  let answered = false;
  let offered = false;
  const listeners = new Set<() => void>();
  const set = (value: boolean): void => {
    if (value === offered) return;
    offered = value;
    listeners.forEach((listener) => {
      listener();
    });
  };
  return Object.freeze({
    /** Reads the device's answer; in an effect, never while rendering. */
    start(device: StorageLike | undefined, onReject: (reason: Rejection) => void): void {
      storage = device;
      answered ||= readVersioned(storage, TOUR_FLAG, onReject) !== undefined;
      set(!answered);
    },
    /** The tour was opened or refused. */
    answer(device: StorageLike | undefined = storage): void {
      answered = true;
      writeVersioned(device, TOUR_FLAG, { answered: true });
      set(false);
    },
    isOffered: (): boolean => offered,
    subscribe(listener: () => void): () => void {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  });
}

/** One per page load, as the device it speaks for. */
export const tourOffer = createTourOffer();
