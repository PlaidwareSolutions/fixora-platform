import { type Transaction, VERSION_CONFLICT } from '@fixora/platform-database';
import { AppError } from '@fixora/platform-errors';
import { type JsonObject, isRecord } from '@fixora/shared-types';

import {
  HOME_GEOGRAPHY_NOT_FOUND,
  HOME_SERVICE_REGION_TRANSITION_INVALID,
} from '../../domain/errors/home-errors.js';
import {
  type ServiceRegionStatus,
  isDisplayName,
  isIanaTimeZone,
  isZipCode,
} from '../../domain/value-objects/geography.js';
import type {
  CommunityRecord,
  MarketRecord,
  ServiceRegionRecord,
} from '../../infrastructure/repositories/geography-repository.js';
import type { CommunityResponse, MarketResponse, ServiceRegionResponse } from '../queries/dto.js';
import {
  type CommandResult,
  type CommandRuntime,
  type UserActor,
  assertUserActor,
  audit,
  observe,
  provenanceActor,
  readBody,
  readExpectedVersion,
  readId,
  requestInvalid,
} from './command-support.js';
import { declareHomePermission } from './permission.js';

/**
 * The privileged geography commands (FIX-HOME-006 decisions D1, D3, D4 and D12): rename the
 * placeholders, set a market's time zone, replace a service region's ZIP coverage, and open or
 * close a region. Each runs in the request transaction in the specification section 7 order:
 * closed body (`HOME_REQUEST_INVALID`, naming fields, never values), the row locked `FOR UPDATE`
 * (`HOME_GEOGRAPHY_NOT_FOUND`), the expected version (`VERSION_CONFLICT` with
 * `details.current_version`), the change, one audit row with before and after summaries (names,
 * state, time zone, versions, coverage version and size; a ZIP list is referenced by its coverage
 * version, never written into the audit row), and the DTO. Authorisation happened at the route
 * (`geography.manage`, `platform_admin` only in Wave 1; ADR-0012 R9, R12). No event: the catalog
 * has none for geography. Opening a real region is a founder launch action (FD-01 F-1, F-4). The
 * coverage command also records the market of the homes its list now covers (amendment of
 * 2026-11-26, below).
 */

export const GEOGRAPHY_MANAGE = declareHomePermission({
  key: 'geography.manage',
  description:
    "Rename a market, service region or community, set a market's time zone, replace a service region's ZIP coverage, and open or close a region (UpdateMarket, RenameServiceRegion, RenameCommunity, UpdateServiceRegionCoverage, OpenServiceRegion, CloseServiceRegion).",
});

/** The audit action of a market recorded on a property by a coverage change (plan M4). */
export const PROPERTY_MARKET_RECORD_ACTION = 'home.property.market.record';

const iso = (value: Date): string => value.toISOString();

export function toMarketResponse(market: MarketRecord): MarketResponse {
  return Object.freeze({
    market_id: market.id,
    display_name: market.displayName,
    country_code: market.countryCode,
    jurisdiction_code: market.jurisdictionCode,
    time_zone: market.timeZone,
    status: market.status,
    version: market.version,
    updated_at: iso(market.updatedAt),
  });
}

export function toServiceRegionResponse(
  region: ServiceRegionRecord,
  postalCodes: readonly string[],
): ServiceRegionResponse {
  return Object.freeze({
    service_region_id: region.id,
    market_id: region.marketId,
    display_name: region.displayName,
    status: region.status,
    coverage_version: region.coverageVersion,
    postal_codes: Object.freeze([...postalCodes]),
    version: region.version,
    updated_at: iso(region.updatedAt),
  });
}

export function toCommunityResponse(community: CommunityRecord): CommunityResponse {
  return Object.freeze({
    community_id: community.id,
    service_region_id: community.serviceRegionId,
    display_name: community.displayName,
    postal_codes: Object.freeze([...community.postalCodes]),
    version: community.version,
    updated_at: iso(community.updatedAt),
  });
}

/** What a privileged geography command receives from its route. */
export interface GeographyCommandInput {
  readonly actor: UserActor;
  /** The path's market, service region or community id, validated here. */
  readonly id: string;
  readonly body: unknown;
}

function stale(current: number): AppError {
  return new AppError(VERSION_CONFLICT, { details: { current_version: current } });
}

function readName(body: Readonly<Record<string, unknown>>): string {
  if (!isDisplayName(body.display_name)) throw requestInvalid(['display_name']);
  return body.display_name;
}

function marketSummary(market: MarketRecord): JsonObject {
  return {
    display_name: market.displayName,
    time_zone: market.timeZone,
    status: market.status,
    version: market.version,
  };
}

function regionSummary(region: ServiceRegionRecord, coverageSize: number): JsonObject {
  return {
    display_name: region.displayName,
    status: region.status,
    version: region.version,
    coverage_version: region.coverageVersion,
    coverage_size: coverageSize,
  };
}

function communitySummary(community: CommunityRecord): JsonObject {
  return { display_name: community.displayName, version: community.version };
}

interface Prepared {
  readonly actor: UserActor;
  readonly id: string;
  readonly body: Readonly<Record<string, unknown>>;
  readonly expectedVersion: number;
}

function prepare(
  input: GeographyCommandInput,
  operation: string,
  idField: string,
  fields: readonly string[],
): Prepared {
  if (!isRecord(input)) throw new TypeError(`${operation}: input must be an object`);
  const actor = assertUserActor(input.actor, operation);
  const id = readId(input.id, idField);
  const body = readBody(input.body, ['expected_version', ...fields]);
  return { actor, id, body, expectedVersion: readExpectedVersion(body) };
}

/** `UpdateMarket`: the display name and the IANA time zone (D14), either or both. */
export function updateMarket(
  runtime: CommandRuntime,
  tx: Transaction,
  input: GeographyCommandInput,
): Promise<CommandResult<MarketResponse>> {
  return observe(runtime, { operation: 'UpdateMarket', aggregateType: 'market' }, async () => {
    const { actor, id, body, expectedVersion } = prepare(input, 'UpdateMarket', 'market_id', [
      'display_name',
      'time_zone',
    ]);
    if (body.display_name === undefined && body.time_zone === undefined) {
      throw requestInvalid(['display_name', 'time_zone']);
    }
    const displayName = body.display_name === undefined ? undefined : readName(body);
    if (body.time_zone !== undefined && !isIanaTimeZone(body.time_zone)) {
      throw requestInvalid(['time_zone']);
    }
    const timeZone = body.time_zone;
    const before = await runtime.geography.lockMarket(tx, id);
    if (before === undefined) throw new AppError(HOME_GEOGRAPHY_NOT_FOUND);
    if (before.version !== expectedVersion) throw stale(before.version);
    const after = await runtime.geography.updateMarket(tx, id, {
      displayName: displayName ?? before.displayName,
      timeZone: timeZone ?? before.timeZone,
    });
    await audit(tx, {
      actor: provenanceActor(actor),
      action: 'home.market.update',
      resource: { type: 'market', id },
      before: marketSummary(before),
      after: marketSummary(after),
    });
    return {
      outcome: 'changed',
      aggregateId: id,
      data: toMarketResponse(after),
      transition: null,
      marketId: id,
    };
  });
}

/** The shape of a command on one service region: lock, version, change, audit, DTO. */
function onRegion(
  runtime: CommandRuntime,
  tx: Transaction,
  input: GeographyCommandInput,
  spec: {
    readonly operation: string;
    readonly action: string;
    readonly fields: readonly string[];
    readonly change: (
      region: ServiceRegionRecord,
      body: Readonly<Record<string, unknown>>,
      actor: UserActor,
    ) => Promise<ServiceRegionRecord>;
    /** Runs after the region's audit row, in the same transaction (the coverage command's M1 step). */
    readonly follow?: (region: ServiceRegionRecord, actor: UserActor) => Promise<void>;
  },
): Promise<CommandResult<ServiceRegionResponse>> {
  return observe(
    runtime,
    { operation: spec.operation, aggregateType: 'service_region' },
    async () => {
      const { actor, id, body, expectedVersion } = prepare(
        input,
        spec.operation,
        'service_region_id',
        spec.fields,
      );
      const before = await runtime.geography.lockServiceRegion(tx, id);
      if (before === undefined) throw new AppError(HOME_GEOGRAPHY_NOT_FOUND);
      if (before.version !== expectedVersion) throw stale(before.version);
      const coverageBefore = await runtime.geography.regionPostalCodes(tx, id);
      const after = await spec.change(before, body, actor);
      const coverageAfter = await runtime.geography.regionPostalCodes(tx, id);
      await audit(tx, {
        actor: provenanceActor(actor),
        action: spec.action,
        resource: { type: 'service_region', id },
        before: regionSummary(before, coverageBefore.length),
        after: regionSummary(after, coverageAfter.length),
      });
      await spec.follow?.(after, actor);
      return {
        outcome: 'changed',
        aggregateId: id,
        data: toServiceRegionResponse(after, coverageAfter),
        transition: null,
        marketId: after.marketId,
      };
    },
  );
}

/** `RenameServiceRegion`. */
export function renameServiceRegion(
  runtime: CommandRuntime,
  tx: Transaction,
  input: GeographyCommandInput,
): Promise<CommandResult<ServiceRegionResponse>> {
  return onRegion(runtime, tx, input, {
    operation: 'RenameServiceRegion',
    action: 'home.service_region.rename',
    fields: ['display_name'],
    change: (region, body) =>
      runtime.geography.updateServiceRegion(tx, region.id, { displayName: readName(body) }),
  });
}

/**
 * `UpdateServiceRegionCoverage` (D1): replaces the ZIP list. Each item is a five-digit ZIP; a
 * repeated ZIP counts once; an empty list clears the coverage. A ZIP of another region is
 * `HOME_POSTAL_CODE_COVERED`. The list is recorded as the next coverage version and takes effect on
 * the next check.
 *
 * Amendment of 2026-11-26 to D2 (FIX-VS-004 finding 1; plan
 * `home-market-after-coverage-change-plan.md` M1 to M5): in the same transaction, every property
 * with no market, not archived, whose US address ZIP the region now covers gets the region's market
 * (when it is `ACTIVE`), with one `home.property.market.record` audit row each, after the region's
 * row. A recorded market is never changed or cleared (D2 otherwise stands). No event: the market is
 * derived data with no version step, `PROPERTY_UPDATED` names address or status changes only, and
 * booking reads the market live. Re-applying the current list is how an existing stuck home is
 * reached.
 */
export function updateServiceRegionCoverage(
  runtime: CommandRuntime,
  tx: Transaction,
  input: GeographyCommandInput,
): Promise<CommandResult<ServiceRegionResponse>> {
  return onRegion(runtime, tx, input, {
    operation: 'UpdateServiceRegionCoverage',
    action: 'home.service_region.coverage.replace',
    fields: ['postal_codes'],
    change: (region, body, actor) => {
      const codes = body.postal_codes;
      if (!Array.isArray(codes) || !codes.every((code) => isZipCode(code))) {
        throw requestInvalid(['postal_codes']);
      }
      return runtime.geography.replaceCoverage(tx, region.id, codes, {
        type: 'user',
        id: actor.userId,
      });
    },
    follow: async (region, actor) => {
      const recorded = await runtime.geography.recordCoveredPropertyMarkets(tx, region.id);
      for (const { propertyId, marketId } of recorded) {
        await audit(tx, {
          actor: provenanceActor(actor),
          action: PROPERTY_MARKET_RECORD_ACTION,
          resource: { type: 'property', id: propertyId },
          before: { market_id: null },
          after: {
            market_id: marketId,
            service_region_id: region.id,
            coverage_version: region.coverageVersion,
          },
        });
      }
    },
  });
}

function transition(
  runtime: CommandRuntime,
  tx: Transaction,
  input: GeographyCommandInput,
  operation: string,
  action: string,
  target: ServiceRegionStatus,
): Promise<CommandResult<ServiceRegionResponse>> {
  return onRegion(runtime, tx, input, {
    operation,
    action,
    fields: [],
    change: (region) => {
      if (region.status === target) {
        throw new AppError(HOME_SERVICE_REGION_TRANSITION_INVALID, {
          details: { current_status: region.status },
        });
      }
      return runtime.geography.updateServiceRegion(tx, region.id, { status: target });
    },
  });
}

/** `OpenServiceRegion`: `CLOSED -> OPEN`. In Wave 1 only test data opens a region (FD-01 F-1, F-4). */
export function openServiceRegion(
  runtime: CommandRuntime,
  tx: Transaction,
  input: GeographyCommandInput,
): Promise<CommandResult<ServiceRegionResponse>> {
  return transition(runtime, tx, input, 'OpenServiceRegion', 'home.service_region.open', 'OPEN');
}

/** `CloseServiceRegion`: `OPEN -> CLOSED`. */
export function closeServiceRegion(
  runtime: CommandRuntime,
  tx: Transaction,
  input: GeographyCommandInput,
): Promise<CommandResult<ServiceRegionResponse>> {
  return transition(
    runtime,
    tx,
    input,
    'CloseServiceRegion',
    'home.service_region.close',
    'CLOSED',
  );
}

/** `RenameCommunity`. */
export function renameCommunity(
  runtime: CommandRuntime,
  tx: Transaction,
  input: GeographyCommandInput,
): Promise<CommandResult<CommunityResponse>> {
  return observe(
    runtime,
    { operation: 'RenameCommunity', aggregateType: 'community' },
    async () => {
      const { actor, id, body, expectedVersion } = prepare(
        input,
        'RenameCommunity',
        'community_id',
        ['display_name'],
      );
      const displayName = readName(body);
      const before = await runtime.geography.lockCommunity(tx, id);
      if (before === undefined) throw new AppError(HOME_GEOGRAPHY_NOT_FOUND);
      if (before.version !== expectedVersion) throw stale(before.version);
      const after = await runtime.geography.renameCommunity(tx, id, displayName);
      await audit(tx, {
        actor: provenanceActor(actor),
        action: 'home.community.rename',
        resource: { type: 'community', id },
        before: communitySummary(before),
        after: communitySummary(after),
      });
      return {
        outcome: 'changed',
        aggregateId: id,
        data: toCommunityResponse(after),
        transition: null,
      };
    },
  );
}
