import { type Transaction, VERSION_CONFLICT } from '@fixora/platform-database';
import { AppError } from '@fixora/platform-errors';
import type { SystemActorRegistry } from '@fixora/platform-events';
import type { Logger, Telemetry } from '@fixora/platform-observability';

import { type RetentionHoldAggregate, isRetentionHoldKind } from '../aggregates/retention-hold.js';
import type { RetentionHoldRepository } from '../aggregates/retention-hold-repository.js';
import { RETENTION_HOLD_NOT_FOUND } from '../errors/risk-errors.js';
import { isUuid, validDate } from '../value-objects/identifiers.js';
import { type LifecycleActorOptions, permittedActor } from './actor-permissions.js';
import { type RefusalContext, refusalRecorder } from './lifecycle-metrics.js';
import {
  type HoldTransitionRecord,
  type PlaceHoldInput,
  holdPlaced,
  placeHold,
  releaseHold,
} from './retention-hold-state-machine.js';

/**
 * The persistence of a `RetentionHold` transition (FIX-RISK-003 decisions D10, D14 and D15), with
 * the conventions of `createPolicyVersionLifecycle`: inside the caller's `Transaction`, the actor
 * first (a `user`, D11), then the load (`RETENTION_HOLD_NOT_FOUND`) and the expected-version check
 * (`VERSION_CONFLICT`) before any write, then the pure transition of
 * `retention-hold-state-machine.ts` and its write through the repository. `RELEASED` is terminal
 * and no hold expires; no criterion for placing or releasing a hold is encoded (FD-14 F-6). Each
 * refusal is logged once at `warn` with `hold_id` and `hold_kind` only, never the subject or a
 * reason, and counted.
 */

export interface RetentionHoldLifecycleDeps {
  readonly holds: RetentionHoldRepository;
  readonly logger: Logger;
  readonly telemetry: Telemetry;
  /** The system-actor registry actors are checked against; defaults to `SYSTEM_ACTORS`. */
  readonly systemActors?: SystemActorRegistry;
}

export interface RetentionHoldLifecycleResult {
  readonly hold: RetentionHoldAggregate;
  readonly record: HoldTransitionRecord;
}

export interface ReleaseHoldLifecycleInput {
  /** The hold and the version the caller read. */
  readonly expected: { readonly id: string; readonly version: number };
  readonly releasedBy: unknown;
  readonly at: Date;
  readonly reason: unknown;
}

export interface RetentionHoldLifecycle {
  /** `(none) -place-> ACTIVE`. */
  place(tx: Transaction, input: PlaceHoldInput): Promise<RetentionHoldLifecycleResult>;
  /** `ACTIVE -release-> RELEASED`; a second release is `RETENTION_HOLD_TRANSITION_INVALID`. */
  release(tx: Transaction, input: ReleaseHoldLifecycleInput): Promise<RetentionHoldLifecycleResult>;
}

const OWNER = 'createRetentionHoldLifecycle';

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

export function createRetentionHoldLifecycle(
  deps: RetentionHoldLifecycleDeps,
): RetentionHoldLifecycle {
  if (!isRecord(deps)) throw new TypeError(`${OWNER}: deps must be an object`);
  const { holds } = deps;
  if (
    !isRecord(holds) ||
    typeof holds.place !== 'function' ||
    typeof holds.load !== 'function' ||
    typeof holds.save !== 'function'
  ) {
    throw new TypeError(`${OWNER}: holds must be a RetentionHoldRepository`);
  }
  const recorder = refusalRecorder(OWNER, deps.logger, deps.telemetry);
  const options: LifecycleActorOptions = Object.freeze(
    deps.systemActors === undefined ? {} : { registry: deps.systemActors },
  );

  return Object.freeze({
    place(tx: Transaction, input: PlaceHoldInput): Promise<RetentionHoldLifecycleResult> {
      const context: RefusalContext = {};
      return recorder.observe('place', context, async () => {
        if (isRecord(input) && isRetentionHoldKind(input.kind)) context.hold_kind = input.kind;
        const hold = await holds.place(tx, placeHold(input, options));
        context.hold_id = hold.id;
        return Object.freeze({ hold, record: holdPlaced(hold, input.at) });
      });
    },

    release(
      tx: Transaction,
      input: ReleaseHoldLifecycleInput,
    ): Promise<RetentionHoldLifecycleResult> {
      const context: RefusalContext = {};
      return recorder.observe('release', context, async () => {
        permittedActor('release', input.releasedBy, options);
        const { expected } = input;
        if (
          !isRecord(expected) ||
          !isUuid(expected.id) ||
          typeof expected.version !== 'number' ||
          !Number.isSafeInteger(expected.version) ||
          expected.version < 1
        ) {
          throw new TypeError('expected must be { id: uuid, version: positive integer }');
        }
        context.hold_id = expected.id.toLowerCase();
        validDate(input.at, 'at');
        const hold = await holds.load(tx, expected.id.toLowerCase());
        if (hold === undefined) throw new AppError(RETENTION_HOLD_NOT_FOUND);
        context.hold_kind = hold.kind;
        if (hold.version !== expected.version) {
          throw new AppError(VERSION_CONFLICT, { details: { current_version: hold.version } });
        }
        const { changes, record } = releaseHold(
          hold,
          { releasedBy: input.releasedBy, at: input.at, reason: input.reason },
          options,
        );
        return Object.freeze({ hold: await holds.save(tx, changes), record });
      });
    },
  });
}
