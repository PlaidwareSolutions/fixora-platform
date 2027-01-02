# FIXORA
# Contractor Portal Specification
## App-Specific Product & Technical Specification

**Status:** Architecture-aligned implementation specification  
**Parent documents:** Fixora Day-4 Target Architecture & Evolution Blueprint; Fixora Day-4-Compatible Initial Deployment Specification; Fixora Client & Experience Architecture Standard  
**Strategy:** Day-4 capable, Day-1 operable  
**Infrastructure:** Cloudflare + Railway  
**Rule:** This specification defines client behavior. It does not redefine domain ownership, policy authority, payment truth, or other backend architecture.

---


# 1. Application Decision

**Form:** Responsive web application

**Primary audience:** Contractor owners, office managers, contractor administrators

**Purpose:** Let service companies manage their Fixora organization, technician roster, credentials, insurance, service areas, availability, performance, and payout reporting.

# 2. Product Principles

- The application is a client of Fixora domains; it is not a second business-rule engine.
- Server-confirmed state is authoritative.
- Every critical action has a clear success, pending, rejected, and recovery state.
- Human fallback is visible where automation can fail.
- Safety, payment, eligibility, scope, and policy decisions fail closed.
- The experience should reduce uncertainty rather than expose internal architecture.

# 3. Jobs to Be Done

Contractor priorities:

- Make compliance status obvious.
- Distinguish organization-level and technician-level requirements.
- Show why a technician is ineligible without exposing internal-only risk details.
- Support office desktop workflows while remaining usable on a phone.
- Keep payout reporting understandable and exportable.
- Never let contractor administrators bypass Fixora eligibility policy.

# 4. Information Architecture

```text
Dashboard
├── Organization
├── Technicians
│   ├── Roster
│   ├── Invitations
│   └── Technician Detail
├── Credentials
├── Insurance
├── Service Areas
├── Availability
├── Jobs / Performance
├── Payout Reports
└── Account / Users
```

# 5. Route / Screen Inventory

| Area / Route | Screen | Purpose |
|---|---|---|
| /contractor | Dashboard | Organization health, alerts, activity |
| /contractor/profile | Organization | Business profile and contacts |
| /contractor/technicians | Technicians | Roster and status |
| /contractor/technicians/invite | Invite technician | Create invitation |
| /contractor/technicians/:id | Technician detail | Skills, eligibility, credentials |
| /contractor/credentials | Credentials | Organization credential status |
| /contractor/insurance | Insurance | Policies and expiration |
| /contractor/service-areas | Service areas | Territories/trades |
| /contractor/availability | Availability | Organization/technician availability context |
| /contractor/jobs | Jobs | Completed/active performance view |
| /contractor/payouts | Payout reports | Payout summaries and reconciliation-facing reports |
| /contractor/users | Portal users | Organization admin access |

Routes are illustrative contract names; final URL naming may be adjusted without changing domain ownership.

# 6. Navigation Rules

- Navigation reflects the user's role and current context.
- Deep links should resolve safely after authentication.
- Returning from authentication should preserve the intended destination when authorized.
- Critical in-progress workflows should warn before destructive navigation.
- Badge counts are projections and must reconcile with server state.

# 7. Primary Journeys

## 1. Onboard Contractor

**Goal:** Create eligible supply organization

```text
Invite/sign up -> organization profile -> required documents -> payment onboarding -> review -> approved/active
```

**Critical rules:** Approval/eligibility remains Marketplace Supply/Trust policy.


## 2. Manage Roster

**Goal:** Keep technician organization accurate

```text
Roster -> invite technician -> technician completes requirements -> status visible
```

**Critical rules:** Contractor admin cannot override credential eligibility.


## 3. Maintain Credentials

**Goal:** Avoid service interruption

```text
Expiration alert -> upload replacement -> review -> status update
```

**Critical rules:** Uploaded document does not become approved until server workflow completes.


## 4. Manage Territory

**Goal:** Express supply coverage

```text
Service areas -> select market/zone/trade -> submit -> policy/ops validation -> active
```

**Critical rules:** Territory changes may affect future matching, not retroactively rewrite assignments.


## 5. Review Performance & Payouts

**Goal:** Understand business relationship

```text
Jobs/performance -> payout reports -> exceptions -> support
```

**Critical rules:** Portal is reporting/control surface; Commerce remains financial truth.


# 8. Domain and API Dependencies

| Client capability | Owning backend domain | Interaction |
|---|---|---|
| Organization/technicians | Marketplace Supply | commands + queries |
| Credentials/insurance | Marketplace Supply | commands + status |
| Eligibility/policy | Trust & Risk | server decisions |
| Service zones | Marketplace Supply/Geospatial | commands |
| Assignments/jobs | Fulfillment/Service Execution | read projections |
| Payouts | Commerce | read/report status |
| Invitations/users | Customer & Identity | commands |
| Notifications | Engagement | preferences/status |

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

Online-first responsive web.

Safe local behavior is limited to ordinary form drafts.

Credential uploads may recover interrupted uploads, but approval status is always server-confirmed.

No offline eligibility, roster mutation, payout action, or territory commitment.

# 12. Realtime Behavior

Use HTTP as default. Use polling or SSE only where status freshness materially improves the workflow.

On reconnect or SSE restart, refetch authoritative state rather than assuming no events were missed.

# 13. Notifications

Key notifications:

- Technician invitation
- Credential/insurance expiring
- Credential approved/rejected
- Technician eligibility changed
- Service-area change
- Payout issued/failed
- Performance/service-quality alert
- Account/admin access change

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

- contractor_onboarding_started/completed
- technician_invited
- credential_upload_started/completed
- service_area_updated
- roster_filtered
- payout_report_viewed/exported
- eligibility_detail_viewed
- portal_user_invited

Do not treat client upload completion as credential approval.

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

- Organization-scoped authorization.
- Contractor admin cannot access unrelated contractors.
- Credential documents are private.
- Financial reports require appropriate role.
- User invitations are auditable.
- Avoid exposing unnecessary customer PII in job history.
- Download/export actions should be logged where appropriate.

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

- Full accounting system.
- Payroll.
- Contractor CRM.
- Inventory ERP.
- Direct policy override.
- Direct technician payout manipulation.
- Native mobile contractor app.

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

# Amendment 2026-11-27: section 5, Jobs (FIX-CON-009 Part 2)

Recorded under the delegated authority of the engineering lead for spec amendments; the text above is unchanged and reads together with it. Section 5's **`/contractor/jobs`, Jobs** is built at **`/jobs`** (the app's routes carry no `/contractor` prefix; section 5 calls its routes illustrative), with a menu entry "Jobs" for the company's administrators only. Its "completed/active performance view" is read with OD-W5-15 as decided on 2026-11-16 (option A): counts and statuses of the company's own assignments and work orders only, from `getContractorJobReport` (Marketplace Supply names the company's technician rows, Marketplace Fulfillment counts their assignments, Service Execution their work orders; section 8's "read projections" are live counts for the pilot, gap G-CON-009-1). The screen shows two tables at company level: the assignments live now and those ended by each closed reason, and the work orders in each closed state, every row of the contract with its count, zero included, and the time the counts were read (UTC). A key the app does not know (a newer server) is its own row labelled "Unknown status", never dropped or added into another row; an answer missing a listed key, or naming another company, is shown as an error, never as zeros. When every count is zero the screen says plainly that the company has no assignments or work orders yet. Nothing is derived: no total, share, rate, comparison, ranking, chart, period, target or per-technician figure, and no technician is named. A refusal says the report is not available; any other failure (including the server's refusal to count more than 1,000 technician rows of one company) shows the error with a retry and its support reference; a re-read ("Count again") that fails shows the error and none of the earlier counts. A technician-role member has no entry and is told the report is not available without a request. Nothing is cached or stored on the device. Funnel name `job_report_viewed` (name only). This note chooses no value.

# Amendment 2026-12-30: section 5, Notifications (FIX-CON-013 Part 3)

Recorded under the delegated authority of the engineering lead for spec amendments; the text above is unchanged and reads together with it. The app has a page **`/notifications`**, with a menu entry "Notifications" for the company's administrators only and the server's unread number beside it (on a phone also on the closed menu button). It shows the in-app notices of the signed-in account, newest first, from `listNotifications`, `getUnreadNotificationCount` and `markNotificationRead`. A notice about a request for the company's payment setup leads to `/payouts`. A notice that is not about this company, such as one the person has as a homeowner, is plain text without a link and says so. A technician-role member has no entry and is refused the page without a request. Nothing is kept on the device. The choices and what is still open are in `docs/implementation/FIX-CON-013-plan.md` (D-23 to D-25).

# Amendment 2027-01-02: documents that are photos (FIX-CON-005)

A licence or insurance document that is a picture is sent as a copy without what the phone wrote beside it (place, time, device), made on the device before its size and type are declared; the rules are those of the homeowner app's amendment of the same day. A picture that cannot be made clean is refused with a sentence and nothing is sent. A PDF or another document is sent as it is.
