# OD-HO-001-04 Identity Provider, Sign-in Rules and Finding Z-7

| Record | |
| --- | --- |
| ID | OD-HO-001-04 (identity provider vendor), with Z-7 (step-up, recent authentication, MFA), OD-ID-002-02 (what "verified" means), OD-ID-002-03 and OD-ID-002-04 |
| Register timing | Wave 1 entry gate 5: before FIX-HO-001 (`docs/execution/wave-1/execution-sequence.md`) |
| Decided | 2026-11-02 (rounds 1 and 2) and 2026-11-03 UTC (round 3) |
| Decided by | Founder (Nawaz) |
| How | Three structured question rounds. Each question gave the background, the options and their trade-offs. Engineering researched the options and checked them against the repository's requirements, but made no recommendation on the vendor (Architecture Constitution section 33) |
| Status | DECIDED. The vendor's terms, DPA and prices must be re-checked before the first production use (see Follow-ups) |

## Decision

1. **Vendor: Stytch** (managed, consumer authentication). Development and Staging start on the free tier, which covers up to 10,000 monthly active users, so nothing is committed or spent now. No new Railway service is added.
2. **Homeowner sign-in:** email one-time code, passkeys, Sign in with Google and Sign in with Apple, plus email and password.
3. **Technicians and contractor admins** sign in the same ways as homeowners. There is no phone or SMS sign-in.
4. **Fixora staff** (operations and management consoles) are ordinary accounts with the same provider. Multi-factor authentication is always required for them. Their authority comes from Fixora roles (`platform_admin`, ADR-0012), not from the provider.
5. **Multi-factor authentication (MFA)** is optional for homeowners and technicians, and required for staff.
6. **Recent sign-in (step-up, Z-7):** the person must have signed in within the last **15 minutes** before these actions:
   - staff power actions: assigning roles, reinstating users, approving or activating policies, placing or releasing legal holds;
   - account closure or deletion, and changing the sign-in email or phone;
   - money actions when they arrive (payout or bank-detail changes, refunds, credential overrides).
7. **Session lengths:**
   - homeowners stay signed in up to 30 days;
   - technicians up to 12 hours (a field shift);
   - staff up to 8 hours;
   - a removed staff member is cut off within minutes.
8. **"Verified" (OD-ID-002-02):** an account becomes `ACTIVE` once its email address is verified. The email code or link proves it.
9. **Homeowner role (OD-ID-002-03):** registration assigns the `homeowner` role automatically, in the same step. It is recorded in the audit log as done by a registered Fixora system actor.
10. **Composition entry (OD-ID-002-04):** the `./application` entry that FIX-ID-002 added, used only by the apps' startup code to wire up commands, is confirmed as the standard pattern for every domain's commands.

## Context the founder decided with

- **Hosting.** The founder first asked whether Fixora could self-host now to avoid vendor spend. Engineering's estimate was that self-hosting on Railway costs money: about $15-25 per environment per month for Keycloak and about $10-15 for Zitadel. It would also need an ADR and a new service, while several managed free tiers cost $0 at Fixora's scale. The founder chose a managed free tier, with a documented export so that a later switch stays possible.
- **The shortlist.** It was filtered by the answers above. Firebase was excluded because it has no email code sign-in. Auth0 was excluded because its free plan has no MFA, which staff need. Cognito and WorkOS were excluded because they document no credential export. The vendors offered were Zitadel Cloud, Clerk, Stytch and Descope.
- **Stytch facts as researched on 2026-11-02, from Stytch's public pages:**
  - US-only servers, a DPA with standard contractual clauses, and SOC 2 Type II.
  - Free up to 10,000 monthly active users. The price above that is not published (sales quote).
  - Sign-in screens are embedded on Fixora's own pages rather than on a hosted page.
  - Password hashes (scrypt) can be exported through Stytch support. Passkeys and authenticator-app secrets cannot be exported, so users would re-enrol them after a move.
  - Twilio completed its acquisition of Stytch in 2025.

## Consequences for engineering

- **Recent-sign-in ADR (required).** Fixora's authentication port currently returns only provider and subject. Enforcing rule 6 on the server needs the session's authentication factors and their times, which Stytch's session tokens carry. Passing them through `platform/auth` is a material change and needs an ADR, as the repository already notes (Z-7).
- **Session transport decision.** Stytch's browser session cookie is readable by page scripts by default. The HttpOnly mode needs a custom domain, works only in Stytch's live environment, and turns the integration into cookie transport. That is open decision OD-HO-001-02, decided by an ADR before or within FIX-HO-001.
- **Screens built by Fixora.** Stytch's pre-built UI does not support MFA, so FIX-HO-001 and the staff consoles build the MFA and step-up screens.
- **Five apps.** Separate client registrations per app come through Stytch Connected Apps (standard OAuth/OIDC with PKCE). FIX-HO-001 settles the exact integration.
- **Homeowner role at sign-up (rule 9).** This needs a registered system actor and an `AssignRole` write in `RegisterUser`. It is implemented by FIX-ID-005 or FIX-HO-001, whichever comes first, and recorded as a backlog follow-up.

## Follow-ups (owner actions)

- Create the Stytch project with Live and Test environments, and the Development and Staging test environments, on the Plaidware business account (the one Fixora's Cloudflare and Railway use). Store the secrets as sealed Railway variables, never in chat or the repository.
- Re-check Stytch's pricing above 10,000 monthly active users, its DPA, and the custom-domain cost before beta.
- Counsel brief question 1.4 (must deletion reach the sign-in provider) applies to Stytch. Stytch's documentation states support for right-to-be-forgotten deletion.
