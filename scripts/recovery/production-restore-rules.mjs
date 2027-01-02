/**
 * FIX-PROD-001 (preparation) - the rules of a restore drill of Production, on top of
 * `restore-drill-rules.mjs`. Pure: nothing here runs a command.
 *
 * What a Production drill may touch: the provider restores a backup into a service of its own, the
 * restored copy (`postgres-restored-<YYYYMMDDHHMM>`, `docs/runbooks/postgresql-restore.md`). The
 * drill creates its scratch database on that copy, never on the live service, and drops only the
 * scratch database this run created. The live service is asked who it is and nothing else.
 *
 * A physical copy carries the system identifier of the server it was taken from, so that number
 * alone cannot tell the two apart; the start of the server process can. The application is asked as
 * well, because what it is connected to is the live database, whatever a service is called (after a
 * cutover the copy is the live one). Each connection also carries the name of the service it reaches,
 * so connections that were swapped are refused. Neither server may follow the other: what is created on
 * a server is created on every server that follows it. Whatever cannot be read, or is not clearly another server, is
 * refused: `RESTORE_DRILL_LIVE`.
 */
import { API_SERVICE, DATABASE_SERVICE, DrillError, assertRunId } from './restore-drill-rules.mjs';

export const PRODUCTION = 'production';

/** The name a restored copy must have; the live service, `postgres`, never matches. */
export const RESTORED_SERVICE_PATTERN = /^postgres-restored-\d{12}$/;

/** What a finished restore still waits for: what happens to people erased after the backup. */
export const ERASURE_AFTER_RESTORE = Object.freeze({
  decided: false,
  waitsFor: Object.freeze(['OD-DATA-006-05', 'OD-ENG-004-02', 'FIX-PROD-005']),
});

/** The sentence the operator types for a run; it names the service, so it fits one copy only. */
export const runConfirmation = (service) =>
  `restore ${service} into a scratch database and drop only that`;

/** The sentence for a cleanup; it names the run whose scratch database goes. */
export const cleanupConfirmation = (service, runId) =>
  `drop the scratch database of run ${runId} on ${service}`;

/** Throws unless the request names a restored copy and confirms exactly this step. */
export function checkProductionRequest({ service, confirm, cleanupOf } = {}) {
  if (typeof service !== 'string' || !RESTORED_SERVICE_PATTERN.test(service)) {
    throw new DrillError(
      'RESTORE_DRILL_LIVE',
      'a Production drill needs the service that holds the restored backup, named postgres-restored-<12 digits>; the live service is never a target; nothing was run',
    );
  }
  const expected =
    cleanupOf === undefined
      ? runConfirmation(service)
      : cleanupConfirmation(service, assertRunId(cleanupOf));
  if (confirm !== expected) {
    throw new DrillError(
      'RESTORE_DRILL_CONFIRMATION',
      `this step needs the confirmation "${expected}"; nothing was run`,
    );
  }
}

/**
 * Throws `RESTORE_DRILL_LIVE` unless each connection is there and carries the name of the service it is
 * used for: the target the confirmed restored copy, `live` the live service, `application` the running
 * application. Only the Railway transport takes that name from what it connects to; on the local one the
 * test states it.
 */
export function checkProductionConnections({ service, target, live, application }) {
  const reaches = (connection, name) =>
    connection?.service === name && typeof connection.database === 'function';
  if (
    !reaches(target, service) ||
    !reaches(live, DATABASE_SERVICE) ||
    !reaches(application, API_SERVICE)
  ) {
    throw new DrillError(
      'RESTORE_DRILL_LIVE',
      'the connections are not those of the restored copy, the live database and the application, each by its own service; nothing was run',
    );
  }
}

const readable = (identity) =>
  /^\d{1,20}$/.test(identity?.system ?? '') &&
  /^\d{1,20}$/.test(identity?.started ?? '') &&
  typeof identity?.database === 'string' &&
  identity.database !== '';

const sameServer = (one, other) => one.system === other.system && one.started === other.started;

/**
 * Throws `RESTORE_DRILL_LIVE` unless every answer says that the copy is not the live database: `live` is the live
 * service before and `liveAfter` after the copy was read, `application` what the application is
 * connected to, `copy` the restored service. No message carries a value that was read.
 */
export function checkProductionTarget({ live, application, copy, liveAfter }) {
  const refuse = (reason) => {
    throw new DrillError('RESTORE_DRILL_LIVE', `${reason}; the drill stopped there`);
  };
  if (![live, application, copy, liveAfter].every(readable)) {
    refuse(
      'the live database and the restored copy cannot be told apart: one did not say who it is',
    );
  }
  if (!sameServer(live, liveAfter)) {
    refuse('the live database restarted or moved while it was read; try again when it is steady');
  }
  if (!sameServer(live, application) || live.database !== application.database) {
    refuse('the application is not connected to the service named as live');
  }
  if (live.recovery !== 'no' || liveAfter.recovery !== 'no') {
    refuse('the live database follows another server, which may be the target');
  }
  if (sameServer(copy, live)) refuse('the target is the live database server');
  if (copy.system !== live.system) {
    refuse('the target is not a restored copy of the live database server');
  }
  if (copy.database !== live.database) {
    refuse('the target is not connected to the restored copy of the live database');
  }
  if (copy.recovery !== 'no') {
    refuse('the restored copy is still recovering or follows another server');
  }
  if (copy.followers !== '0') refuse('another server follows the restored copy');
  if (copy.slots !== '0') {
    refuse(
      'the restored copy keeps a place for a server that follows it, even if that one is away',
    );
  }
  if (copy.sessions !== '0') refuse('something else is connected to the restored copy');
}

/** Whether the restore as a whole may be called finished, and what it waits for if not. */
export function restoreVerdict(rule = ERASURE_AFTER_RESTORE) {
  return rule.decided === true
    ? { finished: true, waitsFor: [] }
    : { finished: false, waitsFor: [...rule.waitsFor] };
}
