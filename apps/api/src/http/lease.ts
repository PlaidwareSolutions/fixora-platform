/**
 * The lease of an `exclusive` route's key, in request deadlines (FIX-DIAG-013): the handler observes
 * the deadline, so only a process that stopped leaves a key to its lease. The request limit is at most the
 * longest lease divided by it, so `MAX_LEASE_MS` covers every request: Commerce relies on that before it
 * frees the hold of a job taken back (G-COM-004-1).
 */
export const EXCLUSIVE_LEASE_DEADLINES = 2;
