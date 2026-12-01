import { type PermissionDefinition, definePermission } from '@fixora/platform-auth';

import { DOMAIN } from './runtime.js';

/**
 * The permissions of the Ecosystem staff routes (FIX-ECO-002 plan section 6). The rows equal to
 * these are seeded by Customer & Identity's migration `identity-ecosystem-permissions` (ADR-0012 R11);
 * a route authorises one of them, never a role name (R16). Every key is a platform key held by
 * `platform_admin` only (R12, until FIX-MGMT-001 settles OD-0012-3); no other role holds any (deny
 * by default).
 */
export interface EcosystemPermission {
  readonly permission: PermissionDefinition;
  /** No key of this domain is resource-typed: each is checked on the platform. */
  readonly resourceType: null;
}

function declare(input: { readonly key: string; readonly description: string }) {
  return Object.freeze({
    permission: definePermission({ key: input.key, owner: DOMAIN, description: input.description }),
    resourceType: null,
  });
}

export const ECOSYSTEM_PARTNER_CREATE = declare({
  key: 'ecosystem.partner.create',
  description: 'Create a partner and its organizations (staff; CreatePartner).',
});
export const ECOSYSTEM_PARTNER_READ = declare({
  key: 'ecosystem.partner.read',
  description:
    'Read partners, their entitlements, external identifiers and catalogue references (staff).',
});
export const ECOSYSTEM_INTEGRATION_READ = declare({
  key: 'ecosystem.integration.read',
  description: 'Read integrations, their status and webhook deliveries (staff).',
});
export const ECOSYSTEM_INTEGRATION_CONFIGURE = declare({
  key: 'ecosystem.integration.configure',
  description:
    'Create, configure and test an integration, register or retire its endpoints, rotate its credential references and sync its catalogue (staff).',
});
export const ECOSYSTEM_INTEGRATION_STATE_CHANGE = declare({
  key: 'ecosystem.integration.state.change',
  description: 'Activate, degrade, recover or disable an integration (staff).',
});
export const ECOSYSTEM_ENTITLEMENT_CHANGE = declare({
  key: 'ecosystem.entitlement.change',
  description: 'Grant or revoke a partner entitlement (staff).',
});
export const ECOSYSTEM_EXTERNAL_IDENTIFIER_MAP = declare({
  key: 'ecosystem.external-identifier.map',
  description: "Map a partner system's identifier to the partner or its organization (staff).",
});

/** FIX-ECO-005 plan D-2 (OD-W10-14 A): seeded by `identity-ecosystem-attention-permissions`. */
export const ECOSYSTEM_ATTENTION_ITEM_READ = declare({
  key: 'ecosystem.attention-item.read',
  description: 'List the integration items needing a person, open or resolved (staff).',
});
export const ECOSYSTEM_ATTENTION_ITEM_RESOLVE = declare({
  key: 'ecosystem.attention-item.resolve',
  description:
    'Record that a person resolved an integration item; moves no delivery or integration (staff).',
});

export const ECOSYSTEM_PERMISSIONS: readonly EcosystemPermission[] = Object.freeze([
  ECOSYSTEM_PARTNER_CREATE,
  ECOSYSTEM_PARTNER_READ,
  ECOSYSTEM_INTEGRATION_READ,
  ECOSYSTEM_INTEGRATION_CONFIGURE,
  ECOSYSTEM_INTEGRATION_STATE_CHANGE,
  ECOSYSTEM_ENTITLEMENT_CHANGE,
  ECOSYSTEM_EXTERNAL_IDENTIFIER_MAP,
  ECOSYSTEM_ATTENTION_ITEM_READ,
  ECOSYSTEM_ATTENTION_ITEM_RESOLVE,
]);
