import type { Transaction } from '@fixora/platform-database';
import { AppError } from '@fixora/platform-errors';
import { defineGauge } from '@fixora/platform-observability';
import { isRecord } from '@fixora/shared-types';

import {
  HOME_WAITLIST_AREA_SERVED,
  HOME_WAITLIST_CONSENT_REQUIRED,
  HOME_WAITLIST_CONSENT_UNAVAILABLE,
  HOME_WAITLIST_ENTRY_NOT_FOUND,
} from '../../domain/errors/home-errors.js';
import { readZipCode } from '../../domain/value-objects/geography.js';
import type { WaitlistEntryRecord } from '../../infrastructure/repositories/geography-repository.js';
import type {
  WaitlistEntriesRemovedResponse,
  WaitlistEntryLeftResponse,
  WaitlistEntryResponse,
} from '../queries/dto.js';
import {
  type CommandResult,
  type CommandRuntime,
  type SystemActor,
  type UserActor,
  assertSystemActor,
  assertUserActor,
  audit,
  observe,
  readBody,
  readId,
  requestInvalid,
} from './command-support.js';
import { declareHomePermission } from './permission.js';

/**
 * The waitlist commands (FIX-HOME-006 decisions D8, D10 and D12; FD-01 statement 7; FD-14 "Waitlist
 * entries"). An entry holds the internal user id, the ZIP code and the market if known, nothing
 * else. Joining needs the homeowner's effective `waitlist` consent, read at decision time through
 * the consent port (ADR-0011 S2): not granted is `HOME_WAITLIST_CONSENT_REQUIRED`, and a failed,
 * timed-out or unknown read is `HOME_WAITLIST_CONSENT_UNAVAILABLE` (S6, P1); either way nothing is
 * written. No command here writes or changes a consent. Leaving and the removal of all of a user's
 * entries share one deletion path (`deleteEntries`): a hard delete (Data Architecture section 15;
 * FD-14 statement 2) with one audit row per entry. No audit row, log line or error carries the ZIP
 * code.
 */

export const WAITLIST_JOIN = declareHomePermission({
  key: 'waitlist.join',
  description:
    'Join the out-of-area waitlist for a ZIP code, with the waitlist consent (JoinWaitlist); one entry per ZIP code.',
});

export const WAITLIST_LEAVE = declareHomePermission({
  key: 'waitlist.leave',
  description: "Leave the waitlist: delete one of one's own entries (LeaveWaitlist).",
});

/**
 * The waitlist size (D12), set after each join and leave: `market_known` `yes` for entries whose ZIP
 * lies in a known market, `no` for the rest. A metric label never names an identifier (FIX-OBS-002
 * D3), so the size of each market is read from `GetWaitlistDemand`, the business-health query.
 */
export const HOME_WAITLIST_SIZE_GAUGE = defineGauge({
  name: 'home.waitlist.size',
  unit: '1',
  description:
    'Waitlist entries (FIX-HOME-006 D12): out-of-area demand, split by whether the ZIP lies in a known market; per-market counts come from GetWaitlistDemand.',
  labels: ['market_known'],
});

/**
 * The system actors that may remove a user's entries (D10; ADR-0012 registry). None in Wave 1:
 * FIX-HOME-005 registers its `CONSENT_WITHDRAWN` and account-deletion consumers' actors and lists
 * their keys here (hand-off H-2). Until then every system actor is refused.
 */
export const REMOVE_USER_WAITLIST_ENTRIES_KEYS: readonly string[] = Object.freeze([]);

function toEntryResponse(entry: WaitlistEntryRecord): WaitlistEntryResponse {
  return Object.freeze({
    waitlist_entry_id: entry.id,
    postal_code: entry.postalCode,
    market_id: entry.marketId,
    created_at: entry.createdAt.toISOString(),
  });
}

export { toEntryResponse as toWaitlistEntryResponse };

async function recordSize(runtime: CommandRuntime, tx: Transaction): Promise<void> {
  const sizes = await runtime.geography.waitlistSizes(tx);
  try {
    const gauge = runtime.telemetry.gauge(HOME_WAITLIST_SIZE_GAUGE);
    gauge.set(sizes.inMarket, { market_known: 'yes' });
    gauge.set(sizes.noMarket, { market_known: 'no' });
  } catch {
    // telemetry never fails the command it observes
  }
}

/** What `JoinWaitlist` receives from its route. */
export interface JoinWaitlistCommandInput {
  readonly actor: UserActor;
  readonly body: unknown;
}

/**
 * `JoinWaitlist` (D10): the ZIP (a ZIP+4 counts as its ZIP), the consent through the port, the
 * coverage (a ZIP in an open region is `HOME_WAITLIST_AREA_SERVED`), then the user's existing entry
 * for the ZIP (returned, `unchanged`, nothing written) or a new one (`created`, one audit row). A
 * racing join for the same ZIP returns the entry that committed first.
 */
export function joinWaitlist(
  runtime: CommandRuntime,
  tx: Transaction,
  input: JoinWaitlistCommandInput,
): Promise<CommandResult<WaitlistEntryResponse>> {
  return observe(
    runtime,
    { operation: 'JoinWaitlist', aggregateType: 'waitlist_entry' },
    async () => {
      if (!isRecord(input)) throw new TypeError('JoinWaitlist: input must be an object');
      const actor = assertUserActor(input.actor, 'JoinWaitlist');
      const body = readBody(input.body, ['postal_code']);
      const zip = readZipCode(body.postal_code);
      if (zip === undefined) throw requestInvalid(['postal_code']);

      // ADR-0011 S2, S6, P1: the consent at decision time, through the port on the decision pool
      const port = runtime.waitlistConsent;
      let consent: string;
      try {
        if (port === undefined) throw new Error('no waitlist-consent port is composed');
        consent = await port.readWaitlistConsent(actor.userId);
      } catch (error) {
        throw new AppError(HOME_WAITLIST_CONSENT_UNAVAILABLE, { cause: error });
      }
      if (consent === 'NOT_GRANTED') throw new AppError(HOME_WAITLIST_CONSENT_REQUIRED);
      if (consent !== 'GRANTED') throw new AppError(HOME_WAITLIST_CONSENT_UNAVAILABLE);

      const coverage = await runtime.geography.findCoverage(tx, zip);
      if (coverage?.region.status === 'OPEN') throw new AppError(HOME_WAITLIST_AREA_SERVED);
      const marketId = coverage?.market.id ?? null;

      const existing = await runtime.geography.findWaitlistEntry(tx, actor.userId, zip);
      if (existing !== undefined) {
        return {
          outcome: 'unchanged',
          aggregateId: existing.id,
          data: toEntryResponse(existing),
          transition: null,
          marketId: existing.marketId,
        };
      }
      const stored = await runtime.geography.insertWaitlistEntry(tx, {
        id: runtime.newId(),
        userId: actor.userId,
        postalCode: zip,
        marketId,
      });
      if (stored.created) {
        await audit(tx, {
          actor: { type: 'user', id: actor.userId },
          action: 'home.waitlist_entry.join',
          resource: { type: 'waitlist_entry', id: stored.entry.id },
          after: { waitlist_entry_id: stored.entry.id, market_id: stored.entry.marketId },
        });
        await recordSize(runtime, tx);
      }
      return {
        outcome: stored.created ? 'created' : 'unchanged',
        aggregateId: stored.entry.id,
        data: toEntryResponse(stored.entry),
        transition: null,
        marketId: stored.entry.marketId,
      };
    },
  );
}

/**
 * The one deletion path (requirement invariant 6): deletes the entries and writes one audit row
 * per entry, actor as given, with the entry id and market only. The caller has locked the rows.
 */
async function deleteEntries(
  runtime: CommandRuntime,
  tx: Transaction,
  actor: { readonly type: 'user' | 'system'; readonly id: string },
  entries: readonly WaitlistEntryRecord[],
  action: string,
): Promise<number> {
  const deleted = await runtime.geography.deleteWaitlistEntries(
    tx,
    entries.map((entry) => entry.id),
  );
  for (const entry of entries) {
    await audit(
      tx,
      {
        actor,
        action,
        resource: { type: 'waitlist_entry', id: entry.id },
        before: { waitlist_entry_id: entry.id, market_id: entry.marketId },
      },
      runtime.systemActors?.registry,
    );
  }
  if (entries.length > 0) await recordSize(runtime, tx);
  return deleted;
}

/** What `LeaveWaitlist` receives from its route. */
export interface LeaveWaitlistCommandInput {
  readonly actor: UserActor;
  /** The path's entry id, validated here. */
  readonly entryId: string;
}

/**
 * `LeaveWaitlist`: deletes one of the actor's entries. Another user's entry, like an unknown id, is
 * `HOME_WAITLIST_ENTRY_NOT_FOUND`. The user's consent is not touched (AC-06).
 */
export function leaveWaitlist(
  runtime: CommandRuntime,
  tx: Transaction,
  input: LeaveWaitlistCommandInput,
): Promise<CommandResult<WaitlistEntryLeftResponse>> {
  return observe(
    runtime,
    { operation: 'LeaveWaitlist', aggregateType: 'waitlist_entry' },
    async () => {
      if (!isRecord(input)) throw new TypeError('LeaveWaitlist: input must be an object');
      const actor = assertUserActor(input.actor, 'LeaveWaitlist');
      const entryId = readId(input.entryId, 'waitlist_entry_id');
      const entry = await runtime.geography.lockWaitlistEntry(tx, entryId, actor.userId);
      if (entry === undefined) throw new AppError(HOME_WAITLIST_ENTRY_NOT_FOUND);
      await deleteEntries(
        runtime,
        tx,
        { type: 'user', id: actor.userId },
        [entry],
        'home.waitlist_entry.leave',
      );
      return {
        outcome: 'deleted',
        aggregateId: entryId,
        data: Object.freeze({ waitlist_entry_id: entryId, deleted: true }),
        transition: null,
        marketId: entry.marketId,
      };
    },
  );
}

/** What `RemoveUserWaitlistEntries` receives: the user for themselves, or a named system actor. */
export interface RemoveUserWaitlistEntriesInput {
  readonly actor: UserActor | SystemActor;
  readonly userId: string;
}

/**
 * `RemoveUserWaitlistEntries` (requirement invariant 6): deletes every entry of the user through the
 * shared deletion path. A user may remove only their own; a system actor must be one the operation
 * names (none until FIX-HOME-005, H-2). Any other actor is a `TypeError` before any statement.
 * FIX-HOME-005's `CONSENT_WITHDRAWN` and account-deletion consumers call it.
 */
export function removeUserWaitlistEntries(
  runtime: CommandRuntime,
  tx: Transaction,
  input: RemoveUserWaitlistEntriesInput,
): Promise<CommandResult<WaitlistEntriesRemovedResponse>> {
  return observe(
    runtime,
    { operation: 'RemoveUserWaitlistEntries', aggregateType: 'waitlist_entry' },
    async () => {
      if (!isRecord(input)) {
        throw new TypeError('RemoveUserWaitlistEntries: input must be an object');
      }
      const userId = readId(input.userId, 'user_id');
      const candidate: unknown = input.actor;
      let actor: { readonly type: 'user' | 'system'; readonly id: string };
      if (isRecord(candidate) && candidate.type === 'user') {
        const user = assertUserActor(candidate, 'RemoveUserWaitlistEntries');
        if (user.userId !== userId) {
          throw new TypeError(
            'RemoveUserWaitlistEntries: a user may remove only their own entries',
          );
        }
        actor = { type: 'user', id: user.userId };
      } else {
        actor = assertSystemActor(
          runtime,
          'RemoveUserWaitlistEntries',
          REMOVE_USER_WAITLIST_ENTRIES_KEYS,
          candidate,
        );
      }
      const entries = await runtime.geography.listWaitlistEntries(tx, userId, { lock: true });
      const deleted = await deleteEntries(
        runtime,
        tx,
        actor,
        entries,
        'home.waitlist_entry.remove',
      );
      return {
        outcome: deleted > 0 ? 'deleted' : 'unchanged',
        aggregateId: userId,
        data: Object.freeze({ user_id: userId, deleted }),
        transition: null,
      };
    },
  );
}
