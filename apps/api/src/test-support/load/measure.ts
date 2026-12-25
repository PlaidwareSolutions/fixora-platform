/**
 * What a load run measures (FIX-PROD-003 Part 1, plan D-3): the time of each step, whether it failed,
 * and the outbox as it is sampled during the run. It holds no limit and passes no judgement
 * (OD-W11-17: a measurement, not a target).
 */

/** OD-W11-10 is open: every record says so, whatever volume was asked for. */
export const VOLUME_LABEL = 'engineering test load, not the pilot volume';

export interface OperationSummary {
  readonly count: number;
  readonly errors: number;
  readonly p50_ms: number;
  readonly p95_ms: number;
  readonly max_ms: number;
}

/** The nearest-rank percentile of `values` (`share` from 0 to 1); `NaN` of nothing is refused. */
export function percentile(values: readonly number[], share: number): number {
  if (values.length === 0) throw new TypeError('percentile: no values');
  if (!(share > 0 && share <= 1)) throw new TypeError('percentile: share must be above 0, up to 1');
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.ceil(share * sorted.length) - 1] ?? Number.NaN;
}

const rounded = (value: number): number => Math.round(value * 10) / 10;

interface Series {
  readonly ms: number[];
  errors: number;
}

export interface LoadRecorder {
  /** Runs `work`, records how long it took under `journey` and `operation`, and rethrows its failure. */
  time<T>(journey: string, operation: string, work: () => Promise<T>): Promise<T>;
  summary(): Readonly<Record<string, Readonly<Record<string, OperationSummary>>>>;
}

export function createLoadRecorder(now: () => number = () => performance.now()): LoadRecorder {
  const journeys = new Map<string, Map<string, Series>>();
  const series = (journey: string, operation: string): Series => {
    const operations = journeys.get(journey) ?? new Map<string, Series>();
    journeys.set(journey, operations);
    const found = operations.get(operation) ?? { ms: [], errors: 0 };
    operations.set(operation, found);
    return found;
  };
  return {
    async time(journey, operation, work) {
      const started = now();
      const into = series(journey, operation);
      try {
        return await work();
      } catch (error) {
        into.errors += 1;
        throw error;
      } finally {
        into.ms.push(now() - started);
      }
    },
    summary() {
      return Object.fromEntries(
        [...journeys].map(([journey, operations]) => [
          journey,
          Object.fromEntries(
            [...operations].map(([operation, { ms, errors }]) => [
              operation,
              {
                count: ms.length,
                errors,
                p50_ms: rounded(percentile(ms, 0.5)),
                p95_ms: rounded(percentile(ms, 0.95)),
                max_ms: rounded(percentile(ms, 1)),
              },
            ]),
          ),
        ]),
      );
    },
  };
}

export interface RunOutcome {
  readonly completed: number;
  /** The first line of each failure: a step name and an error code, never a body. */
  readonly failures: readonly string[];
}

/** Runs `iterations` of `work`, at most `concurrency` at once; one failed run does not stop the rest. */
export async function runIterations(
  volume: { readonly iterations: number; readonly concurrency: number },
  work: (iteration: number) => Promise<void>,
): Promise<RunOutcome> {
  let next = 0;
  let completed = 0;
  const failures: string[] = [];
  const lane = async (): Promise<void> => {
    while (next < volume.iterations) {
      const iteration = next;
      next += 1;
      try {
        await work(iteration);
        completed += 1;
      } catch (error) {
        failures.push(error instanceof Error ? (error.message.split('\n')[0] ?? '') : 'unknown');
      }
    }
  };
  await Promise.all(Array.from({ length: volume.concurrency }, lane));
  return { completed, failures };
}
