/*
 * @fixora/platform-integrations (FIX-ECO-006): the partner port, the signed webhook scheme both ways,
 * the keyring with its rotation overlap, the integration secret resolver, the named delivery
 * settings, the production composition check and the outbound transport with its destination guard.
 * The scripted fake partner is on `@fixora/platform-integrations/scripted`. The `node:https`
 * requester is not exported: a deployable composes it only through `createSystemTransport`.
 */
export {
  SCRIPTED_PARTNER_ADAPTER_KEY,
  TEST_RECEIVER_PARTNER,
  assertPartnerComposition,
} from './composition.js';
export { INTEGRATION_ERRORS, INTEGRATION_WEBHOOK_NOT_ACCEPTED } from './errors.js';
export { assertDistinctKeyrings, createKeyring, isSecretKeyring } from './keyring.js';
export type { KeyringEntry, SecretKeyring } from './keyring.js';
export { countsAsAttempt, deliveryStateAfter, isDelivered, outcomeOfStatus } from './outcomes.js';
export type { DeliveryOutcome, DeliveryOutcomeKind, WebhookDeliveryState } from './outcomes.js';
export type {
  CatalogEntryReference,
  CatalogPage,
  CatalogPageRequest,
  ConnectionTestAnswer,
  PartnerDeliveryRequest,
  PartnerPort,
} from './ports.js';
export {
  INTEGRATION_SECRET_VARIABLE_PATTERN,
  MAX_INTEGRATION_SECRET_VARIABLE_LENGTH,
  isIntegrationSecretVariable,
  resolveIntegrationSecret,
} from './secrets.js';
export type { SecretEnvironment } from './secrets.js';
export {
  INBOUND_TIMESTAMP_TOLERANCE_SECONDS,
  INTEGRATION_SECRET_ROTATION_OVERLAP_MS,
  MIN_SECRET_BYTES,
  OUTBOUND_DELIVERY_SETTINGS,
  assertDeliverySettings,
  retryHorizonMs,
} from './settings.js';
export type { OutboundDeliverySettings } from './settings.js';
export {
  DELIVERY_ID_HEADER,
  DELIVERY_ID_PATTERN,
  SIGNATURE_HEADER,
  TIMESTAMP_HEADER,
  createSignedWebhookVerifier,
  isDeliveryId,
  signDelivery,
  verifySignature,
} from './signing.js';
export type { SignInput, SignedWebhookVerifierOptions, VerifySignatureInput } from './signing.js';
export {
  REFUSED_IPV4_RANGES,
  REFUSED_IPV6_RANGES,
  ALLOWED_IPV6_BLOCK,
  judgeAddress,
} from './transport/addresses.js';
export {
  REFUSED_HOST_SUFFIXES,
  checkDestination,
  checkEndpoint,
  isPermittedHostName,
} from './transport/guard.js';
export type {
  CheckedDestination,
  DestinationRefusal,
  DestinationResolver,
  GuardResult,
  ResolvedAddress,
} from './transport/guard.js';
export {
  createStandInPartner,
  integrationScriptedPartnerSection,
  scriptedPartnerSwitchFrom,
} from './stand-in.js';
export type {
  IntegrationScriptedPartnerConfig,
  ScriptedPartnerSwitch,
  StandInPartnerMode,
  StandInPartnerOptions,
} from './stand-in.js';
export { createOutboundTransport, createSystemTransport } from './transport/transport.js';
export type {
  OutboundTransport,
  OutboundTransportOptions,
  SendInput,
} from './transport/transport.js';
export type { PinnedRequest, PinnedRequester, RequesterAnswer } from './transport/requester.js';
export { RequesterFailure } from './transport/requester.js';
