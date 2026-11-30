/**
 * @fixora/domain-ecosystem - public application contract (`contracts/public.ts`).
 *
 * FIX-ECO-001: the closed vocabularies, as constants and types only. No DTO is published: the
 * queries that return them, and so their shape, are FIX-ECO-002's. This file is the domain's sole
 * public entry point ("." in the exports map): other domains and applications can import nothing
 * else from this package. No repository, row, SQL, `Transaction` or persistence type is exported,
 * and no credential reference, endpoint address or external id is named; the contract test holds
 * the runtime export list.
 */
export {
  CREDENTIAL_PURPOSES,
  ENTITLEMENT_KEYS,
  EXTERNAL_SUBJECT_TYPES,
  INTEGRATION_STATES,
  WEBHOOK_DELIVERY_STATES,
} from '../domain/value-objects/vocabulary.js';
export type {
  CredentialPurpose,
  EntitlementKey,
  ExternalSubjectType,
  IntegrationState,
  WebhookDeliveryState,
} from '../domain/value-objects/vocabulary.js';
