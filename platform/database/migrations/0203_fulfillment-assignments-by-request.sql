-- 0203_fulfillment-assignments-by-request.sql
-- owner: marketplace-fulfillment
--
-- The read index of every assignment of one service request, also the ended ones. The two indexes of
-- 0041 that begin with a request or a technician hold the live assignments only, so a read of who was
-- taken off a request, of the assignment that ended last, or of whether one ended with completed work
-- walked the whole table or all of another index, and both only grow. Expand only: one index, no
-- column, no function, no row.
-- A request has few assignments, so the request alone is enough and the sort stays tiny.
-- A plain CREATE INDEX (CONCURRENTLY is refused inside the migration transaction) holds new writes for
-- the build's duration once, at deploy. Only SQL valid on PostgreSQL 16 and 18.
--
-- lock_timeout: a build that cannot take its lock within five seconds fails this migration instead of
-- queueing behind a long transaction. A technical bound, not policy (as 0083).
SET LOCAL lock_timeout = '5s';

CREATE INDEX assignments_request_idx ON fulfillment.assignments (service_request_id);
