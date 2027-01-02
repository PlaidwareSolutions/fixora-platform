import type { Database, Transaction } from '@fixora/platform-database';
import { AppError } from '@fixora/platform-errors';
import { isRecord } from '@fixora/shared-types';

import { IDENTITY_USER_NOT_FOUND } from '../../domain/errors/identity-errors.js';
import { isSnakeKey, isUuid } from '../../domain/value-objects/identifiers.js';
import { contactAddressRepository } from '../../infrastructure/repositories/contact-address-repository.js';
import { roleCatalogRepository } from '../../infrastructure/repositories/role-catalog-repository.js';
import {
  type RoleChangeRequest,
  type RoleChangeStatus,
  roleChangeRepository,
} from '../../infrastructure/repositories/role-change-repository.js';
import {
  type StaffAssignmentRow,
  type StaffUserRow,
  staffReadRepository,
} from '../../infrastructure/repositories/staff-read-repository.js';
import {
  type CommandRuntime,
  type UserActor,
  assertUserActor,
  audit,
  iso,
  readBody,
  readReason,
  requestInvalid,
} from '../commands/command-support.js';
import { declareIdentityPermission } from '../commands/permission.js';

/**
 * The staff administration reads (FIX-ID-009 plan decisions D-4 to D-9; founder round 23,
 * OD-W8-06 option A): by default identifiers, status and role assignments only; a person's contact
 * addresses only through the explicit reveal. Every read runs in its own transaction and writes one
 * audit row there, actor the staff user, naming counts and filters and never an address; a read
 * whose audit write fails answers nothing. Permissions are enforced by the route; every key is held
 * by `platform_admin` only (migration `identity-ops-agent-and-staff-reads`).
 */

export const USER_READ = declareIdentityPermission({
  key: 'user.read',
  description:
    'List and read users as staff: identifiers, status and role assignments only (ListUsers, GetUser).',
});

export const USER_FIND_BY_EMAIL = declareIdentityPermission({
  key: 'user.find-by-email',
  description: 'Find users by an exact email address as staff (FindUsersByEmail; OD-W8-06).',
});

export const USER_CONTACT_REVEAL = declareIdentityPermission({
  key: 'user.contact.reveal',
  description:
    "Reveal a person's contact addresses as staff, logged (RevealUserContactDetails; OD-W8-06).",
});

export const ROLE_ASSIGNMENT_READ = declareIdentityPermission({
  key: 'role-assignment.read',
  description:
    'List role assignments and role-change requests as staff (ListRoleAssignments, ListRoleChangeRequests).',
});

/** The most rows one page returns: an implementation bound, not a business rule. */
export const STAFF_PAGE_LIMIT = 50;

const USER_STATUSES = new Set(['PENDING_VERIFICATION', 'ACTIVE', 'SUSPENDED', 'CLOSED']);
const REQUEST_STATUSES = new Set<RoleChangeStatus>(['PROPOSED', 'APPROVED', 'DECLINED']);
/** FIX-ID-008 D-2's bound: an address is 3 to 254 characters. */
const MAX_ADDRESS_LENGTH = 254;

export interface StaffRoleAssignmentDto {
  readonly role_assignment_id: string;
  readonly user_id: string;
  readonly role_key: string;
  readonly role_kind: string;
  readonly scope: { readonly type: string; readonly id?: string };
  readonly assigned_at: string;
  readonly revoked_at: string | null;
}

export interface StaffUserDto {
  readonly user_id: string;
  readonly status: string;
  readonly status_changed_at: string;
  readonly created_at: string;
  readonly erased: boolean;
  readonly version: number;
  readonly role_assignments: readonly Omit<StaffRoleAssignmentDto, 'user_id' | 'revoked_at'>[];
}

export interface StaffUserPageDto {
  readonly users: readonly StaffUserDto[];
  readonly next_after: string | null;
}

export interface StaffUserLookupDto {
  readonly users: readonly StaffUserDto[];
}

export interface StaffRoleAssignmentPageDto {
  readonly role_assignments: readonly StaffRoleAssignmentDto[];
  readonly next_after: string | null;
}

export interface RoleChangeRequestDto {
  readonly role_change_request_id: string;
  readonly kind: 'assign' | 'revoke';
  readonly user_id: string;
  readonly role_key: string;
  readonly scope: { readonly type: 'platform' };
  readonly role_assignment_id: string | null;
  readonly status: RoleChangeStatus;
  readonly proposed_by: string;
  readonly proposed_at: string;
  readonly decided_by: string | null;
  readonly decided_at: string | null;
  readonly version: number;
}

export interface RoleChangeRequestPageDto {
  readonly role_change_requests: readonly RoleChangeRequestDto[];
  readonly next_after: string | null;
}

/** One role of the catalog as staff see it (FIX-MGMT-012 D-2): its key, kind and scope type. */
export interface StaffRoleDto {
  readonly role_key: string;
  readonly role_kind: string;
  readonly scope_type: string;
}

export interface StaffRoleListDto {
  readonly roles: readonly StaffRoleDto[];
}

export interface RevealedContactDetailsDto {
  readonly user_id: string;
  readonly contact_addresses: readonly {
    readonly channel: string;
    readonly address: string;
    readonly state: string;
    readonly verified_at: string | null;
  }[];
}

/** A query string value, as the route reads it: absent is `null`. */
type QueryValue = string | null | undefined;

function inputOf(value: unknown, operation: string): Readonly<Record<string, unknown>> {
  if (!isRecord(value)) throw new TypeError(`${operation}: input must be an object`);
  return value;
}

function text(value: unknown): string | null {
  return typeof value === 'string' ? value : null;
}

function readLimit(value: unknown): number {
  const raw = text(value);
  if (raw === null) return STAFF_PAGE_LIMIT;
  if (!/^[0-9]{1,3}$/.test(raw)) throw requestInvalid(['limit']);
  const limit = Number(raw);
  if (limit < 1 || limit > STAFF_PAGE_LIMIT) throw requestInvalid(['limit']);
  return limit;
}

function readAfter(value: unknown): string | null {
  const raw = text(value);
  if (raw === null) return null;
  if (!isUuid(raw)) throw requestInvalid(['after']);
  return raw;
}

function readUserIdFilter(value: unknown, field: string): string | null {
  const raw = text(value);
  if (raw === null) return null;
  if (!isUuid(raw)) throw requestInvalid([field]);
  return raw;
}

function readRoleKey(value: unknown): string | null {
  const raw = text(value);
  if (raw === null) return null;
  if (!isSnakeKey(raw)) throw requestInvalid(['role_key']);
  return raw;
}

function scopeOf(row: StaffAssignmentRow): { readonly type: string; readonly id?: string } {
  return Object.freeze(
    row.scopeId === null ? { type: row.scopeType } : { type: row.scopeType, id: row.scopeId },
  );
}

function assignmentDto(row: StaffAssignmentRow): StaffRoleAssignmentDto {
  return Object.freeze({
    role_assignment_id: row.id,
    user_id: row.userId,
    role_key: row.roleKey,
    role_kind: row.roleKind,
    scope: scopeOf(row),
    assigned_at: iso(row.assignedAt),
    revoked_at: row.revokedAt === null ? null : iso(row.revokedAt),
  });
}

/** D-6: the user summary: identifiers, status, instants and active assignments only. */
async function userDtos(
  tx: Transaction,
  users: readonly StaffUserRow[],
): Promise<readonly StaffUserDto[]> {
  const assignments = await staffReadRepository.activeAssignmentsOf(
    tx,
    users.map((user) => user.id),
  );
  return Object.freeze(
    users.map((user) =>
      Object.freeze({
        user_id: user.id,
        status: user.status,
        status_changed_at: iso(user.statusChangedAt),
        created_at: iso(user.createdAt),
        erased: user.erased,
        version: user.version,
        role_assignments: Object.freeze(
          assignments
            .filter((row) => row.userId === user.id)
            .map((row) =>
              Object.freeze({
                role_assignment_id: row.id,
                role_key: row.roleKey,
                role_kind: row.roleKind,
                scope: scopeOf(row),
                assigned_at: iso(row.assignedAt),
              }),
            ),
        ),
      }),
    ),
  );
}

export function roleChangeDto(request: RoleChangeRequest): RoleChangeRequestDto {
  return Object.freeze({
    role_change_request_id: request.id,
    kind: request.kind === 'ASSIGN' ? 'assign' : 'revoke',
    user_id: request.userId,
    role_key: request.roleKey,
    scope: Object.freeze({ type: 'platform' as const }),
    role_assignment_id: request.roleAssignmentId,
    status: request.status,
    proposed_by: request.proposedBy,
    proposed_at: iso(request.proposedAt),
    decided_by: request.decidedBy,
    decided_at: request.decidedAt === null ? null : iso(request.decidedAt),
    version: request.version,
  });
}

/** One audited read: the read and its audit row in one transaction of its own (D-9). */
function audited<T>(
  runtime: CommandRuntime,
  database: Database,
  actor: UserActor,
  read: (tx: Transaction) => Promise<{ readonly data: T; readonly entry: AuditEntry }>,
): Promise<T> {
  return database.transaction(async (tx) => {
    const { data, entry } = await read(tx);
    await audit(runtime, tx, {
      actor: { type: 'user', id: actor.userId },
      action: entry.action,
      ...(entry.resource === undefined ? {} : { resource: entry.resource }),
      ...(entry.reason === undefined ? {} : { reason: entry.reason }),
      after: entry.after,
    });
    return data;
  });
}

interface AuditEntry {
  readonly action: string;
  readonly resource?: { readonly type: string; readonly id: string };
  /** The reason the actor gave; stored in the audit row only (founder round 33, OD-ID-009-02). */
  readonly reason?: string;
  readonly after: Readonly<Record<string, string | number | boolean | null | readonly string[]>>;
}

export interface ListUsersInput {
  readonly actor: UserActor;
  readonly status?: QueryValue;
  readonly role_key?: QueryValue;
  readonly after?: QueryValue;
  readonly limit?: QueryValue;
}

/** `ListUsers` (D-6): one keyset page of users, ordered by id, optionally by status or active role. */
export function listUsers(
  runtime: CommandRuntime,
  database: Database,
  input: ListUsersInput,
): Promise<StaffUserPageDto> {
  const record = inputOf(input, 'ListUsers');
  const actor = assertUserActor(record.actor, 'ListUsers');
  const status = text(record.status);
  if (status !== null && !USER_STATUSES.has(status)) throw requestInvalid(['status']);
  const roleKey = readRoleKey(record.role_key);
  const after = readAfter(record.after);
  const limit = readLimit(record.limit);
  return audited(runtime, database, actor, async (tx) => {
    const found = await staffReadRepository.listUsers(tx, {
      status,
      roleKey,
      after,
      limit: limit + 1,
    });
    const page = found.slice(0, limit);
    const users = await userDtos(tx, page);
    return {
      data: Object.freeze({
        users,
        next_after: found.length > limit ? (page[page.length - 1]?.id ?? null) : null,
      }),
      entry: {
        action: 'identity.user.list',
        after: { count: users.length, status, role_key: roleKey },
      },
    };
  });
}

/** `GetUser` (D-6): one user's summary; an unknown id is `IDENTITY_USER_NOT_FOUND`, unaudited. */
export function getUser(
  runtime: CommandRuntime,
  database: Database,
  input: { readonly actor: UserActor; readonly userId: string },
): Promise<StaffUserDto> {
  const record = inputOf(input, 'GetUser');
  const actor = assertUserActor(record.actor, 'GetUser');
  const userId = readUserIdFilter(record.userId, 'user_id');
  if (userId === null) throw requestInvalid(['user_id']);
  return audited(runtime, database, actor, async (tx) => {
    const [user] = await userDtos(tx, await staffReadRepository.usersById(tx, [userId]));
    if (user === undefined) throw new AppError(IDENTITY_USER_NOT_FOUND);
    return {
      data: user,
      entry: { action: 'identity.user.read', resource: { type: 'user', id: userId }, after: {} },
    };
  });
}

/**
 * `FindUsersByEmail` (D-7): the users whose verified stored address equals the text exactly (no
 * normalisation, FIX-ID-008 D-2; G-ID-009-6), at most a page, as summaries without any address. The
 * audit row and every refusal name no address.
 */
export function findUsersByEmail(
  runtime: CommandRuntime,
  database: Database,
  input: { readonly actor: UserActor; readonly body: unknown },
): Promise<StaffUserLookupDto> {
  const record = inputOf(input, 'FindUsersByEmail');
  const actor = assertUserActor(record.actor, 'FindUsersByEmail');
  const body = record.body;
  if (!isRecord(body) || Array.isArray(body) || Object.keys(body).some((key) => key !== 'email')) {
    throw requestInvalid(['body']);
  }
  const email = body.email;
  if (
    typeof email !== 'string' ||
    email.length < 3 ||
    email.length > MAX_ADDRESS_LENGTH ||
    /[\s\p{Cc}]/u.test(email)
  ) {
    throw requestInvalid(['email']);
  }
  return audited(runtime, database, actor, async (tx) => {
    const ids = await staffReadRepository.userIdsByEmail(tx, email, STAFF_PAGE_LIMIT);
    const users = await userDtos(tx, await staffReadRepository.usersById(tx, ids));
    return {
      data: Object.freeze({ users }),
      // review m-4: the matched internal user ids (FD-14 statement 3), never the address
      entry: {
        action: 'identity.user.find_by_email',
        after: { count: users.length, user_ids: users.map((user) => user.user_id) },
      },
    };
  });
}

/**
 * `RevealUserContactDetails` (D-8; OD-W8-06 A): a person's contact addresses, on an explicit staff
 * act that is logged. An erased user answers an empty list (erasure removed the rows); an unknown id
 * is `IDENTITY_USER_NOT_FOUND`. The audit row names the user and the number of channels, never an
 * address. Founder round 33 (OD-ID-009-02 point 2): the actor gives a reason (`IDENTITY_REASON_REQUIRED`
 * otherwise, the limits of every Customer & Identity reason), kept in the audit row only and never
 * in a log line, error, event or metric; the API adds the recent sign-in of a power action.
 */
export function revealUserContactDetails(
  runtime: CommandRuntime,
  database: Database,
  input: { readonly actor: UserActor; readonly userId: string; readonly body?: unknown },
): Promise<RevealedContactDetailsDto> {
  const record = inputOf(input, 'RevealUserContactDetails');
  const actor = assertUserActor(record.actor, 'RevealUserContactDetails');
  const userId = readUserIdFilter(record.userId, 'user_id');
  if (userId === null) throw requestInvalid(['user_id']);
  const reason = readReason(readBody(record.body, ['reason']));
  return audited(runtime, database, actor, async (tx) => {
    const [user] = await staffReadRepository.usersById(tx, [userId]);
    if (user === undefined) throw new AppError(IDENTITY_USER_NOT_FOUND);
    const rows = await contactAddressRepository.listForUser(tx, userId);
    return {
      data: Object.freeze({
        user_id: userId,
        contact_addresses: Object.freeze(
          rows.map((row) =>
            Object.freeze({
              channel: row.channel,
              address: row.address,
              state: row.state,
              verified_at: row.verifiedAt === null ? null : iso(row.verifiedAt),
            }),
          ),
        ),
      }),
      entry: {
        action: 'identity.user.contact_reveal',
        resource: { type: 'user', id: userId },
        reason,
        after: { channels: rows.length },
      },
    };
  });
}

export interface ListRoleAssignmentsInput {
  readonly actor: UserActor;
  readonly user_id?: QueryValue;
  readonly role_key?: QueryValue;
  readonly include_revoked?: QueryValue;
  readonly after?: QueryValue;
  readonly limit?: QueryValue;
}

/** `ListRoleAssignments` (D-6): one keyset page of assignments, active only unless asked. */
export function listRoleAssignments(
  runtime: CommandRuntime,
  database: Database,
  input: ListRoleAssignmentsInput,
): Promise<StaffRoleAssignmentPageDto> {
  const record = inputOf(input, 'ListRoleAssignments');
  const actor = assertUserActor(record.actor, 'ListRoleAssignments');
  const userId = readUserIdFilter(record.user_id, 'user_id');
  const roleKey = readRoleKey(record.role_key);
  const includeRaw = text(record.include_revoked);
  if (includeRaw !== null && includeRaw !== 'true' && includeRaw !== 'false') {
    throw requestInvalid(['include_revoked']);
  }
  const includeRevoked = includeRaw === 'true';
  const after = readAfter(record.after);
  const limit = readLimit(record.limit);
  return audited(runtime, database, actor, async (tx) => {
    const found = await staffReadRepository.listAssignments(tx, {
      userId,
      roleKey,
      includeRevoked,
      after,
      limit: limit + 1,
    });
    const page = found.slice(0, limit);
    return {
      data: Object.freeze({
        role_assignments: Object.freeze(page.map(assignmentDto)),
        next_after: found.length > limit ? (page[page.length - 1]?.id ?? null) : null,
      }),
      entry: {
        action: 'identity.role_assignment.list',
        after: { count: page.length, user_id: userId, role_key: roleKey },
      },
    };
  });
}

export interface ListRoleChangeRequestsInput {
  readonly actor: UserActor;
  readonly status?: QueryValue;
  readonly after?: QueryValue;
  readonly limit?: QueryValue;
}

/** `ListRoleChangeRequests` (D-12): one keyset page of requests, optionally by status. */
export function listRoleChangeRequests(
  runtime: CommandRuntime,
  database: Database,
  input: ListRoleChangeRequestsInput,
): Promise<RoleChangeRequestPageDto> {
  const record = inputOf(input, 'ListRoleChangeRequests');
  const actor = assertUserActor(record.actor, 'ListRoleChangeRequests');
  const status = text(record.status);
  if (status !== null && !REQUEST_STATUSES.has(status as RoleChangeStatus)) {
    throw requestInvalid(['status']);
  }
  const after = readAfter(record.after);
  const limit = readLimit(record.limit);
  return audited(runtime, database, actor, async (tx) => {
    const found = await roleChangeRepository.list(tx, {
      status: status as RoleChangeStatus | null,
      after,
      limit: limit + 1,
    });
    const page = found.slice(0, limit);
    return {
      data: Object.freeze({
        role_change_requests: Object.freeze(page.map(roleChangeDto)),
        next_after: found.length > limit ? (page[page.length - 1]?.id ?? null) : null,
      }),
      entry: { action: 'identity.role_change.list', after: { count: page.length, status } },
    };
  });
}

export interface ListRolesInput {
  readonly actor: UserActor;
}

/**
 * `ListRoles` (FIX-MGMT-012 D-2): every role of the catalog, by key, with its kind and scope type, so
 * that a screen offers only the roles the server lists (ADR-0012 R10: roles are data). The catalog
 * holds no personal data; the read is audited like every staff administration read (D-9), naming the
 * count only. Permission `role-assignment.read`, enforced by the route.
 */
export function listRoles(
  runtime: CommandRuntime,
  database: Database,
  input: ListRolesInput,
): Promise<StaffRoleListDto> {
  const record = inputOf(input, 'ListRoles');
  const actor = assertUserActor(record.actor, 'ListRoles');
  return audited(runtime, database, actor, async (tx) => {
    const roles = await roleCatalogRepository.listRoles(tx);
    return {
      data: Object.freeze({
        roles: Object.freeze(
          roles.map((role) =>
            Object.freeze({ role_key: role.key, role_kind: role.kind, scope_type: role.scopeType }),
          ),
        ),
      }),
      entry: { action: 'identity.role.list', after: { count: roles.length } },
    };
  });
}
