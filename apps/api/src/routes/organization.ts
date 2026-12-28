import type { AuthorizationResource } from '@fixora/platform-auth';
import type { Transaction } from '@fixora/platform-database';
import { AppError, type ErrorDefinition } from '@fixora/platform-errors';
import type { JsonValue } from '@fixora/shared-types';

import {
  type CommandResult,
  type CustomerIdentityApplication,
  IDENTITY_ERRORS,
  type IdentityPermission,
  ORGANIZATION_INVITATION_ACCEPT,
  ORGANIZATION_INVITATION_CREATE,
  ORGANIZATION_INVITATION_REVOKE,
  ORGANIZATION_MEMBERSHIP_LIST,
  ORGANIZATION_MEMBER_LIST,
  ORGANIZATION_MEMBER_REMOVE,
  ORGANIZATION_MEMBER_ROLES_CHANGE,
  type UserActor,
} from '@fixora/domain-customer-identity/application';

import type { OrganizationConfirmation } from '../composition/organization.js';
import {
  API_PREFIX,
  type ApiRequest,
  type ApiResponse,
  type RouteAccess,
  type RouteDefinition,
  type RouteHandler,
  type RouteInput,
  defineRoute,
} from '../http/router.js';

/**
 * The organization routes (FIX-ID-007; ADR-0012 R8 and the R9 amendment of 2026-11-07). The
 * organization is a contractor company of Marketplace Supply: a route that names one in its path
 * confirms it through the Supply facade (`access.organization`, before any transaction) and the
 * authoriser then allows the permission only to a person with an active membership there and a
 * role that holds it, or to platform staff. An unknown organization and an organization the caller
 * does not belong to answer alike, 403, so a caller cannot probe for companies. The acceptance
 * route is the exception that proves the rule: it names no organization, the link's secret does,
 * and the secret's organization is confirmed the same way before the transaction opens.
 *
 * The one-time link: `inviteToOrganization` returns the secret once, and this module sends it as
 * `acceptance_link` in the first answer only (`once`, never stored: the idempotency record holds the
 * invitation without it, so a replay omits the field). The link is a path for the client app to place on its own origin;
 * the secret sits in the fragment so it reaches no server log or referrer when the link is opened.
 */

const ORGANIZATION_ERROR_BY_CODE = new Map(
  IDENTITY_ERRORS.map((definition) => [definition.code, definition]),
);

function identityError(code: string): ErrorDefinition {
  const definition = ORGANIZATION_ERROR_BY_CODE.get(code);
  if (definition === undefined) {
    throw new TypeError(`organizationRoutes: the domain declares no error ${code}`);
  }
  return definition;
}

const REQUEST_INVALID = identityError('IDENTITY_REQUEST_INVALID');
const ACCOUNT_RESTRICTED = identityError('IDENTITY_ACCOUNT_RESTRICTED');
const USER_NOT_FOUND = identityError('IDENTITY_USER_NOT_FOUND');
const USER_ERASED = identityError('IDENTITY_USER_ERASED');
const STATE_INVALID = identityError('IDENTITY_STATE_INVALID');
const WRITE_REJECTED = identityError('IDENTITY_WRITE_REJECTED');
const TRANSITION_NOT_ALLOWED = identityError('IDENTITY_TRANSITION_NOT_ALLOWED');
const ROLE_NOT_FOUND = identityError('IDENTITY_ROLE_NOT_FOUND');
const ROLE_SCOPE_NOT_ALLOWED = identityError('IDENTITY_ROLE_SCOPE_NOT_ALLOWED');
const REASON_REQUIRED = identityError('IDENTITY_REASON_REQUIRED');
const INVITATION_NOT_VALID = identityError('IDENTITY_INVITATION_NOT_VALID');
const INVITATIONS_UNAVAILABLE = identityError('IDENTITY_ORGANIZATION_INVITATIONS_UNAVAILABLE');
const ALREADY_MEMBER = identityError('IDENTITY_ORGANIZATION_ALREADY_MEMBER');
const ADMIN_REQUIRED = identityError('IDENTITY_ORGANIZATION_ADMIN_REQUIRED');
const MEMBER_NOT_FOUND = identityError('IDENTITY_ORGANIZATION_MEMBER_NOT_FOUND');
const INVITATION_NOT_FOUND = identityError('IDENTITY_ORGANIZATION_INVITATION_NOT_FOUND');
const MEMBERSHIP_REQUIRED = identityError('IDENTITY_ORGANIZATION_MEMBERSHIP_REQUIRED');

const COMMAND_ERRORS: readonly ErrorDefinition[] = Object.freeze([
  REQUEST_INVALID,
  ACCOUNT_RESTRICTED,
  USER_NOT_FOUND,
  USER_ERASED,
  STATE_INVALID,
  WRITE_REJECTED,
]);

/** A lower-case canonical UUID: the grammar of every organization and Customer & Identity id. */
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** The path of the client page that accepts a link; the secret follows in the fragment. */
export const ACCEPTANCE_LINK_PATH = '/organization-invitations/accept';

function requestInvalid(fields: readonly string[]): AppError {
  return new AppError(REQUEST_INVALID, { details: { fields: [...fields] } });
}

function pathId(request: ApiRequest, param: string, field: string): string {
  const value = request.params[param];
  if (value === undefined || !UUID.test(value)) throw requestInvalid([field]);
  return value;
}

function actingUser(request: ApiRequest): UserActor {
  const actor = request.actor;
  if (actor?.kind !== 'user') {
    // createRequestListener makes this unreachable on a route without allowUnregistered
    throw new Error('an organization route was reached without a registered actor');
  }
  return Object.freeze({ type: 'user', userId: actor.id });
}

/** The address the provider verified for this sign-in, if it named exactly one (ADR-0014). */
function verifiedEmailOf(request: ApiRequest): string | undefined {
  const { principal } = request;
  return principal.kind === 'authenticated' ? principal.authentication?.verifiedEmail : undefined;
}

function transactionOf(request: ApiRequest): Transaction {
  if (request.transaction === undefined) {
    throw new Error('an organization command was reached without its request transaction');
  }
  return request.transaction;
}

function answer<D>(result: CommandResult<D>): ApiResponse {
  return {
    status: result.outcome === 'created' ? 201 : 200,
    data: result.data as unknown as JsonValue,
  };
}

function self(request: ApiRequest): AuthorizationResource | undefined {
  return request.actor?.kind === 'user' ? { type: 'user', id: request.actor.id } : undefined;
}

/** The partner role that runs a company (Customer & Identity's `ORGANIZATION_ADMIN_ROLE_KEY`). */
const CONTRACTOR_ADMIN = 'contractor_admin';

function access(
  declared: IdentityPermission,
  extra: Pick<RouteAccess, 'resource' | 'organization' | 'recentAuthenticationWhen'> = {},
): RouteAccess {
  return Object.freeze({ permission: declared.permission, ...extra });
}

type OrganizationRouteInput = Omit<RouteInput, 'auth' | 'path' | 'handle'> & {
  readonly path: string;
  readonly handle: RouteHandler;
};

function route(input: OrganizationRouteInput): RouteDefinition {
  return defineRoute({ ...input, auth: 'authenticated', path: `${API_PREFIX}${input.path}` });
}

export interface OrganizationRoutesOptions {
  readonly application: CustomerIdentityApplication;
  readonly organizations: OrganizationConfirmation;
}

export function organizationRoutes(options: OrganizationRoutesOptions): RouteDefinition[] {
  const { commands, queries, resources } = options.application;
  const { organizations } = options;

  /** The path's organization, confirmed through the Supply facade; absent when Supply does not know it. */
  const confirmedPath = (request: ApiRequest): Promise<string | undefined> =>
    organizations.confirm(pathId(request, 'organizationId', 'organization_id'));

  const acceptBodyToken = (request: ApiRequest): unknown => {
    const body = request.body;
    return typeof body === 'object' && body !== null && !Array.isArray(body)
      ? (body as Record<string, unknown>).token
      : undefined;
  };

  /**
   * G-OPSW-007-6, G-OPSW-007-8: whoever is `contractor_admin` runs the company, so the person who
   * invites one, or gives a member that role, signed in within 15 minutes (ADR-0014 decision 2). The key
   * is compared as the commands read it: exactly; a body they would refuse makes nobody one. A change
   * that only keeps the role asks as well: it names the complete set, and nothing is looked up first.
   */
  const namesAdministrator = (request: ApiRequest): boolean => {
    const body = request.body;
    if (typeof body !== 'object' || body === null || Array.isArray(body)) return false;
    const roleKeys = (body as Record<string, unknown>).role_keys;
    return Array.isArray(roleKeys) && roleKeys.includes(CONTRACTOR_ADMIN);
  };

  return [
    route({
      method: 'POST',
      path: '/organizations/:organizationId/invitations',
      operationId: 'inviteToOrganization',
      body: 'json',
      idempotency: 'required',
      // the invited address is kept nowhere, also not as part of a digest somebody could guess at
      privateBodyFields: ['invited_email'],
      access: access(ORGANIZATION_INVITATION_CREATE, {
        organization: confirmedPath,
        recentAuthenticationWhen: namesAdministrator,
      }),
      errors: [...COMMAND_ERRORS, INVITATIONS_UNAVAILABLE, ROLE_NOT_FOUND, ROLE_SCOPE_NOT_ALLOWED],
      handle: async (request) => {
        const result = await commands.inviteToOrganization(transactionOf(request), {
          actor: actingUser(request),
          organizationId: pathId(request, 'organizationId', 'organization_id'),
          body: request.body,
        });
        const { invitation, acceptance_secret: secret } = result.data;
        return {
          status: 201,
          // stored, and replayed: without the link
          data: invitation as unknown as JsonValue,
          // the first answer only, never stored
          once: { acceptance_link: `${ACCEPTANCE_LINK_PATH}#token=${secret}` },
        };
      },
    }),
    route({
      method: 'POST',
      path: '/organizations/:organizationId/invitations/:invitationId/revoke',
      operationId: 'revokeOrganizationInvitation',
      idempotency: 'required',
      access: access(ORGANIZATION_INVITATION_REVOKE, { organization: confirmedPath }),
      errors: [...COMMAND_ERRORS, INVITATION_NOT_FOUND, TRANSITION_NOT_ALLOWED],
      handle: async (request) =>
        answer(
          await commands.revokeOrganizationInvitation(transactionOf(request), {
            actor: actingUser(request),
            organizationId: pathId(request, 'organizationId', 'organization_id'),
            invitationId: pathId(request, 'invitationId', 'organization_invitation_id'),
          }),
        ),
    }),
    route({
      method: 'GET',
      path: '/organizations/:organizationId/members',
      operationId: 'listOrganizationMembers',
      access: access(ORGANIZATION_MEMBER_LIST, { organization: confirmedPath }),
      errors: [REQUEST_INVALID, STATE_INVALID],
      handle: async (request) => ({
        status: 200,
        data: (await queries.listOrganizationMembers(
          pathId(request, 'organizationId', 'organization_id'),
        )) as unknown as JsonValue,
      }),
    }),
    route({
      method: 'POST',
      path: '/organizations/:organizationId/members/:membershipId/remove',
      operationId: 'removeOrganizationMember',
      body: 'json',
      idempotency: 'required',
      access: access(ORGANIZATION_MEMBER_REMOVE, { organization: confirmedPath }),
      errors: [
        ...COMMAND_ERRORS,
        REASON_REQUIRED,
        MEMBER_NOT_FOUND,
        ADMIN_REQUIRED,
        TRANSITION_NOT_ALLOWED,
      ],
      handle: async (request) =>
        answer(
          await commands.removeOrganizationMember(transactionOf(request), {
            actor: actingUser(request),
            organizationId: pathId(request, 'organizationId', 'organization_id'),
            membershipId: pathId(request, 'membershipId', 'organization_membership_id'),
            body: request.body,
          }),
        ),
    }),
    route({
      method: 'POST',
      path: '/organizations/:organizationId/members/:membershipId/roles',
      operationId: 'changeOrganizationMemberRoles',
      body: 'json',
      idempotency: 'required',
      access: access(ORGANIZATION_MEMBER_ROLES_CHANGE, {
        organization: confirmedPath,
        recentAuthenticationWhen: namesAdministrator,
      }),
      errors: [
        ...COMMAND_ERRORS,
        REASON_REQUIRED,
        ROLE_NOT_FOUND,
        ROLE_SCOPE_NOT_ALLOWED,
        MEMBER_NOT_FOUND,
        ADMIN_REQUIRED,
      ],
      handle: async (request) =>
        answer(
          await commands.changeOrganizationMemberRoles(transactionOf(request), {
            actor: actingUser(request),
            organizationId: pathId(request, 'organizationId', 'organization_id'),
            membershipId: pathId(request, 'membershipId', 'organization_membership_id'),
            body: request.body,
          }),
        ),
    }),
    route({
      method: 'POST',
      path: '/organization-invitations/accept',
      operationId: 'acceptOrganizationInvitation',
      body: 'json',
      idempotency: 'required',
      access: access(ORGANIZATION_INVITATION_ACCEPT, {
        // The secret's organization is confirmed through the Supply facade before the transaction
        // opens (ADR-0011 P1). A malformed or unknown secret, or an organization Supply does not
        // know, is the same refusal as a used, expired or revoked link (no enumeration).
        resource: async (request) => {
          const organizationId = await resources.organizationOfInvitation(acceptBodyToken(request));
          if (
            organizationId === undefined ||
            (await organizations.confirm(organizationId)) === undefined
          ) {
            throw new AppError(INVITATION_NOT_VALID);
          }
          return self(request);
        },
      }),
      errors: [
        ...COMMAND_ERRORS,
        INVITATION_NOT_VALID,
        ALREADY_MEMBER,
        MEMBERSHIP_REQUIRED,
        ROLE_NOT_FOUND,
      ],
      handle: async (request) =>
        answer(
          await commands.acceptOrganizationInvitation(transactionOf(request), {
            actor: actingUser(request),
            body: request.body,
            verifiedEmail: verifiedEmailOf(request),
          }),
        ),
    }),
    route({
      method: 'GET',
      path: '/me/organization-memberships',
      operationId: 'getOrganizationMemberships',
      access: access(ORGANIZATION_MEMBERSHIP_LIST, { resource: self }),
      errors: [STATE_INVALID],
      handle: async (request) => ({
        status: 200,
        data: (await queries.getOrganizationMemberships(
          actingUser(request).userId,
        )) as unknown as JsonValue,
      }),
    }),
  ];
}
