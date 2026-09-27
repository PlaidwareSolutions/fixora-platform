# FIXORA
# Operations App Specification
## App-Specific Product & Technical Specification

**Status:** Architecture-aligned implementation specification  
**Parent documents:** Fixora Day-4 Target Architecture & Evolution Blueprint; Fixora Day-4-Compatible Initial Deployment Specification; Fixora Client & Experience Architecture Standard  
**Strategy:** Day-4 capable, Day-1 operable  
**Infrastructure:** Cloudflare + Railway  
**Rule:** This specification defines client behavior. It does not redefine domain ownership, policy authority, payment truth, or other backend architecture.

---


# 1. Application Decision

**Form:** Desktop-first responsive web application

**Primary audience:** Fixora operations agents, AI reviewers, dispatch operators, finance/risk support roles

**Purpose:** Provide a queue-first control center for exceptions, human review, service recovery, dispatch, credential review, payment issues, complaints, claims, and audited manual actions.

# 2. Product Principles

- The application is a client of Fixora domains; it is not a second business-rule engine.
- Server-confirmed state is authoritative.
- Every critical action has a clear success, pending, rejected, and recovery state.
- Human fallback is visible where automation can fail.
- Safety, payment, eligibility, scope, and policy decisions fail closed.
- The experience should reduce uncertainty rather than expose internal architecture.

# 3. Jobs to Be Done

Operations priorities:

- Queue-first rather than feature-first navigation.
- Dense information without losing provenance.
- Unified timeline across domains.
- Every manual action states what it will change before execution.
- Reason capture for overrides.
- Role separation for sensitive actions.
- Fast search with privacy-aware result display.
- Human fallback is a first-class product feature, not an engineering afterthought.

# 4. Information Architecture

```text
Operations Home
├── My Queues
│   ├── AI Review
│   ├── Dispatch Exceptions
│   ├── Credential Review
│   ├── Payment Exceptions
│   ├── Complaints / Claims
│   └── Service Recovery
├── Global Search
├── Case Workspace
│   ├── Timeline
│   ├── Customer / Property
│   ├── Diagnosis
│   ├── Service / Technician
│   ├── Commerce
│   ├── Risk
│   └── Actions
├── Market View
└── My Profile
```

# 5. Route / Screen Inventory

| Area / Route | Screen | Purpose |
|---|---|---|
| /ops | Operations home | Queue health, assignments, SLA risk |
| /ops/queues | Queues | Queue selection and workload |
| /ops/queues/:id | Queue detail | Filter/sort/assign cases |
| /ops/cases/:id | Case workspace | Unified timeline and resolution |
| /ops/search | Global search | Customer/property/job/payment lookup |
| /ops/ai-review/:id | AI review | Evidence, AI output, human disposition |
| /ops/dispatch/:id | Dispatch exception | Matching/assignment intervention |
| /ops/credentials/:id | Credential review | Evidence and eligibility decision workflow |
| /ops/payments/:id | Payment exception | Payment/reconciliation support |
| /ops/claims/:id | Complaint/claim | Risk/service recovery workflow |
| /ops/markets/:id | Market operations | Operational market health |

Routes are illustrative contract names; final URL naming may be adjusted without changing domain ownership.

# 6. Navigation Rules

- Navigation reflects the user's role and current context.
- Deep links should resolve safely after authentication.
- Returning from authentication should preserve the intended destination when authorized.
- Critical in-progress workflows should warn before destructive navigation.
- Badge counts are projections and must reconcile with server state.

# 7. Primary Journeys

## 1. Resolve AI Review

**Goal:** Provide human fallback

```text
AI review queue -> evidence -> model output -> property context -> disposition -> audit -> downstream status
```

**Critical rules:** Human review must not erase original AI output.


## 2. Resolve Dispatch Exception

**Goal:** Recover failed matching

```text
Unmatched request -> inspect supply/constraints -> approved manual action -> assignment or alternate resolution
```

**Critical rules:** Ops uses owning-domain operations, never direct DB updates.


## 3. Review Credential

**Goal:** Protect marketplace eligibility

```text
Credential case -> inspect evidence -> approve/reject/escalate -> policy decision -> audit
```

**Critical rules:** Eligibility fail-closed; reason required.


## 4. Resolve Payment Exception

**Goal:** Recover commerce workflow

```text
Payment case -> provider/internal timeline -> allowed action -> reconciliation -> customer/technician communication
```

**Critical rules:** No arbitrary financial state edits.


## 5. Handle Complaint/Claim

**Goal:** Create accountable recovery

```text
Complaint -> triage -> evidence -> risk/claim state -> actions -> communications -> closure
```

**Critical rules:** Preserve evidence, audit, and role separation.


# 8. Domain and API Dependencies

| Client capability | Owning backend domain | Interaction |
|---|---|---|
| Ops cases/queues | Operations | commands + queries |
| Cross-domain timeline | Operations/read projections | queries |
| AI review | Diagnosis & AI | review commands |
| Dispatch | Marketplace Fulfillment | authorized operations |
| Credentials | Marketplace Supply | authorized operations |
| Payments | Commerce | authorized operations |
| Claims/policy | Trust & Risk | commands/decisions |
| Customer/property | Identity/Home | read-only contextual queries |
| Messages | Engagement | send via governed operations |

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

Operations is online-required for authoritative work.

No offline mutation queue.

If connectivity is lost:
- Preserve unsent notes locally only if safe.
- Mark the workspace disconnected.
- Disable authoritative actions.
- Refetch case/timeline before enabling actions after reconnect.

This avoids privileged stale-state actions.

# 12. Realtime Behavior

Use HTTP as default. Use polling or SSE only where status freshness materially improves the workflow.

On reconnect or SSE restart, refetch authoritative state rather than assuming no events were missed.

# 13. Notifications

Notifications are primarily in-app queue/SLA signals plus selected email/SMS for escalation.

Examples:
- Case assigned
- SLA approaching
- Critical safety escalation
- Payment/payout failure
- Claim escalation
- Credential suspension
- Queue backlog threshold

Notification does not replace queue ownership.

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

- queue_opened
- case_opened
- case_assigned
- manual_action_started/completed/rejected
- ai_review_completed
- dispatch_override_completed
- credential_review_completed
- payment_exception_resolved
- claim_state_changed
- search_performed
- sla_risk_viewed

Sensitive analytics should use IDs/categories rather than raw case text.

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

- Strong RBAC and market scope.
- High-impact actions audited with reason.
- No shared admin accounts.
- Sensitive evidence displayed only when needed.
- Consider recent-auth confirmation for high-risk actions.
- Search results must honor authorization.
- Prevent arbitrary direct state editing.
- Session policy can be stricter than consumer apps.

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

- Full policy administration; belongs in Management Console.
- Raw database editing.
- Generic SQL console.
- Unrestricted impersonation.
- Mobile-first operations workflows.
- Advanced workforce forecasting UI until operational need is proven.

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
