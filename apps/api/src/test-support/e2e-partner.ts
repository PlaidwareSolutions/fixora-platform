import {
  type EcosystemApplication,
  composeEcosystemApplication,
  createEcosystemWorker,
} from '@fixora/domain-ecosystem/application';
import { SecretValue } from '@fixora/platform-config';
import type { Database } from '@fixora/platform-database';
import type { EventConsumer } from '@fixora/platform-idempotency';
import { createKeyring } from '@fixora/platform-integrations';
import {
  type ScriptedPartner,
  answer,
  createScriptedPartner,
} from '@fixora/platform-integrations/scripted';
import { type Logger, NOOP_TELEMETRY } from '@fixora/platform-observability';
import type { Outbox } from '@fixora/platform-outbox';
import { createScheduler } from '@fixora/platform-scheduler';

/**
 * The partner of the E2E composition (FIX-VS-012 Part 2a): the scripted partner of
 * `@fixora/platform-integrations/scripted` (OD-W10-03 A), which a spec puts up or down through the
 * control server, and the Ecosystem half of `fixora-worker` over it: its real consumers and its six
 * jobs on a real scheduler of their own, as the worker composes them. Nothing here is called by hand:
 * once the lane is on, every attempt is the schedule's. Off by default, so no earlier spec changes.
 *
 * Two things differ from the worker, both timings: the jobs come round every few hundred
 * milliseconds, and the waits between attempts are as short. No partner is reached: there is no
 * network, no real host and no real secret.
 */
export const E2E_PARTNER = 'e2e-scripted';
/** The one variable name a spec may reference; its value is test material and never leaves here. */
export const E2E_PARTNER_SIGNING_VARIABLE = 'INTEGRATION_SECRET_E2E_SIGNING';

const LANE = { intervalMs: 300, runBoundMs: 90_000, pageSize: 50 };
const RETRY = { maxAttempts: 3, backoffMs: [300, 300] };
/** Far beyond a held call: a spec ends the hang, never this deadline. */
const LANE_DEADLINE_MS = 60_000;
const MODES = ['answering', 'holding', 'down'] as const;

/**
 * - `answering`: every call is answered well;
 * - `holding`: every call hangs until the mode changes, then its answer is lost to a timeout;
 * - `down`: every call times out at once.
 */
export type E2ePartnerMode = (typeof MODES)[number];

export interface E2ePartner {
  readonly application: EcosystemApplication;
  /** The worker's Ecosystem consumers while the lane is on; none otherwise. */
  consumers(): readonly EventConsumer[];
  /** Sets the mode; `false` for a word that is not one. */
  setMode(mode: unknown): boolean;
  /** Starts or stops the lane; stopping lets go of a held call and waits for the running jobs. */
  setLane(on: boolean): Promise<void>;
  /** What the partner saw: the calls it holds now, and each delivery attempt with its body. */
  state(): {
    readonly mode: E2ePartnerMode;
    readonly holding: { readonly deliver: number; readonly test_connection: number };
    readonly attempts: readonly { readonly delivery_id: string; readonly body: string }[];
  };
}

export function createE2ePartner(options: {
  readonly database: Database;
  readonly outbox: Outbox;
  readonly logger: Logger;
}): E2ePartner {
  const { database, outbox, logger } = options;
  let mode: E2ePartnerMode = 'answering';
  let release: (() => void) | undefined;
  let released: Promise<void> = Promise.resolve();
  const holding = { deliver: 0, test_connection: 0 };
  const attempts: { delivery_id: string; body: string }[] = [];

  const scripted = createScriptedPartner({
    environment: 'development',
    partner: E2E_PARTNER,
    inboundKeyring: createKeyring([
      {
        secret: new SecretValue('e2e-inbound-fixture-0123456789abcdef-0123456789'),
        activeFrom: new Date('2026-11-01T00:00:00Z'),
      },
    ]),
    now: () => new Date(),
  });
  /** Waits while the partner holds; answers whether this call is answered well. */
  const reached = async (call: keyof typeof holding): Promise<boolean> => {
    if (mode !== 'holding') return mode === 'answering';
    holding[call] += 1;
    await released;
    holding[call] -= 1;
    return false;
  };
  const partner: ScriptedPartner = {
    ...scripted,
    async deliver(request, context) {
      attempts.push({
        delivery_id: request.deliveryId,
        body: new TextDecoder().decode(request.body),
      });
      scripted.script(
        'deliver',
        (await reached('deliver')) ? answer.success(200) : answer.timeout(),
      );
      return scripted.deliver(request, context);
    },
    async testConnection(context) {
      scripted.script(
        'testConnection',
        (await reached('test_connection')) ? answer.success({ healthy: true }) : answer.timeout(),
      );
      return scripted.testConnection(context);
    },
  };
  const secrets = {
    [E2E_PARTNER_SIGNING_VARIABLE]: 'e2e-signing-fixture-0123456789abcdef-0123456789',
  };
  const application = composeEcosystemApplication({
    database,
    logger,
    outbox,
    adapters: [partner],
    secrets,
    // every name resolves to one public documentation-free address; nothing is ever sent to it
    resolveDestination: () => Promise.resolve([{ address: '93.184.216.34', family: 4 }]),
  });
  const worker = createEcosystemWorker({
    database,
    outbox,
    logger,
    adapters: [partner],
    secrets,
    partnerCallTimeoutMs: LANE_DEADLINE_MS,
    jobs: {
      delivery: RETRY,
      settings: { DELIVER_WEBHOOK: LANE, WEBHOOK_DELIVERY_RETRY: LANE, PARTNER_HEALTH_CHECK: LANE },
    },
  });
  let lane: { readonly stop: AbortController; readonly done: Promise<void> } | undefined;

  const setMode = (next: unknown): boolean => {
    const found = MODES.find((candidate) => candidate === next);
    if (found === undefined) return false;
    mode = found;
    release?.();
    release = undefined;
    if (mode === 'holding') {
      released = new Promise<void>((resolve) => {
        release = resolve;
      });
    }
    return true;
  };

  return Object.freeze({
    application,
    consumers: () => (lane === undefined ? [] : worker.consumers),
    setMode,
    async setLane(on: boolean) {
      if (on === (lane !== undefined)) return;
      if (on) {
        const stop = new AbortController();
        const scheduler = createScheduler({
          database,
          logger,
          telemetry: NOOP_TELEMETRY,
          jobs: worker.integrationJobs,
        });
        lane = { stop, done: scheduler.run(stop.signal) };
        return;
      }
      const running = lane;
      lane = undefined;
      running?.stop.abort();
      if (mode === 'holding') setMode('down');
      await running?.done;
    },
    state: () => ({ mode, holding: { ...holding }, attempts: [...attempts] }),
  });
}
