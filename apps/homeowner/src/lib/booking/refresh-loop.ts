/**
 * The refresh timer of the request screen (FIX-HO-008 fix round, m2). A tick that finds the tab
 * hidden asks for nothing but still arms the next one, so a request opened in a background tab
 * keeps refreshing once the tab is seen again; coming back to the tab refreshes at once. The
 * timer functions are injected so the re-arm logic is unit-testable without a DOM.
 */
export interface RefreshLoopDeps {
  readonly delayMs: number;
  readonly isVisible: () => boolean;
  readonly refresh: () => void;
  readonly setTimer: (run: () => void, ms: number) => unknown;
  readonly clearTimer: (handle: unknown) => void;
}

export interface RefreshLoop {
  start(): void;
  stop(): void;
  /** Call on `visibilitychange`: a refresh now when the tab is visible. */
  onVisibilityChange(): void;
}

export function createRefreshLoop(deps: RefreshLoopDeps): RefreshLoop {
  let handle: unknown;
  const run = { live: false };
  const isLive = (): boolean => run.live;
  const arm = (): void => {
    if (handle !== undefined) deps.clearTimer(handle);
    handle = deps.setTimer(() => {
      handle = undefined;
      if (!run.live) return;
      if (deps.isVisible()) deps.refresh();
      // re-arm either way: a skipped tick must not end the polling
      if (isLive()) arm();
    }, deps.delayMs);
  };
  return {
    start() {
      run.live = true;
      arm();
    },
    stop() {
      run.live = false;
      if (handle !== undefined) deps.clearTimer(handle);
      handle = undefined;
    },
    onVisibilityChange() {
      if (!run.live || !deps.isVisible()) return;
      deps.refresh();
      arm();
    },
  };
}
