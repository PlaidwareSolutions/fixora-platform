import type { Transaction } from '@fixora/platform-database';
import { AppError } from '@fixora/platform-errors';

import { type ContractorDto, toContractorDto } from '../../domain/aggregates/dto.js';
import {
  SUPPLY_CONTRACTOR_NOT_FOUND,
  SUPPLY_IDEMPOTENCY_MISMATCH,
  SUPPLY_REFERENCE_UNKNOWN,
  SUPPLY_TECHNICIAN_NOT_FOUND,
} from '../../domain/errors/supply-errors.js';
import { isText, isZip } from '../../domain/value-objects/checks.js';
import {
  contractorCreatedEvent,
  serviceZoneChangedEvent,
  technicianInvitedEvent,
} from './supply-events.js';
import {
  type ServiceZonesResponse,
  type TechnicianView,
  toServiceZonesResponse,
  toTechnicianView,
  toTechnicianViewOf,
} from '../queries/dto.js';
import {
  type CommandResult,
  type SupplyRuntime,
  type UserActor,
  assertUserActor,
  auditActor,
  claimOperation,
  eventContext,
  expectedVersionOf,
  observed,
  publishEvents,
  readBody,
  readId,
  requestInvalid,
  staleVersion,
} from './runtime.js';

/**
 * The contractor commands (FIX-SUP-002 decisions D8, D10): `CreateContractor`, `InviteTechnician`
 * and `SetServiceZone`. A create command uses its `operationId` as the new row's id, so a retry
 * finds the row and returns it unchanged instead of creating a second one.
 */

export interface CreateContractorInput {
  readonly actor: UserActor;
  readonly operationId: string;
  readonly body: unknown;
}

/** `CreateContractor`: staff create the company; its first administrator is invited through Identity. */
export async function createContractor(
  runtime: SupplyRuntime,
  tx: Transaction,
  input: CreateContractorInput,
): Promise<CommandResult<ContractorDto>> {
  const name = 'CreateContractor';
  const actor = assertUserActor(input.actor, name);
  return observed(runtime, name, input.operationId, async () => {
    const body = readBody(input.body, ['legal_name']);
    const legalName = typeof body.legal_name === 'string' ? body.legal_name.trim() : undefined;
    if (legalName === undefined || !isText(legalName, 200)) throw requestInvalid(['legal_name']);
    const id = readId(input.operationId, 'operation_id');
    const existing = await runtime.contractors.loadContractor(tx, id);
    if (existing !== undefined) {
      if (existing.legalName !== legalName) throw new AppError(SUPPLY_IDEMPOTENCY_MISMATCH);
      return { outcome: 'unchanged', aggregateId: id, data: toContractorDto(existing) };
    }
    const created = await runtime.contractors.createContractor(tx, { id, legalName });
    await runtime.audit(tx, {
      actor: auditActor(actor),
      action: 'contractor.create',
      resource: { type: 'contractor', id },
      after: { version: created.version },
    });
    await publishEvents(runtime, tx, [
      contractorCreatedEvent(eventContext(actor, created.createdAt), created),
    ]);
    return { outcome: 'created', aggregateId: id, data: toContractorDto(created) };
  });
}

export interface InviteTechnicianInput {
  readonly actor: UserActor;
  readonly operationId: string;
  readonly contractorId: string;
  readonly body: unknown;
}

/**
 * `InviteTechnician`: the `INVITED` technician of a contractor, with no person attached. The person's
 * one-time link is the Identity organization invitation (OD-W3-14); this row is the slot they claim.
 */
export async function inviteTechnician(
  runtime: SupplyRuntime,
  tx: Transaction,
  input: InviteTechnicianInput,
): Promise<CommandResult<TechnicianView>> {
  const name = 'InviteTechnician';
  const actor = assertUserActor(input.actor, name);
  return observed(runtime, name, input.contractorId, async () => {
    readBody(input.body, []);
    const contractorId = readId(input.contractorId, 'contractor_id');
    const id = readId(input.operationId, 'operation_id');
    const contractor = await runtime.contractors.loadContractor(tx, contractorId);
    if (contractor === undefined) throw new AppError(SUPPLY_CONTRACTOR_NOT_FOUND);
    const existing = await runtime.technicians.loadTechnician(tx, id);
    if (existing !== undefined) {
      if (existing.technician.contractorId !== contractorId) {
        throw new AppError(SUPPLY_IDEMPOTENCY_MISMATCH);
      }
      return { outcome: 'unchanged', aggregateId: id, data: toTechnicianViewOf(existing) };
    }
    const created = await runtime.technicians.createTechnician(tx, { id, contractorId });
    await runtime.audit(tx, {
      actor: auditActor(actor),
      action: 'technician.invite',
      resource: { type: 'technician', id },
      after: { status: created.status, version: created.version },
    });
    await publishEvents(runtime, tx, [
      technicianInvitedEvent(eventContext(actor, created.createdAt), created),
    ]);
    return { outcome: 'created', aggregateId: id, data: toTechnicianView(created, false) };
  });
}

// service zones ------------------------------------------------------------------------------------

export interface SetServiceZonesInput {
  readonly actor: UserActor;
  readonly operationId: string;
  /** Exactly one: the contractor's own zones, or one of its technicians'. */
  readonly scope: { readonly contractorId: string } | { readonly technicianId: string };
  readonly body: unknown;
  /**
   * The service regions the route confirmed with Home Intelligence (FIX-HOME-006, ADR-0011 S4): the
   * command accepts a region only if it is in this set. A region the route did not confirm is
   * `SUPPLY_REFERENCE_UNKNOWN`.
   */
  readonly confirmedRegionIds: readonly string[];
}

interface ParsedZone {
  readonly tradeId: string | null;
  readonly serviceRegionId: string | null;
  readonly postalCode: string | null;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** The zones of a body, shaped and bounded; ids are checked against their owners by the command. */
export function parseZones(raw: unknown): readonly ParsedZone[] {
  if (!Array.isArray(raw) || raw.length > 200) throw requestInvalid(['zones']);
  const seen = new Set<string>();
  return Array.from(raw as readonly unknown[]).map((entry) => {
    if (typeof entry !== 'object' || entry === null || Array.isArray(entry)) {
      throw requestInvalid(['zones']);
    }
    const zone = entry as Record<string, unknown>;
    if (
      Object.keys(zone).some((k) => !['trade_id', 'service_region_id', 'postal_code'].includes(k))
    ) {
      throw requestInvalid(['zones']);
    }
    const optionalUuid = (value: unknown): string | null => {
      if (value === undefined || value === null) return null;
      if (typeof value !== 'string' || !UUID.test(value)) throw requestInvalid(['zones']);
      return value;
    };
    const tradeId = optionalUuid(zone.trade_id);
    const serviceRegionId = optionalUuid(zone.service_region_id);
    const postalCode = zone.postal_code ?? null;
    if (postalCode !== null && !isZip(postalCode)) throw requestInvalid(['zones']);
    if (serviceRegionId === null && postalCode === null) throw requestInvalid(['zones']);
    const key = `${tradeId ?? ''}|${serviceRegionId ?? ''}|${postalCode ?? ''}`;
    if (seen.has(key)) throw requestInvalid(['zones']);
    seen.add(key);
    return Object.freeze({ tradeId, serviceRegionId, postalCode });
  });
}

/** `SetServiceZone`: replaces a zone set after checking every trade and region it names. */
export async function setServiceZones(
  runtime: SupplyRuntime,
  tx: Transaction,
  input: SetServiceZonesInput,
): Promise<CommandResult<ServiceZonesResponse>> {
  const name = 'SetServiceZone';
  const actor = assertUserActor(input.actor, name);
  return observed(runtime, name, undefined, async () => {
    const body = readBody(input.body, ['expected_version', 'zones']);
    const expectedVersion = expectedVersionOf(body);
    const zones = parseZones(body.zones);
    let contractorId: string;
    let technicianId: string | null = null;
    if ('technicianId' in input.scope) {
      technicianId = input.scope.technicianId;
      const technician = await runtime.technicians.loadTechnician(tx, technicianId);
      if (technician === undefined) throw new AppError(SUPPLY_TECHNICIAN_NOT_FOUND);
      contractorId = technician.technician.contractorId;
    } else {
      contractorId = input.scope.contractorId;
    }
    const fresh = await claimOperation(
      runtime,
      tx,
      { type: 'Contractor', id: contractorId },
      input.operationId,
      name,
    );
    const contractor = await runtime.contractors.loadContractor(tx, contractorId);
    if (contractor === undefined) throw new AppError(SUPPLY_CONTRACTOR_NOT_FOUND);
    if (!fresh) {
      return {
        outcome: 'unchanged',
        aggregateId: contractorId,
        data: toServiceZonesResponse(
          contractorId,
          technicianId,
          contractor.version,
          await runtime.zones.listZones(tx, { contractorId, technicianId }),
        ),
      };
    }
    if (contractor.version !== expectedVersion) throw staleVersion(contractor.version);
    const tradeIds = zones.flatMap((zone) => (zone.tradeId === null ? [] : [zone.tradeId]));
    const knownTrades = await runtime.app.existingTradeIds(tx, tradeIds);
    const confirmed = new Set(input.confirmedRegionIds);
    const badTrade = tradeIds.some((id) => !knownTrades.has(id));
    const badRegion = zones.some(
      (zone) => zone.serviceRegionId !== null && !confirmed.has(zone.serviceRegionId),
    );
    if (badTrade || badRegion) {
      throw new AppError(SUPPLY_REFERENCE_UNKNOWN, {
        details: {
          fields: [...(badTrade ? ['trade_id'] : []), ...(badRegion ? ['service_region_id'] : [])],
        },
      });
    }
    const written = await runtime.zones.replaceZones(
      tx,
      { contractorId, technicianId, contractorVersion: expectedVersion },
      zones,
    );
    await runtime.audit(tx, {
      actor: auditActor(actor),
      action: 'service-zone.set',
      resource: {
        type: technicianId === null ? 'contractor' : 'technician',
        id: technicianId ?? contractorId,
      },
      after: { zone_count: zones.length },
    });
    await publishEvents(runtime, tx, [
      serviceZoneChangedEvent(eventContext(actor, runtime.clock()), {
        contractorId,
        technicianId,
        zoneCount: zones.length,
        contractorVersion: written.contractorVersion,
      }),
    ]);
    return {
      outcome: 'changed',
      aggregateId: contractorId,
      data: toServiceZonesResponse(
        contractorId,
        technicianId,
        written.contractorVersion,
        written.zones,
      ),
    };
  });
}
