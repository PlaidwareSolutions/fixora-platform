/**
 * The inbox's refresh loop as plain code (FIX-TECH-002 D1), so it is unit-testable without a DOM:
 * one interval while started, one request at a time, and no answer is applied after `stop`.
 * `apply` receives every answer on its own; the caller replaces its state with it and never merges.
 */
export interface PollerOptions<T> {
  readonly intervalMs: number;
  /** Whether the page is visible; a hidden page does not poll on the interval. */
  readonly isVisible: () => boolean;
  readonly load: () => Promise<T>;
  readonly apply: (answer: T) => void;
  /** True while a request is in flight (drives the Refresh button). */
  readonly onBusy?: (busy: boolean) => void;
}

export interface Poller {
  /** Starts the interval and asks once now. Calling it again while started does nothing. */
  start(): void;
  /** Clears the interval; an answer still on its way is ignored. */
  stop(): void;
  /** Asks now (manual refresh, visibility, expiry instant); ignored while one is in flight or stopped. */
  refresh(): Promise<void>;
  readonly isLive: () => boolean;
}

export function createPoller<T>(options: PollerOptions<T>): Poller {
  let live = false;
  let inFlight = false;
  let timer: ReturnType<typeof setInterval> | undefined;
  // read through a function: `live` changes while a request is awaited, which narrowing cannot see
  const isLive = (): boolean => live;

  const refresh = async (): Promise<void> => {
    if (!live || inFlight) return;
    inFlight = true;
    options.onBusy?.(true);
    try {
      const answer = await options.load();
      if (isLive()) options.apply(answer);
    } finally {
      inFlight = false;
      if (isLive()) options.onBusy?.(false);
    }
  };

  return {
    start() {
      if (live) return;
      live = true;
      void refresh();
      timer = setInterval(() => {
        if (options.isVisible()) void refresh();
      }, options.intervalMs);
    },
    stop() {
      live = false;
      if (timer !== undefined) clearInterval(timer);
      timer = undefined;
    },
    refresh,
    isLive,
  };
}
