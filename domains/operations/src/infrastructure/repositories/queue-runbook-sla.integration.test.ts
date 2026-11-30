import * as testing from '@fixora/platform-database/testing';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import { opsQueueRepository as queues } from './queue-repository.js';
import { runbookReferenceRepository as runbooks } from './runbook-reference-repository.js';
import { slaRepository as slas } from './sla-repository.js';
import {
  appRejection,
  freshKey,
  newId,
  refusal,
  useTestDatabase,
} from './operations.test-support.js';

/**
 * AC-2 of FIX-OPS-001 for the queue (D-10), the runbook reference (D-11) and the SLA (D-9) against a
 * real PostgreSQL. A queue is immutable and unique by key; a runbook reference names a runbook in
 * the repository and moves by compare-and-set; no SLA row can exist while OD-W8-05 stands.
 */
describe('FIX-OPS-001 AC-2: the queue, runbook reference and SLA repositories', () => {
  const { inTx } = useTestDatabase(testing, { beforeAll, afterAll });

  test('a queue round-trips by id and key; a key already used is WRITE_CONFLICT', async () => {
    const queueKey = freshKey('Q');
    const queue = await inTx((tx) => queues.createQueue(tx, { queueKey }));
    expect(queue.queueKey).toBe(queueKey);
    expect(await inTx((tx) => queues.loadQueue(tx, queue.id))).toEqual(queue);
    expect(await inTx((tx) => queues.findQueueByKey(tx, queueKey))).toEqual(queue);
    expect(await inTx((tx) => queues.findQueueByKey(tx, freshKey('Q')))).toBeUndefined();
    expect((await inTx((tx) => queues.listQueues(tx))).map((q) => q.id)).toContain(queue.id);
    const again = await appRejection(inTx((tx) => queues.createQueue(tx, { queueKey })));
    expect(again.code).toBe('OPERATIONS_WRITE_CONFLICT');
    const lower = await refusal(
      inTx((tx) => tx.query("INSERT INTO operations.ops_queues (queue_key) VALUES ('dispatch')")),
    );
    expect(lower.constraint).toBe('ops_queues_queue_key_check');
  });

  test('a queue is immutable and never deleted (D-10, D-12)', async () => {
    const queue = await inTx((tx) => queues.createQueue(tx, { queueKey: freshKey('Q') }));
    const update = await refusal(
      inTx((tx) =>
        tx.query("UPDATE operations.ops_queues SET queue_key = 'RENAMED' WHERE id = $1", [
          queue.id,
        ]),
      ),
    );
    expect(update.constraint).toBe('ops_queues_append_only');
    const remove = await refusal(
      inTx((tx) => tx.query('DELETE FROM operations.ops_queues WHERE id = $1', [queue.id])),
    );
    expect(remove.constraint).toBe('ops_queues_append_only');
  });

  test('a runbook reference round-trips and is repointed by compare-and-set; a stale save is VERSION_CONFLICT', async () => {
    const queue = await inTx((tx) => queues.createQueue(tx, { queueKey: freshKey('Q') }));
    const runbookKey = freshKey('R');
    const created = await inTx((tx) =>
      runbooks.createRunbookReference(tx, {
        runbookKey,
        documentPath: 'docs/runbooks/staff-script.md',
      }),
    );
    expect(created).toMatchObject({ runbookKey, opsQueueId: null, version: 1 });
    expect(await inTx((tx) => runbooks.loadRunbookReference(tx, created.id))).toEqual(created);
    expect(await inTx((tx) => runbooks.findRunbookReferenceByKey(tx, runbookKey))).toEqual(created);
    const moved = await inTx((tx) =>
      runbooks.saveRunbookReference(tx, {
        id: created.id,
        version: 1,
        documentPath: 'docs/runbooks/dispatch-staging-run.md',
        opsQueueId: queue.id,
      }),
    );
    expect(moved).toMatchObject({
      documentPath: 'docs/runbooks/dispatch-staging-run.md',
      opsQueueId: queue.id,
      version: 2,
    });
    expect(await inTx((tx) => runbooks.listRunbookReferencesForQueue(tx, queue.id))).toEqual([
      moved,
    ]);
    const stale = await appRejection(
      inTx((tx) =>
        runbooks.saveRunbookReference(tx, {
          id: created.id,
          version: 1,
          documentPath: 'docs/runbooks/staff-script.md',
          opsQueueId: null,
        }),
      ),
    );
    expect(stale.code).toBe('VERSION_CONFLICT');
    expect(await inTx((tx) => runbooks.loadRunbookReference(tx, created.id))).toEqual(moved);
    const missing = await appRejection(
      inTx((tx) =>
        runbooks.saveRunbookReference(tx, {
          id: newId(),
          version: 1,
          documentPath: 'docs/runbooks/staff-script.md',
          opsQueueId: null,
        }),
      ),
    );
    expect(missing.code).toBe('OPERATIONS_RUNBOOK_REFERENCE_NOT_FOUND');
    const again = await appRejection(
      inTx((tx) =>
        runbooks.createRunbookReference(tx, {
          runbookKey,
          documentPath: 'docs/runbooks/staff-script.md',
        }),
      ),
    );
    expect(again.code).toBe('OPERATIONS_WRITE_CONFLICT');
  });

  test('a runbook reference names a runbook in the repository, never a link; its key is fixed; it is never deleted (D-11)', async () => {
    const created = await inTx((tx) =>
      runbooks.createRunbookReference(tx, {
        runbookKey: freshKey('R'),
        documentPath: 'docs/runbooks/account-erasure.md',
      }),
    );
    for (const path of [
      'https://example.com/runbook.md',
      'docs/runbooks/../../secrets.md',
      'docs/other/notes.md',
      `docs/runbooks/${'a'.repeat(200)}.md`,
    ]) {
      const refused = await refusal(
        inTx((tx) =>
          tx.query('UPDATE operations.runbook_references SET document_path = $2 WHERE id = $1', [
            created.id,
            path,
          ]),
        ),
      );
      expect(refused.constraint, path).toBe('runbook_references_document_path_check');
    }
    const key = await refusal(
      inTx((tx) =>
        tx.query("UPDATE operations.runbook_references SET runbook_key = 'OTHER' WHERE id = $1", [
          created.id,
        ]),
      ),
    );
    expect(key.constraint).toBe('runbook_references_identity_fixed');
    const remove = await refusal(
      inTx((tx) =>
        tx.query('DELETE FROM operations.runbook_references WHERE id = $1', [created.id]),
      ),
    );
    expect(remove.constraint).toBe('runbook_references_no_delete');
  });

  test('no SLA target exists: the read is empty and a write is refused by slas_target_undecided_check (OD-W8-05)', async () => {
    const queue = await inTx((tx) => queues.createQueue(tx, { queueKey: freshKey('Q') }));
    expect(await inTx((tx) => slas.listSlasForQueue(tx, queue.id))).toEqual([]);
    const refused = await refusal(
      inTx((tx) => tx.query('INSERT INTO operations.slas (ops_queue_id) VALUES ($1)', [queue.id])),
    );
    expect(refused.constraint).toBe('slas_target_undecided_check');
  });
});
