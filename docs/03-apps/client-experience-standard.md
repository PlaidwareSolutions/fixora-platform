# FIXORA
# Client & Experience Architecture Standard
## Shared Rules for All Fixora Client Applications

**Status:** Architecture-aligned implementation specification  
**Parent documents:** Fixora Day-4 Target Architecture & Evolution Blueprint; Fixora Day-4-Compatible Initial Deployment Specification; Fixora Client & Experience Architecture Standard  
**Strategy:** Day-4 capable, Day-1 operable  
**Infrastructure:** Cloudflare + Railway  
**Rule:** This specification defines client behavior. It does not redefine domain ownership, policy authority, payment truth, or other backend architecture.

---


# 1. Purpose

This standard is the shared client-side architecture source of truth for all Fixora experiences. It sits between the platform architecture and the individual application specifications.

It prevents the Homeowner, Technician, Operations, Contractor, and Management applications from independently inventing authentication, API, caching, PWA, offline, media, realtime, analytics, security, accessibility, or error-handling patterns.

# 2. Approved Experience Forms

| Experience | Initial form | Primary device | Day-4 direction |
|---|---|---|---|
| Homeowner | Mobile-first installable PWA | Phone | PWA default; native only if evidence justifies |
| Technician | Mobile-first installable PWA | Phone | Preserve native iOS/Android seam |
| Operations | Desktop-first responsive web | Desktop/laptop | Web |
| Contractor | Responsive web | Desktop + phone | Web |
| Management | Desktop-first privileged web | Desktop/laptop | Web |

# 3. Authority Model

```text
Server/domain state        = authoritative
API query cache            = derived
PWA local cache            = derived
Offline draft              = uncommitted user work
Pending offline mutation   = uncommitted intent
Analytics state            = derived
```

Clients MUST distinguish pending/uncommitted work from server-confirmed state.

# 4. Shared Client Architecture

```text
Experience UI
   |
Application state / forms / view models
   |
Shared API Client
   |
Auth + correlation + version metadata
   |
Fixora API
   |
Canonical domains
```

Shared packages SHOULD include:

```text
ui
design-system
auth-client
api-client
pwa-core
offline-sync
media-capture
notifications-client
observability-client
validation
shared-types
```

Business rules MUST remain server-side. Client validation improves UX but does not replace backend validation.

# 5. Authentication

All clients use the common authentication adapter.

Requirements:

- Secure session/token handling.
- No provider secret in browser code.
- Session expiration is handled explicitly.
- Reauthentication does not silently discard drafts.
- Privileged applications may require stronger authentication.
- Authentication establishes identity; authorization remains a server responsibility.

# 6. Authorization

The UI MAY hide inaccessible functions, but backend authorization is final.

Every privileged mutation MUST be authorized on the server using current roles, permissions, relationships, market scope, and policy.

A stale client role cache MUST NOT grant access.

# 7. API Client Standard

The shared API client SHOULD attach:

```text
request_id
correlation_id
client_app
client_version
build_id
locale
timezone
idempotency_key where required
```

The client MUST use typed/versioned contracts generated or validated from the API specification.

Clients MUST NOT parse English error text to determine business behavior.

# 8. Client Error Model

Map stable server error codes into user-appropriate experiences.

Categories include:

```text
AUTH_*
VALIDATION_*
POLICY_*
CONFLICT_*
NOT_FOUND_*
PAYMENT_*
PROVIDER_*
AI_*
MEDIA_*
QUEUE_*
INTEGRATION_*
INTERNAL_*
```

Every app needs patterns for:

- Inline validation
- Recoverable error
- Retryable provider failure
- Conflict/stale state
- Access denied
- Session expired
- Offline
- Unexpected failure
- Human-support escalation

# 9. PWA Standard

Homeowner and Technician applications require:

- Web App Manifest
- Service worker
- Installability
- App icons/splash assets
- Standalone display support where appropriate
- Build/version identity
- Safe service-worker lifecycle
- Explicit cache policy
- Permission-aware camera/media behavior
- Telemetry
- Responsive/touch design

# 10. Service Worker Cache Policy

Default:

```text
Versioned static assets  -> cache-first
Navigation/app shell     -> network-first with safe fallback
Normal API reads         -> network-first
Approved low-risk reads  -> stale-while-revalidate
Mutations                -> server authoritative
```

Never blindly cache:

- Payment state
- Scope approvals
- Eligibility decisions
- Policy decisions
- Privileged management responses
- Sensitive signed media URLs

# 11. PWA Update Strategy

Every build exposes:

```text
app_name
app_version
build_id
deployed_at
supported_api_contract_range
```

A new service worker MUST NOT silently interrupt a critical workflow.

Update behavior:

1. Detect new build.
2. Determine whether current workflow can safely reload.
3. Notify the user when action is required.
4. Version caches.
5. Preserve compatible drafts.
6. Migrate or safely reject incompatible pending local state.
7. Telemetry records update failures.

# 12. Offline Strategy

Fixora is **online-authoritative**, not an offline replicated database.

Homeowner offline support is deliberately limited.

Technician offline support is stronger because field connectivity is unreliable.

Offline mutations MUST be allowlisted by operation type.

# 13. Offline Mutation Contract

```json
{
  "operation_id": "uuid",
  "operation_type": "service.add_completion_evidence_metadata",
  "operation_version": 1,
  "entity_type": "WorkOrder",
  "entity_id": "uuid",
  "expected_entity_version": 12,
  "created_at": "ISO-8601",
  "payload": {}
}
```

On replay the server MUST:

- Authenticate current actor.
- Re-authorize.
- Re-evaluate policy.
- Validate entity version.
- Enforce idempotency.
- Return committed, conflict, or rejected.
- Audit material actions.

# 14. Local Persistence

Local persistence SHOULD be minimized.

Allowed examples:

- Non-sensitive UI preferences
- Draft intake
- Current technician job context
- Pending operation envelope
- Evidence upload metadata

Do not store secrets or unrestricted sensitive media URLs.

Sensitive local data requires explicit classification and retention behavior.

# 15. Media Capture & Upload

Shared media flow:

```text
Capture/select
   |
Local validation
   |
Request upload authorization
   |
Direct signed upload to R2
   |
Confirm upload
   |
Server MediaAsset state
   |
Processing/event
```

Client MUST show upload state separately from capture state.

# 16. Media State Model

```text
SELECTED_OR_CAPTURED
VALIDATING
UPLOAD_AUTHORIZED
UPLOAD_PENDING
UPLOADING
UPLOADED
PROCESSING
READY
FAILED
REMOVED
```

Technician evidence may add `CAPTURED_LOCAL` before upload.

# 17. Camera & Permission UX

Permission requests should be contextual, not requested indiscriminately at first launch.

If permission is denied:

- Explain why it is needed.
- Offer file selection when feasible.
- Preserve other workflow progress.
- Do not trap the user in a dead end unless evidence is mandatory.

# 18. Location Standard

Location access must be purpose-specific.

Homeowner location is not required merely to use Fixora.

Technician location may support dispatch/ETA/arrival, but background tracking must be explicitly governed by product, privacy, and platform constraints.

The server remains authoritative for assignment state.

# 19. Notifications

Use Engagement domain contracts.

Clients consume notification state; they do not directly embed provider SDK business logic.

Channels may include:

- In-app
- Email
- SMS
- Web push
- Future native push

Notification preferences and consent remain server-governed.

# 20. Realtime

Default progression:

```text
HTTP
  -> polling
  -> SSE for selected status streams
  -> specialized realtime only where justified
```

Realtime transport MUST NOT become business truth.

Reconnect requires fetching authoritative state.

# 21. Forms & Validation

Use shared validation schemas where possible.

Rules:

- Client validates format and completeness.
- Server validates business invariants.
- Preserve user input across recoverable errors.
- Show field-specific errors when available.
- Do not silently coerce important financial or scope values.

# 22. Accessibility

Target WCAG 2.2 AA for customer-facing and workforce experiences where practical.

Requirements include:

- Keyboard access
- Visible focus
- Semantic headings
- Labels
- Error associations
- Sufficient contrast
- Touch target sizing
- Reduced-motion respect
- Captions/transcripts where media requires them
- Screen-reader-friendly status changes

# 23. Responsive Design

Use shared breakpoints/tokens, but each app optimizes for its primary context.

Homeowner and Technician: phone first.

Operations and Management: desktop first.

Contractor: desktop and phone both supported.

# 24. Design System

Shared design tokens:

- Typography
- Spacing
- Radius
- Elevation
- Semantic colors
- Status states
- Form components
- Dialogs
- Toasts
- Tables
- Cards
- Navigation
- Empty/loading/error states

Domain-specific UX MAY extend components without forking the core design language.

# 25. Loading & Async UX

Every async operation needs an explicit state:

```text
idle
loading
success
recoverable_error
terminal_error
```

Long-running operations should expose progress/state rather than holding a request open.

# 26. Conflict UX

When expected version differs from current server state:

- Do not overwrite silently.
- Fetch current state.
- Explain what changed.
- Preserve local draft where safe.
- Offer reapply/review when supported.
- Escalate if the conflict affects money, scope, safety, or assignment.

# 27. Feature Flags

Clients may use feature flags for presentation/rollout.

Security or business eligibility MUST NOT depend only on client-side flags.

# 28. Analytics

Client events SHOULD identify:

```text
event_name
client_app
client_version
session_id
market_id when appropriate
screen/route
correlation_id where appropriate
```

Do not include secrets or unnecessary sensitive content.

Business conversion truth should be reconciled with server-side canonical events.

# 29. Observability

All clients should report:

- Build/version
- JS/runtime errors
- Route/screen
- API failures
- Network/offline transitions
- Service-worker/update failures
- Media upload failures
- Sync conflicts
- Performance metrics

# 30. Security

Required:

- CSP appropriate to application
- Secure cookies/tokens
- CSRF protection where applicable
- XSS-safe rendering
- Dependency hygiene
- No secrets in bundle
- Signed media access
- Server authorization
- Privileged route protection
- Minimal local sensitive data

# 31. Privacy

Clients should support:

- Consent-aware experiences
- Communication preference links
- Data export/deletion entry points
- Clear media purpose
- Clear location purpose
- Retention-aware local cleanup

# 32. Client Version Compatibility

API evolution should support a bounded compatibility window.

If a client is below minimum supported version:

```text
CLIENT_VERSION_UNSUPPORTED
```

The UI should require refresh/update before incompatible mutations.

# 33. Future Native Client Rule

Backend APIs MUST NOT depend on:

- Browser local-storage IDs
- Service-worker-only semantics
- Browser-only auth assumptions
- Browser-only media formats
- DOM state

A future native technician or homeowner client should reuse API, authz, media, idempotency, and event/status contracts.

# 34. Testing Standard

Every client requires:

- Unit/component tests
- Contract tests
- Accessibility checks
- Critical E2E flows
- Auth/session tests
- Error-state tests
- Feature-flag tests
- Cross-browser checks appropriate to audience

PWA tests additionally require:

- Installability
- Service-worker lifecycle
- Cache invalidation
- Offline transition
- Replay/idempotency
- Stale build
- Interrupted upload
- Permission denial

# 35. Definition of Done for Client Features

A client feature is complete only when:

1. Route/screen behavior is defined.
2. API contract is identified.
3. Authz is enforced server-side.
4. Loading/error/empty states exist.
5. Accessibility is addressed.
6. Analytics is defined.
7. Observability is present.
8. Feature-flag behavior is known where applicable.
9. Offline behavior is explicitly classified.
10. Tests cover critical behavior.
11. No authoritative business rule exists only in client code.
12. Documentation is updated.

# 36. Application Specification Contract

Every app-specific specification derived from this standard must define:

- Users and jobs-to-be-done
- Information architecture
- Navigation
- Route/screen inventory
- Primary journeys
- Domain/API dependencies
- Client state
- Permissions
- Media/location needs
- Offline/realtime behavior
- Notifications
- Errors/conflicts
- Analytics
- Accessibility
- Security/privacy
- Acceptance criteria
- Deferred capabilities

# 37. Final Rule

> Build each client for its real operating context, while keeping business truth, policy, security, and workflow authority in the Fixora platform.
