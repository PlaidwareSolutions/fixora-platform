/**
 * @fixora/platform-security (FIX-SEC-002).
 *
 * The server-side security controls of the backend deployables. Edge controls at Cloudflare never
 * replace these, and these never replace authentication or authorisation (Architecture
 * Constitution section 20.10):
 * - the fixed-window rate limiter over the `RedisStore` port of `@fixora/platform-queues`, keyed by
 *   a digest of the authenticated identity, failing closed with `RATE_LIMIT_UNAVAILABLE`, and the
 *   `RATE_LIMITED` code the API answers with `Retry-After`;
 * - the vendor-neutral `HumanChallengeVerifier` port and its Cloudflare Turnstile siteverify adapter
 *   on an injected `fetch` (no SDK), with the scripted verifier on
 *   `@fixora/platform-security/testing`;
 * - the edge baseline (decisions D3 to D5): the closed shape of `edge/baseline.json`, which
 *   FIX-DEP-004 applies at Cloudflare, its validator and the surface matcher. The file itself ships
 *   as `@fixora/platform-security/edge/baseline.json`.
 * Server-only. It binds no route, reads no environment variable and holds no key, secret, hostname
 * or threshold: every value is the caller's.
 */
export { RATE_LIMITED, RATE_LIMIT_UNAVAILABLE, SECURITY_ERRORS } from './errors.js';
export { createRateLimiter } from './rate-limit.js';
export type {
  PeekingRateLimiter,
  RateLimitDecision,
  RateLimitIdentity,
  RateLimitRule,
  RateLimiter,
  RateLimiterOptions,
} from './rate-limit.js';
export {
  CHALLENGE_ACTION_PATTERN,
  HUMAN_CHALLENGE_REFUSALS,
  assertChallengeCall,
  challengeRefused,
  isChallengeAction,
  isHumanChallengeRefusal,
  isHumanChallengeVerifier,
} from './challenge.js';
export type {
  HumanChallengeInput,
  HumanChallengeRefusal,
  HumanChallengeResult,
  HumanChallengeVerifier,
} from './challenge.js';
export {
  TURNSTILE_MAX_TOKEN_LENGTH,
  TURNSTILE_SITEVERIFY_URL,
  createTurnstileVerifier,
} from './turnstile.js';
export type { TurnstileVerifierOptions } from './turnstile.js';
export {
  EDGE_DECISIONS,
  EDGE_ENVIRONMENTS,
  EDGE_FINDING_CODES,
  EDGE_ROLES,
  TURNSTILE_ELIGIBLE_FLOWS,
  matchEdgeSurfaces,
  parseEdgeBaseline,
} from './edge-baseline.js';
export type {
  EdgeAccess,
  EdgeAuthentication,
  EdgeBaseline,
  EdgeBaselineParse,
  EdgeCacheMode,
  EdgeDecisionId,
  EdgeFinding,
  EdgeFindingCode,
  EdgeMatch,
  EdgeRateLimit,
  EdgeRole,
  EdgeRoleKind,
  EdgeRoleName,
  EdgeSurface,
  EdgeSurfaceStatus,
  EdgeThreshold,
  EdgeTier,
  EdgeTurnstile,
  EdgeWaf,
  TurnstileEligibleFlow,
} from './edge-baseline.js';
export {
  EDGE_API_NAMESPACES,
  EDGE_REQUIRED_API_SURFACES,
  validateEdgeBaseline,
} from './edge-validate.js';
