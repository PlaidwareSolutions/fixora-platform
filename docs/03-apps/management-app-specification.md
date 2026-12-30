# FIXORA
# Management Console Specification
## App-Specific Product & Technical Specification

**Status:** Architecture-aligned implementation specification  
**Parent documents:** Fixora Day-4 Target Architecture & Evolution Blueprint; Fixora Day-4-Compatible Initial Deployment Specification; Fixora Client & Experience Architecture Standard  
**Strategy:** Day-4 capable, Day-1 operable  
**Infrastructure:** Cloudflare + Railway  
**Rule:** This specification defines client behavior. It does not redefine domain ownership, policy authority, payment truth, or other backend architecture.

---


# 1. Application Decision

**Form:** Desktop-first privileged web application

**Primary audience:** Authorized Fixora platform administrators, market managers, policy/configuration owners, designated product/AI/partner administrators

**Purpose:** Provide controlled administration of markets, policies, feature flags, model rollouts, configuration, partner integrations, access, and platform health without exposing raw infrastructure or bypassing domain governance.

# 2. Product Principles

- The application is a client of Fixora domains; it is not a second business-rule engine.
- Server-confirmed state is authoritative.
- Every critical action has a clear success, pending, rejected, and recovery state.
- Human fallback is visible where automation can fail.
- Safety, payment, eligibility, scope, and policy decisions fail closed.
- The experience should reduce uncertainty rather than expose internal architecture.

# 3. Jobs to Be Done

Management priorities:

- Make dangerous changes difficult to perform accidentally.
- Separate draft, validation, approval, activation, and rollback.
- Preserve immutable change history.
- Scope configuration by environment/market/trade/effective date where relevant.
- Distinguish policy from feature flags and ordinary configuration.
- Never expose raw secrets after storage.
- Prefer governed controls over generic database/admin tooling.

# 4. Information Architecture

```text
Management
├── Markets
├── Policies
│   ├── Definitions
│   ├── Versions
│   └── Decisions / Simulation
├── Feature Flags
├── Configuration
├── AI / Model Rollouts
├── Pricing Configuration
├── Partners / Integrations
├── Access Administration
├── Platform Health
└── Audit / Change History
```

# 5. Route / Screen Inventory

| Area / Route | Screen | Purpose |
|---|---|---|
| /manage | Management home | High-level configuration and health |
| /manage/markets | Markets | Market/service-region configuration |
| /manage/policies | Policies | Policy definitions and versions |
| /manage/policies/:id | Policy detail | Draft/version/effective scope |
| /manage/flags | Feature flags | Rollout configuration |
| /manage/config | Configuration | Non-policy platform/business config |
| /manage/ai | AI rollouts | Provider/model/prompt rollout controls |
| /manage/pricing | Pricing configuration | Governed pricing configuration |
| /manage/partners | Partners | Integration configuration/status |
| /manage/access | Access administration | Privileged roles/permissions |
| /manage/health | Platform health | Operational health summary |
| /manage/audit | Audit history | Administrative change history |

Routes are illustrative contract names; final URL naming may be adjusted without changing domain ownership.

# 6. Navigation Rules

- Navigation reflects the user's role and current context.
- Deep links should resolve safely after authentication.
- Returning from authentication should preserve the intended destination when authorized.
- Critical in-progress workflows should warn before destructive navigation.
- Badge counts are projections and must reconcile with server state.

# 7. Primary Journeys

## 1. Create Policy Version

**Goal:** Govern rule change

```text
Policy -> draft version -> scope/effective date -> validation/simulation -> approval -> activate -> audit
```

**Critical rules:** No silent in-place mutation of historical policy.


## 2. Roll Out Feature

**Goal:** Control exposure

```text
Flag -> target environment/market/cohort -> percentage -> activate -> monitor -> expand/rollback
```

**Critical rules:** Flag cannot replace server authz/policy.


## 3. Roll Out AI Model

**Goal:** Control AI change

```text
Use case -> model/prompt version -> evaluation evidence -> staged rollout -> monitor -> rollback/expand
```

**Critical rules:** AI output remains governed and comparable to human/technician outcomes.


## 4. Configure Market

**Goal:** Open/modify service region

```text
Market -> trades/services -> operational dependencies -> effective state -> audit
```

**Critical rules:** Market configuration should not hardcode unapproved commercial/risk thresholds.


## 5. Manage Partner Integration

**Goal:** Control external dependency

```text
Partner -> credentials/config -> test -> activate -> health -> rotate/disable
```

**Critical rules:** Secrets not displayed after creation; partner failure must not corrupt core state.


## 6. Administer Privileged Access

**Goal:** Control management authority

```text
User -> role/scope -> approval -> activate -> audit -> revoke
```

**Critical rules:** No shared admin identity; least privilege.


# 8. Domain and API Dependencies

| Client capability | Owning backend domain | Interaction |
|---|---|---|
| Markets/config | Platform/Geospatial + relevant domains | governed commands |
| Policies | Trust & Risk | versioned commands |
| Feature flags | Platform | commands |
| AI rollout | Diagnosis & AI / AI platform | versioned config |
| Pricing config | Relevant policy/config owners | governed commands |
| Partners | Ecosystem | commands |
| Access | Customer & Identity | privileged commands |
| Health/audit | Platform/Operations | queries |

The client MUST NOT write domain tables or bypass owning-domain APIs.

# 9. Client State Model

Use four categories:

```text
Remote authoritative state
Query/cache projection
Local UI/form state
Draft/pending intent
```

State libraries are implementation choices. The architecture requires clear ownership and invalidation, not a specific library.

# 10. Authentication and Authorization

- Use shared Fixora auth client.
- Server authorization is final.
- Route guards improve UX but do not grant permission.
- Session expiry preserves safe drafts.
- Sensitive actions may require recent authentication.
- Access-denied states must not leak protected data.

# 11. Offline / Connectivity Behavior

Management Console is online-only for authoritative actions.

No offline mutation queue.

If disconnected, all mutation controls become unavailable. After reconnect, refetch the current version before allowing edits or activation.

# 12. Realtime Behavior

Use HTTP as default. Use polling or SSE only where status freshness materially improves the workflow.

On reconnect or SSE restart, refetch authoritative state rather than assuming no events were missed.

# 13. Notifications

Notifications:

- Policy activation/failure
- Feature rollout anomaly
- AI rollout alert
- Integration failure
- Secret/credential expiration
- Privileged access change
- Platform incident
- Configuration approval request

Critical alerts may also route to external incident channels later.

# 14. Error and Recovery UX

The application must handle:

- Validation failure
- Authorization failure
- Policy rejection
- Stale entity/version conflict
- Provider failure
- Media failure
- Network/offline
- Session expiration
- Unexpected server failure

Where human operations can resolve the issue, provide a support/escalation path rather than an endless retry loop.

# 15. Analytics

Examples:

- policy_draft_created
- policy_validation_run
- policy_version_activated/rolled_back
- flag_changed
- ai_rollout_started/expanded/rolled_back
- market_configuration_changed
- partner_integration_changed
- privileged_access_changed
- audit_history_viewed

Administrative analytics must preserve actor/action accountability.

Server-side canonical events remain the source for business outcomes.

# 16. Accessibility

Target WCAG 2.2 AA where practical.

Required:

- Keyboard support where relevant
- Semantic structure
- Accessible labels
- Visible focus
- Error association
- Screen-reader status updates
- Touch target sizing for mobile surfaces
- Reduced-motion support
- Accessible media alternatives

# 17. Security and Privacy

- Strongest RBAC of all clients.
- Recent-auth/MFA policy where supported for high-impact actions.
- All material changes audited.
- No raw database console.
- No secret re-display.
- CSRF/XSS protections.
- Market/environment scoping.
- Change confirmation and reason for destructive/high-impact actions.
- Separation of duties can be introduced for selected changes.

# 18. Performance Targets

Architecture goals:

- Fast first meaningful experience on typical consumer/mobile networks where applicable.
- Avoid large blocking bundles.
- Lazy-load heavy media/map/admin modules.
- Compress/resize media client-side only when quality and evidence requirements allow.
- Do not keep requests open for long-running AI/worker operations.
- Show state/progress and poll/subscribe instead.

Numeric SLOs should be finalized with production telemetry rather than invented here.

# 19. Feature Flags

Use flags for controlled rollout of:

- New workflows
- AI result presentation
- Realtime features
- New capture flows
- Experimental marketplace features

Flags do not replace server authorization or policy.

# 20. Observability

Capture:

- App/build version
- Route/screen
- Runtime errors
- API failures
- Correlation IDs
- Network state where relevant
- Media failures
- Permission failures
- Critical workflow abandonment
- Feature-flag exposure

# 21. Testing

Minimum:

- Component tests
- Contract tests
- Critical E2E journeys
- Authorization negative tests
- Error/recovery tests
- Accessibility checks
- Cross-browser/device coverage appropriate to this app
- Feature-flag tests

# 22. Acceptance Criteria for Initial Production Release

The initial release is ready when:

1. Authentication and authorization are proven.
2. Core navigation is stable.
3. Critical journeys complete end-to-end against staging.
4. Loading/error/empty states are implemented.
5. Audit-relevant actions reach backend audit.
6. Correlation IDs appear in client/server telemetry.
7. Accessibility checks pass agreed gates.
8. Analytics events are documented.
9. Failure paths have recovery or Ops fallback.
10. No client-only business invariant exists.

# 23. Deliberately Deferred

- General-purpose cloud infrastructure console.
- Database shell.
- Arbitrary event publishing.
- Arbitrary payment mutation.
- Unrestricted user impersonation.
- Mobile-first administration.
- Fully automated policy changes without governance.

# 24. Claude Implementation Guidance

For each feature Claude must identify:

```text
owning domain
API/query/command
required permission
policy decision
client state
offline classification
idempotency requirement
eventual/realtime status behavior
error codes
analytics
tests
```

Claude must not invent founder/legal/commercial thresholds.

# 25. Definition of Done

A feature is done when implementation, tests, contracts, telemetry, accessibility, error states, and documentation agree with this specification and the parent architecture documents.

---

# Amendment 2026-11-28: FIX-MGMT-001 (privileged authentication and session shell)

Record: `docs/implementation/FIX-MGMT-001-plan.md`. Numbered M-1 onward for this specification.

- **M-1. One access gate.** Every route, including an unknown one, renders inside one gate in the root layout; nothing of the application renders until the server has admitted the person. Admission is two server reads: `GetCurrentUserContext` (registered, `ACTIVE`, the entry permission in the effective permissions) and one staff-only read under `/manage` (today `listPolicies`, data discarded), whose answer carries the staff second-factor and 8-hour session rules. The entry permission stands in for a Management key that does not exist and admits `platform_admin` only (OD-0012-3 answered "not now", founder round 23); navigation follows the effective permissions (ADR-0012 R19), never role names. Section 10 ("route guards improve UX but do not grant permission") is unchanged: every call is authorised by its route.
- **M-2. Typed text outlives a transient failure.** Section 10 ("session expiry preserves safe drafts") is met as in Operations amendment A-43: an in-memory draft store above the gate, never in browser storage, cleared on sign-out, never given to another person and cleared when access is refused for the person.
- **M-3. Online-only, shown.** Section 11 is met by the shell: while the browser is offline, or the last access re-ask could not be answered, every screen is told that authoritative actions are unavailable and a notice says so; on reconnect the server is asked again and screens refetch the current version before enabling edits.
- **M-4. Recent sign-in.** Section 10 ("sensitive actions may require recent authentication") and section 17: before a power action's confirmation a screen may ask the server's recent sign-in verdict (`confirmRecentSignIn`); a refusal asks the person to sign in again in place, keeping what was typed. The server enforces the window on the command itself.

# Amendment 2026-12-29: FIX-MGMT-008 (the lowest job prices)

Record: `docs/implementation/FIX-MGMT-008-plan.md`. The text above is unchanged and reads together with this note.

- **`/manage/pricing` (section 5)** shows the lowest job price of each trade and place, in dollars, in one table with the next step of each row. A price is a version of the policy `service.minimum-job-price` (owner: Service Execution), so section 8's "governed commands" are the policy commands of Trust & Risk. The page needs `trade.manage` beside the entry permission.
- **`/manage/config` (sections 4 and 5)** shows the business settings of ADR-0024 (record: `docs/implementation/FIX-MGMT-008-part-2-plan.md`). One exists, the support contact: what customers and companies see now, the change that is open with its one next step, and going back to the contact before. The page needs `business-setting.read`; its steps need `business-setting.draft` and `business-setting.decide`. A second person approves; approval and activation ask for a recent sign-in.
