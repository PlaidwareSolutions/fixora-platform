import { randomUUID } from 'node:crypto';

import {
  BROWSER_SIGN_IN_ALERTS,
  type BrowserSignInApp,
  type BrowserSignInFailure,
  type BrowserSignInReport,
} from '@fixora/platform-auth';
import type { Database } from '@fixora/platform-database';
import { type Logger, type Telemetry, defineCounter } from '@fixora/platform-observability';
import { recordJobFailure, renewOpenJobFailure } from '@fixora/platform-outbox';

/**
 * G-PROD-006-4: the reports of failed browser sign-ins. Anybody can send one, so a report can open or
 * prolong a record on the list of failed jobs but never close one, and what it causes is bounded.
 *
 * - Every report counts, in memory: a flood of one kind cannot push another out. The keys are closed lists.
 * - Enough faults of one app within the window open its one record. A single fault moves the time of a
 *   record that is open, so a lasting fault with few people does not close, and opens nothing.
 * - Per app and `quietMs` this process makes at most one opening and one renewal, one at a time, and
 *   writes one log line per kind. A renewal never delays an opening.
 * - Statements run beside the answer and are never waited for. A restart starts the counts again, and
 *   each process counts for itself.
 */
export const BROWSER_SIGN_IN_LIMITS = Object.freeze({
  /** Demo values until the owner decides them with the other alert values (OD-W11-22). */
  faults: 3,
  windowMs: 60 * 60_000,
  quietMs: 10 * 60_000,
  /** After a statement that failed. */
  retryMs: 60_000,
});

export const BROWSER_SIGN_IN_REPORTS = defineCounter({
  name: 'auth.browser_sign_in.failures',
  unit: '1',
  description: 'Failed browser sign-in steps the apps reported, unverified, by app, step and kind.',
  labels: ['app', 'step', 'kind'],
});

const FAULTS: ReadonlySet<BrowserSignInFailure> = new Set(['unavailable', 'not_supported']);

/**
 * Being limited or refused can be one person's doing, and a passkey fails for reasons of the person's
 * own device. Those are counted and logged, and tell nothing about a record.
 */
const isFault = ({ step, kind }: BrowserSignInReport): boolean =>
  FAULTS.has(kind) && step !== 'passkey';

export interface BrowserSignInReportDependencies {
  readonly database: Database;
  readonly logger: Logger;
  readonly telemetry: Telemetry;
  readonly clock?: () => Date;
  /** A clock that never goes back, in milliseconds. */
  readonly now?: () => number;
}

/** Takes one report; returns at once and never throws. */
export type TakeBrowserSignInReport = (report: BrowserSignInReport) => void;

export function createBrowserSignInReports(
  deps: BrowserSignInReportDependencies,
): TakeBrowserSignInReport {
  const limits = BROWSER_SIGN_IN_LIMITS;
  const clock = deps.clock ?? (() => new Date());
  const now = deps.now ?? (() => performance.now());
  const failures = deps.telemetry.counter(BROWSER_SIGN_IN_REPORTS);

  const lines = new Map<string, { readonly at: number; readonly count: number }>();
  const apps = new Map<BrowserSignInApp, AppState>();

  function log({ app, kind }: BrowserSignInReport, at: number): void {
    const key = `${app}:${kind}`;
    const last = lines.get(key) ?? { at: -Infinity, count: 0 };
    const reports = last.count + 1;
    if (at - last.at < limits.quietMs) {
      lines.set(key, { at: last.at, count: reports });
      return;
    }
    lines.set(key, { at, count: 0 });
    deps.logger.warn('browser sign-ins are failing, as the apps report it', {
      app,
      failure: kind,
      reports,
    });
  }

  /** One statement about an app's record; `true` when it was made. Never rejects. */
  async function write(app: BrowserSignInApp, action: 'open' | 'renew'): Promise<boolean> {
    const { jobType, jobId, code } = BROWSER_SIGN_IN_ALERTS[app];
    try {
      const failedAt = clock();
      await deps.database.transaction(async (tx) => {
        if (action === 'renew') await renewOpenJobFailure(tx, { jobType, jobId, failedAt });
        else
          await recordJobFailure(tx, {
            jobType,
            jobId,
            entityType: null,
            entityId: null,
            code,
            attemptCount: 1,
            failedAt,
            // not the request's: a sender chooses that one, and it could be somebody else's
            correlationId: randomUUID(),
          });
      });
      return true;
    } catch {
      deps.logger.warn('the record of failing browser sign-ins was not updated', { app });
      return false;
    }
  }

  /** What the last faults ask for now, if anything. */
  function due(state: AppState, at: number): 'open' | 'renew' | undefined {
    const [first] = state.faults;
    const enough =
      first !== undefined && state.faults.length >= limits.faults && at - first <= limits.windowMs;
    if (enough && at >= state.openAfter) return 'open';
    return at >= state.renewAfter ? 'renew' : undefined;
  }

  function act(app: BrowserSignInApp, state: AppState): void {
    const at = now();
    const action = state.writing ? undefined : due(state, at);
    if (action === undefined) return;
    state.writing = true;
    state.owed = false;
    void write(app, action).then((made) => {
      const next = at + (made ? limits.quietMs : limits.retryMs);
      state.renewAfter = next;
      if (action === 'open') state.openAfter = next;
      state.writing = false;
      // a fault that came meanwhile may be the one that opens the record
      if (state.owed) act(app, state);
    });
  }

  return (report) => {
    try {
      const at = now();
      failures.add(1, { app: report.app, step: report.step, kind: report.kind });
      log(report, at);
      if (!isFault(report)) return;
      const state = apps.get(report.app) ?? newState();
      apps.set(report.app, state);
      state.faults = [...state.faults, at].slice(-limits.faults);
      state.owed = true;
      act(report.app, state);
    } catch {
      // a hint that cannot be taken is lost; the app has its answer either way
    }
  };
}

interface AppState {
  /** The times of the last faults, as many as open a record. */
  faults: readonly number[];
  openAfter: number;
  renewAfter: number;
  writing: boolean;
  /** A fault came since the last statement began. */
  owed: boolean;
}

const newState = (): AppState => ({
  faults: [],
  openAfter: -Infinity,
  renewAfter: -Infinity,
  writing: false,
  owed: false,
});
