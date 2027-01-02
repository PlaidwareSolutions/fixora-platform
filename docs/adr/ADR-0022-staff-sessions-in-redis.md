# ADR-0022: Staff sign-in sessions live in Redis, sealed

**Status:** Proposed (the owner chose Redis sessions with no extra spend on 2026-12-03, through the Wave 8 lead; this record states the choice and the exception it makes to Initial Deployment Specification section 15, and becomes Accepted when the owner confirms it)
**Date:** 2026-12-03
**Deciders:** Owner (the choice, in a question round on FIX-SEC-005 Part 3); engineering drafted the record and the limits

## Context

The Operations and Management applications keep each signed-in staff member's identity-provider session on their own server (FIX-SEC-005 D4, ADR-0013 option C). Until now that memory was the process's own: a restart or a deploy signed every staff member out, and a second replica could not read the first one's sessions (G-SEC-005-2). The staff hosts are now bound behind Cloudflare Access (Part 3b), so the applications will be restarted and redeployed in earnest.

Initial Deployment Specification section 15 lists the approved uses of Redis: queues, delayed jobs, retry coordination, rate limiting, short caches, locks, worker idempotency, technician presence and fan-out assistance. A staff session is none of these. It is also not business truth: the identity provider and the API remain authoritative, and a lost session only asks the person to sign in again.

## Decision

1. **Staff sessions may live in Redis.** One new purpose joins the closed set of the key namespace: `session`, owned by the staff sign-in layer, TTL required, never authoritative. Keys are `fixora:{environment}:session:{application}:{sha-256 of the cookie value, hex}`, so one application never reads another's sessions.
2. **What Redis holds is sealed.** The value is encrypted with AES-256-GCM under a key derived (HKDF-SHA-256) from the cookie value itself, which the browser holds and Redis never sees. Someone who can read Redis, a backup or a log holds neither a usable cookie nor a bearer credential, nor a session token, nor the person's identifier. Every write carries the session's remaining life as its TTL.
3. **No new service and no spend.** The applications use the Redis service the API and the worker already use, through the same `RedisStore` port and the same private `REDIS_URL` reference (Initial Deployment Specification section 15 and the manifest rules of FIX-DEP-003). The Redis service is now reachable from two more services (`operations-web` and `management-web`), a trust surface this record names.
4. **Fallback.** With no `REDIS_URL` an application keeps its sessions in its own memory, as before. With `REDIS_URL` set, a Redis that cannot answer makes the session and forwarder routes answer 503 (fail closed): nobody is treated as signed in on a guess.

## Consequences and limits

- A write is a read followed by a set (the port has no "set only if present"). A sign-out that lands between a renewal's read and set can bring the entry back for as long as the provider takes to answer the next renewal, which ends it (the provider was told to revoke it). Accepted; the session is also bounded by its TTL and by the staff limit.
- Writes are not compare-and-set: two writers that read the same revision both write the next one, so a renewal that read before the second-factor step stored its session can overwrite it, and the person repeats the authenticator step, or signs in again when the provider answered that step with another session (ADR-0014 note of 2027-01-01). The layer's revision check narrows this to the window of one write; it does not close it.
- A new session that Redis cannot take is revoked at the provider before the 503; a sign-out whose Redis delete fails still revokes at the provider and then answers 503, so the cookie stays and the person retries.
- There is no capacity bound in the store (the memory store had one): Redis' memory policy and the TTLs bound it. The send route's missing rate limit stays G-SEC-005-4.
- Two replicas that refresh the same session at once both call the provider; the later write wins. The refresh is idempotent at the provider.
- Loss of Redis signs every staff member out; nothing else is lost (consistent with section 15: Redis is reconstructible).
- Amendments made with this record: Initial Deployment Specification section 15 and Data Architecture section 19 each gain one line; `REDIS_PURPOSES` gains `session`.
