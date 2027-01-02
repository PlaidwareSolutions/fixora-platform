# ADR-0015: Staff web application edge access

**Status:** Accepted (2026-11-08, by the founder, who merged the proposing pull request #246 the same day; drafted by engineering at the founder's direction, founder decision round 8; resolves register items OD-SEC-002-06, OD-SEC-002-07 and OD-OPSW-001-06)

## Context

The two staff web applications, `operations-web` and `management-web`, have no public address. Rule R-1 keeps `operations-web` offline, with no staff use of real data, until all four parts of FIX-SEC-004 are done. The edge security baseline (`platform/security/edge/baseline.json`) lists both applications as `access: restricted` with two fields unresolved since FIX-SEC-002: `accessMechanism` (OD-SEC-002-06, what restricts the host at the edge) and `originLock` (OD-SEC-002-07, how the origin refuses traffic that did not come through the edge). OD-OPSW-001-06 blocks binding any hostname until an access mechanism is decided.

What exists on `main`: staff routes already require two sign-in factors (one an authenticator kind) and a session under eight hours (FIX-SEC-004 Parts 1 and 3); the staff session transport (Part 4, a backend-for-frontend inside the operations application) is assessed and not yet built. Application-level authentication alone would still expose the sign-in surface, the static assets and any future vulnerability in those applications to the whole internet.

Fixora's web roles are already served through Cloudflare on the temporary zone, from the Fixora Cloudflare account. Cloudflare Access (part of Cloudflare Zero Trust, free plan up to 50 users as published on 2026-11-08) places an identity check at the edge: a request reaches the application's origin only after the visitor passes a policy tied to a named list of staff identities, and every allowed request carries a signed JWT the origin can verify.

On 2026-11-08 (founder decision round 8) the founder chose this direction: Cloudflare Access on the Fixora Cloudflare account, with the origin locked to Cloudflare, an ADR drafted for acceptance, and no hostname bound before FIX-SEC-004 Part 4 is merged and the AC-14 live proof passes.

## Decision

1. **Access mechanism (OD-SEC-002-06).** The staff hosts (`operations-web`, `management-web`) sit behind Cloudflare Access on the Fixora Cloudflare account. The Access policy allows only a named list of staff identities; everyone else is refused at the edge, before any request reaches the application. The free plan is used; adding a paid Zero Trust feature is a new spend and stays the founder's.
2. **Origin lock (OD-SEC-002-07).** The origin for a staff host accepts traffic only from Cloudflare, and the application (or its platform middleware) verifies the Access JWT (`Cf-Access-Jwt-Assertion`) against the team's public keys on every request, refusing requests without a valid assertion. Edge access is defence in depth in front of, never instead of, the application's own sign-in, factor and session rules (FIX-SEC-004, ADR-0014).
3. **Sequencing.** No staff hostname is created or bound before FIX-SEC-004 Part 4 is merged and the AC-14 live proof passes (rule R-1). The requirement that binds the first staff hostname updates `platform/security/edge/baseline.json` (`accessMechanism: "cloudflare-access"`, `originLock: "cloudflare-access-jwt"`), implements the JWT verification, and proves with a recorded check that the origin refuses a direct request that bypasses the edge.
4. **Identity source for Access.** The Access identity provider configuration (one-time PIN to named staff addresses, or an SSO connection) is an operational setting chosen at build time with the owner; it changes no part of this decision. The named staff list is maintained by the owner.

*Recorded limit, 2027-01-01:* as built for Staging and Development, the edge check covers the two staff web hosts; the API's own checks (session, factors, session age, recent sign-in, role) protect its staff routes. Whether this is accepted for Production is open for the owners.

## Alternatives considered

- **IP allowlist at the edge.** No identity, breaks on network changes, high friction for a small team, and the allowlist itself becomes a secret to manage. Rejected (founder round 8).
- **Application authentication only.** Leaves the staff sign-in surface and assets public and makes every application vulnerability internet-reachable. Rejected: the Constitution's defence-in-depth posture and FIX-SEC-004's purpose argue for an edge layer on staff surfaces.
- **A VPN or tunnel-only private network.** Stronger isolation but new tooling, cost and operational burden out of proportion to a two-application staff surface already behind MFA.

## Consequences

- Staff reach the consoles through a Cloudflare Access sign-in step before the application's own sign-in; two prompts on first visit, then transparent for the Access session length.
- The Fixora Cloudflare account becomes part of the staff security boundary; its own account security (the owner's) matters accordingly.
- No new deployable, no new vendor (Cloudflare already serves the zone) and no new spend on the free plan.
- A future third staff surface inherits this pattern by adding a host to the Access policy and the baseline file.
