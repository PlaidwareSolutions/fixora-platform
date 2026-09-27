# platform/

Cross-cutting platform capabilities shared by all domains and apps: auth, database, events,
outbox, queues, audit, policy, idempotency, observability, storage, ai, payments, notifications,
realtime, geospatial, config, feature-flags, security, errors (Repository & Workspace
Specification section 2).

Each capability is populated by its owning Wave 0 requirement (for example typed configuration
by FIX-PLAT-001, error taxonomy by FIX-PLAT-003, outbox by FIX-EVT-002). Nothing in this
directory is created by FIX-REPO-001.

Platform adapters are the only place vendor SDKs may be imported (Architecture Constitution
section 14). Platform state such as Redis, caches and queues is never authoritative business
storage.
