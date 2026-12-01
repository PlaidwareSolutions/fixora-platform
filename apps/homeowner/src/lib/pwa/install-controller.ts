import {
  INSTALL_FLAGS,
  type InstallFlags,
  type Rejection,
  type StorageLike,
  readVersioned,
  writeVersioned,
} from './local-state';

/**
 * The install offer (FIX-HO-018 D8; OD-W7-20 option A, lead-adopted 2026-11-23): offered after a
 * completed first task, never at first launch, never during a critical workflow, and not again on
 * this device once dismissed (OD-HO-018-01 placeholder). Where the browser offers its own install
 * prompt (Chromium on Android and desktop) the offer's button opens it; on iPhone and iPad, where
 * no browser has a prompt, the offer is the plain "Share, then Add to Home Screen" instructions;
 * elsewhere nothing is offered. Pure over injected browser objects.
 *
 * A first task is one the SERVER confirmed: the property was created, the diagnosis was sent, or the
 * service request was sent. The app reports each as a funnel event after the server's answer
 * (`FIRST_TASK_EVENTS` in `reporting.ts`), and `observeFirstTask` (`critical.ts`) tells the offer.
 * The first-task flag belongs to the person signed in: it is cleared whenever the device is signed
 * out (`signedOut`), so the next person on a shared device is never offered the install at their
 * first launch; the "Not now" dismissal stays with the device (review m11).
 */

export type InstallPlatform = 'ios' | 'other';

/** The browser's deferred install prompt (`beforeinstallprompt`, Chromium only). */
export interface DeferredPrompt {
  preventDefault(): void;
  prompt(): Promise<unknown>;
  readonly userChoice: Promise<{ readonly outcome: string }>;
}

export interface InstallSnapshot {
  readonly firstTask: boolean;
  readonly dismissed: boolean;
  readonly standalone: boolean;
  readonly installed: boolean;
  readonly platform: InstallPlatform;
  readonly promptAvailable: boolean;
  readonly held: boolean;
}

export type InstallReport = (
  kind: 'funnel' | 'error',
  name:
    | 'pwa_install_prompt_shown'
    | 'pwa_install_prompt_accepted'
    | 'pwa_install_prompt_dismissed'
    | 'pwa_install_prompt_failed'
    | 'local_state_rejected',
  code?: string,
) => void;

export interface InstallController {
  start(environment: {
    readonly storage: StorageLike | undefined;
    readonly standalone: boolean;
    readonly platform: InstallPlatform;
  }): void;
  getSnapshot(): InstallSnapshot;
  subscribe(listener: () => void): () => void;
  /** `beforeinstallprompt`: the browser's own prompt is kept for the person's tap. */
  promptAvailable(prompt: DeferredPrompt): void;
  /** `appinstalled`. */
  installed(): void;
  /** One of `FIRST_TASK_EVENTS` was reported. */
  firstTaskCompleted(): void;
  /** The device is signed out: the first-task flag is the signed-in person's and is cleared. */
  signedOut(): void;
  setHeld(held: boolean): void;
  /** The offer is on screen (reported once per page load). */
  shown(kind: InstallOffer): void;
  /** The offer's "Install" button: opens the browser's prompt. */
  accept(): Promise<void>;
  /** "Not now". */
  dismiss(): void;
}

export type InstallOffer = 'none' | 'prompt' | 'ios_instructions';

export function installOfferFor(snapshot: InstallSnapshot): InstallOffer {
  if (snapshot.standalone || snapshot.installed || snapshot.held) return 'none';
  if (!snapshot.firstTask || snapshot.dismissed) return 'none';
  if (snapshot.promptAvailable) return 'prompt';
  if (snapshot.platform === 'ios') return 'ios_instructions';
  return 'none';
}

/** iPhone, iPod and iPad (an iPad reports a Mac user agent with touch points). */
export function detectPlatform(userAgent: string, maxTouchPoints: number): InstallPlatform {
  if (/\b(iPhone|iPad|iPod)\b/.test(userAgent)) return 'ios';
  if (/\bMacintosh\b/.test(userAgent) && maxTouchPoints > 1) return 'ios';
  return 'other';
}

const INITIAL: InstallSnapshot = Object.freeze({
  firstTask: false,
  dismissed: false,
  standalone: false,
  installed: false,
  platform: 'other',
  promptAvailable: false,
  held: false,
});

export function createInstallController(options: {
  readonly report: InstallReport;
}): InstallController {
  let snapshot = INITIAL;
  let storage: StorageLike | undefined;
  let deferred: DeferredPrompt | undefined;
  let reportedShown = false;
  const listeners = new Set<() => void>();

  const report: InstallReport = (kind, name, code) => {
    try {
      options.report(kind, name, code);
    } catch {
      // reporting never breaks the offer
    }
  };
  const set = (change: Partial<InstallSnapshot>): void => {
    snapshot = Object.freeze({ ...snapshot, ...change });
    for (const listener of [...listeners]) listener();
  };
  const persist = (): void => {
    const flags: InstallFlags = { firstTask: snapshot.firstTask, dismissed: snapshot.dismissed };
    writeVersioned(storage, INSTALL_FLAGS, flags);
  };

  const controller: InstallController = {
    start(environment) {
      storage = environment.storage;
      const flags = readVersioned(storage, INSTALL_FLAGS, (reason: Rejection) => {
        report('error', 'local_state_rejected', reason);
      });
      set({
        firstTask: flags?.firstTask ?? false,
        dismissed: flags?.dismissed ?? false,
        standalone: environment.standalone,
        platform: environment.platform,
      });
    },
    getSnapshot: () => snapshot,
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    promptAvailable(prompt) {
      prompt.preventDefault();
      deferred = prompt;
      set({ promptAvailable: true });
    },
    installed() {
      deferred = undefined;
      set({ installed: true, promptAvailable: false });
    },
    firstTaskCompleted() {
      if (snapshot.firstTask) return;
      set({ firstTask: true });
      persist();
    },
    signedOut() {
      if (!snapshot.firstTask) return;
      set({ firstTask: false });
      persist();
    },
    setHeld(held) {
      if (held !== snapshot.held) set({ held });
    },
    shown(kind) {
      if (kind === 'none' || reportedShown) return;
      reportedShown = true;
      report('funnel', 'pwa_install_prompt_shown', kind);
    },
    async accept() {
      const prompt = deferred;
      if (prompt === undefined) return;
      deferred = undefined;
      set({ promptAvailable: false });
      try {
        await prompt.prompt();
        const choice = await prompt.userChoice;
        if (choice.outcome === 'accepted') {
          report('funnel', 'pwa_install_prompt_accepted');
          set({ installed: true });
        } else {
          report('funnel', 'pwa_install_prompt_dismissed', 'browser_prompt');
          set({ dismissed: true });
          persist();
        }
      } catch {
        report('error', 'pwa_install_prompt_failed', 'prompt_failed');
      }
    },
    dismiss() {
      report('funnel', 'pwa_install_prompt_dismissed', 'offer');
      set({ dismissed: true });
      persist();
    },
  };
  return Object.freeze(controller);
}
