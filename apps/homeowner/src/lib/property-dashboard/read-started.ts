/** A read a person asked for: `answered` settles once it ended, however it ended. */
export interface ReadStarted {
  readonly answered: Promise<void>;
}

/** The read a retry started, when it says so. */
export function readOf(value: unknown): ReadStarted | undefined {
  return typeof value === 'object' && value !== null && 'answered' in value
    ? (value as ReadStarted)
    : undefined;
}

/** Several reads as one: answered when all of them are. */
export function allReads(values: readonly unknown[]): ReadStarted {
  return {
    answered: Promise.all(values.map((value) => readOf(value)?.answered ?? Promise.resolve())).then(
      () => undefined,
    ),
  };
}
