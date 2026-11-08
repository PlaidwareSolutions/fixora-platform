/**
 * The port to the background-check provider (OD-W3-04: no vendor chosen; FIX-SUP-002 decision D16).
 * The outcome recorded comes from the port, never from the caller. The production adapter
 * (`refusingBackgroundCheckPort`) refuses; a fake is for tests. No provider SDK is named here.
 */
export interface BackgroundCheckReading {
  /** A closed outcome code of the provider's vocabulary (opaque here: OD-W3-04). */
  readonly outcomeCode: string;
  readonly occurredAt: Date;
}

export interface BackgroundCheckPort {
  readOutcome(request: {
    readonly providerKey: string;
    readonly providerReference: string;
  }): Promise<BackgroundCheckReading>;
}

/** The composition default while no vendor is chosen: every read rejects, so nothing is recorded. */
export const refusingBackgroundCheckPort: BackgroundCheckPort = Object.freeze({
  readOutcome(): Promise<BackgroundCheckReading> {
    return Promise.reject(new Error('no background-check provider is composed (OD-W3-04)'));
  },
});

/** A test fake: answers from a table keyed by `providerKey/providerReference`, rejects otherwise. */
export function createFakeBackgroundCheckPort(
  table: Readonly<Record<string, BackgroundCheckReading>>,
): BackgroundCheckPort {
  return Object.freeze({
    readOutcome(request: {
      readonly providerKey: string;
      readonly providerReference: string;
    }): Promise<BackgroundCheckReading> {
      const found = table[`${request.providerKey}/${request.providerReference}`];
      return found === undefined
        ? Promise.reject(new Error('the fake provider knows no such reference'))
        : Promise.resolve(found);
    },
  });
}
