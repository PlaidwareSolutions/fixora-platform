const DEFAULT_START = '2026-01-01T00:00:00.000Z';

function toEpochMillis(instant: Date | string | number): number {
  const millis =
    instant instanceof Date
      ? instant.getTime()
      : typeof instant === 'number'
        ? instant
        : Date.parse(instant);
  if (!Number.isFinite(millis)) {
    throw new RangeError(`FakeClock received an invalid instant: ${String(instant)}`);
  }
  return millis;
}

/**
 * Deterministic clock for tests. Time only moves when a test moves it, so time-dependent code can
 * be asserted exactly instead of with tolerances.
 */
export class FakeClock {
  #current: number;

  constructor(start: Date | string | number = DEFAULT_START) {
    this.#current = toEpochMillis(start);
  }

  now(): Date {
    return new Date(this.#current);
  }

  nowIso(): string {
    return this.now().toISOString();
  }

  epochMillis(): number {
    return this.#current;
  }

  advance(milliseconds: number): void {
    if (!Number.isFinite(milliseconds) || milliseconds < 0) {
      throw new RangeError(
        `FakeClock can only advance by a finite, non-negative duration; got ${String(milliseconds)}`,
      );
    }
    this.#current += milliseconds;
  }

  set(instant: Date | string | number): void {
    this.#current = toEpochMillis(instant);
  }
}
