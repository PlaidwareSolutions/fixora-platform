import { AppError, isAppError } from '@fixora/platform-errors';
import type { Transaction } from '@fixora/platform-database';
import type { Outbox } from '@fixora/platform-outbox';
import { POLICY_UNRESOLVED, readVersion } from '@fixora/platform-policy';
import { isRecord } from '@fixora/shared-types';

import {
  type ComplaintAggregate,
  isComplaintCategoryCode,
  isComplaintSubjectKind,
  isSameComplaintRequest,
  newComplaint,
} from '../../domain/aggregates/complaint.js';
import type { ComplaintRepository } from '../../domain/aggregates/complaint-repository.js';
import {
  COMPLAINT_CATEGORIES_NOT_APPROVED,
  COMPLAINT_CATEGORY_NOT_LISTED,
  RISK_ACTOR_NOT_PERMITTED,
  RISK_INPUT_SOURCE_UNAVAILABLE,
} from '../../domain/errors/risk-errors.js';
import { isUuid } from '../../domain/value-objects/identifiers.js';
import {
  COMPLAINT_OPERATION_ID_CONSTRAINT,
  createComplaintRepository,
} from '../../infrastructure/repositories/complaint-repository.js';
import { rejectedWrite } from '../../infrastructure/repositories/sql.js';
import { policyVersionReadRepository } from '../../infrastructure/repositories/policy-version-read-repository.js';
import {
  COMPLAINT_CATEGORIES_POLICY_NAME,
  complaintCategoriesPolicy,
} from '../../policies/complaint-categories.js';
import { createTrustRiskPolicySource } from '../queries/policy-source.js';
import {
  type CommandDeps,
  type CommandLogContext,
  type CommandRuntime,
  type TrustRiskOperation,
  commandRuntime,
  inputRecord,
  outboxOf,
} from './command-support.js';
import { complaintOpenedEvent } from './complaint-events.js';
import { COMPLAINT_OPEN } from './permissions.js';

/**
 * `OpenComplaint` (FIX-RISK-008 decisions D-3, D-4, D-7 and D-9; Trust & Risk specification sections
 * 3, 5, 7, 9 and 18; OD-W6-15 placeholder: "`OpenComplaint` accepts only a staff actor; no
 * consequence, eligibility effect or notification").
 *
 * In order, before any write:
 * 1. The actor is a person (`user`; the route authorised `risk.complaint.open`, held by
 *    `platform_admin` only). Any system actor is `RISK_ACTOR_NOT_PERMITTED`: nothing opens a
 *    complaint by itself.
 * 2. The input: the work order and its service request (facts the route read from Service
 *    Execution's facade, ADR-0011 S4), the subject kind, a category code token and the operation id.
 * 3. The operation id: a retry of a stored operation is answered from the stored complaint, with its
 *    own list version, before the list is read; an operation id used for another complaint is
 *    `RISK_WRITE_REJECTED` (the FIX-RISK-007 review NOTE-1 order).
 * 4. The approved category list: the ACTIVE version of `trust-risk.complaint-categories` at the
 *    global scope at the command instant, read in the caller's transaction through Trust & Risk's own
 *    policy source (`readCategoryList`). No approved list is `COMPLAINT_CATEGORIES_NOT_APPROVED`; a
 *    code outside it is `COMPLAINT_CATEGORY_NOT_LISTED`.
 *
 * Then it stores one `OPEN` complaint naming the list's version, writes the audit row
 * `risk.complaint.open` and appends `COMPLAINT_OPENED`, all in the caller's transaction. It calls no
 * other command, consumer or domain: no block, override, hold, finding, payout effect or notification
 * follows.
 */

export interface OpenComplaintInput {
  readonly workOrderId: string;
  readonly serviceRequestId: string;
  readonly subjectKind: string;
  readonly categoryCode: string;
  readonly operationId: string;
  readonly actor: unknown;
}

/** What the commands and the staff reads return of a complaint: no operation id, no actor. */
export interface ComplaintDto {
  readonly id: string;
  readonly workOrderId: string;
  readonly serviceRequestId: string;
  readonly subjectKind: string;
  readonly categoryCode: string;
  /** The `v<n>` label of the category list version that listed the code. */
  readonly policyVersion: string;
  readonly status: string;
  readonly version: number;
  readonly openedAt: string;
  readonly updatedAt: string;
}

export function complaintDto(complaint: ComplaintAggregate, policyVersion: string): ComplaintDto {
  return Object.freeze({
    id: complaint.id,
    workOrderId: complaint.workOrderId,
    serviceRequestId: complaint.serviceRequestId,
    subjectKind: complaint.subjectKind,
    categoryCode: complaint.categoryCode,
    policyVersion,
    status: complaint.status,
    version: complaint.version,
    openedAt: complaint.createdAt.toISOString(),
    updatedAt: complaint.updatedAt.toISOString(),
  });
}

/** The `v<n>` label of the list version a stored complaint names; a missing row is a broken invariant. */
export async function complaintPolicyVersionLabel(
  tx: Transaction,
  complaint: ComplaintAggregate,
): Promise<string> {
  const version = await policyVersionReadRepository.load(tx, complaint.categoryPolicyVersionId);
  // the foreign key guarantees the row; a missing one is never a blank label
  if (version === undefined) throw new Error('a complaint names a policy version that is gone');
  return version.label;
}

export interface OpenComplaintResult {
  readonly complaint: ComplaintDto;
  readonly replayed: boolean;
}

export interface OpenComplaintDeps extends CommandDeps {
  /** The transactional outbox; required, so an event can never be silently dropped. */
  readonly outbox: Outbox;
  /** Test-only: a wrapper over the complaint repository. */
  readonly complaints?: ComplaintRepository;
  /** Test-only: the two reads of the category list. */
  readonly categoryReads?: (tx: Transaction) => CategoryListReads;
}

const NAME = 'OpenComplaint';
const GLOBAL_SCOPE = Object.freeze({ geography: Object.freeze({}) });

/** The approved list in force: its codes, the version row id and its `v<n>` label. */
export interface CategoryList {
  readonly codes: readonly string[];
  readonly policyVersionId: string;
  readonly label: string;
}

/** The two reads the category list needs, so the refusing branches can be driven without a database. */
export interface CategoryListReads {
  /** The ACTIVE version at the global scope at `at`, or `undefined` (Trust & Risk's policy source). */
  readonly activeVersion: (at: Date) => Promise<unknown>;
  /** The id of the stored version row with that `v<n>` label, or `undefined`. */
  readonly versionIdOf: (label: string) => Promise<string | undefined>;
}

const notApproved = (): AppError => new AppError(COMPLAINT_CATEGORIES_NOT_APPROVED);

/**
 * The approved category list at `at`, or `COMPLAINT_CATEGORIES_NOT_APPROVED` (fail closed): no ACTIVE
 * version, an ambiguity of resolution (`POLICY_UNRESOLVED`), a version that is not one of this
 * policy, a governed placeholder, a value that is not a list of strings, a list the policy logic
 * refuses (empty, or an entry outside the token grammar), or a version row that cannot be found. Any
 * other failure of the read is `RISK_INPUT_SOURCE_UNAVAILABLE` (`source: category-list`, retryable).
 */
export async function readCategoryList(reads: CategoryListReads, at: Date): Promise<CategoryList> {
  let version: unknown;
  try {
    version = await reads.activeVersion(at);
  } catch (cause) {
    // an ambiguity of resolution is no approved list; any other failure is a failed read
    if (isAppError(cause) && cause.code === POLICY_UNRESOLVED.code) throw notApproved();
    throw new AppError(RISK_INPUT_SOURCE_UNAVAILABLE, {
      details: { source: 'category-list' },
      cause,
    });
  }
  if (version === undefined) throw notApproved();
  const reading = readVersion(version, complaintCategoriesPolicy);
  // a governed placeholder (`unresolved('OD-W6-15')`) or a malformed version is no approved list
  if (reading.kind !== 'resolved') throw notApproved();
  const codes: unknown = reading.values.categoryCodes;
  if (!Array.isArray(codes) || !codes.every((code): code is string => typeof code === 'string')) {
    throw notApproved();
  }
  // the policy's own logic: an empty list or an entry outside the token grammar is refused
  const verdict = complaintCategoriesPolicy.evaluate(
    { subjectKind: 'complaint' },
    { categoryCodes: codes },
  );
  if (verdict.outcome !== 'allow') throw notApproved();
  const id = await reads.versionIdOf(reading.version);
  if (id === undefined) throw notApproved();
  return Object.freeze({
    codes: Object.freeze([...codes]),
    policyVersionId: id,
    label: reading.version,
  });
}

/** The production reads: Trust & Risk's own policy source and read repository, in `tx`. */
function categoryListReads(
  runtime: CommandRuntime,
  deps: OpenComplaintDeps,
  tx: Transaction,
): CategoryListReads {
  const source = createTrustRiskPolicySource({
    logger: runtime.logger,
    telemetry: deps.telemetry,
  }).forTransaction(tx);
  return {
    activeVersion: (at) =>
      source.activeVersion(COMPLAINT_CATEGORIES_POLICY_NAME, GLOBAL_SCOPE, at),
    versionIdOf: async (label) =>
      (await policyVersionReadRepository.findByLabel(tx, COMPLAINT_CATEGORIES_POLICY_NAME, label))
        ?.id,
  };
}

export function createOpenComplaint(
  deps: OpenComplaintDeps,
): TrustRiskOperation<OpenComplaintInput, OpenComplaintResult> {
  const runtime = commandRuntime(deps, NAME);
  const outbox = outboxOf(deps, NAME);
  const complaints = deps.complaints ?? createComplaintRepository();
  const reads = deps.categoryReads ?? ((tx: Transaction) => categoryListReads(runtime, deps, tx));

  return Object.freeze({
    name: NAME,
    permission: COMPLAINT_OPEN,
    resource: () => undefined,
    handle(tx: Transaction, input: OpenComplaintInput): Promise<OpenComplaintResult> {
      const context: CommandLogContext = {};
      return runtime.observe(NAME, context, async () => {
        const fields = inputRecord(input, NAME);
        // 1. a person only: a refused actor reads and writes nothing
        const actor = fields.actor;
        if (!isRecord(actor) || actor.type !== 'user' || !isUuid(actor.id)) {
          throw new AppError(RISK_ACTOR_NOT_PERMITTED, {
            details: {
              operation: 'open-complaint',
              actorType: isRecord(actor) && actor.type === 'system' ? 'system' : 'unknown',
            },
          });
        }
        // 2. the input, before any read
        if (!isComplaintSubjectKind(fields.subjectKind)) {
          throw new TypeError(`${NAME}: subjectKind must be WORK_ORDER, TECHNICIAN or CONTRACTOR`);
        }
        if (!isComplaintCategoryCode(fields.categoryCode)) {
          throw new TypeError(`${NAME}: categoryCode must be an upper-case token`);
        }
        const draft = {
          workOrderId: fields.workOrderId,
          serviceRequestId: fields.serviceRequestId,
          subjectKind: fields.subjectKind,
          categoryCode: fields.categoryCode,
          openedBy: { type: 'user', id: actor.id },
          operationId: fields.operationId,
        };
        // the shape of every field is checked before the list is read (a placeholder uuid stands in)
        const requested = newComplaint({ ...draft, categoryPolicyVersionId: fields.operationId });
        // 3. a retry of an operation already stored is answered from the stored complaint before the
        // list is read; an operation id used for another complaint is refused. A replay writes nothing.
        const stored = await complaints.findByOperation(tx, requested.operationId);
        if (stored !== undefined) {
          if (!isSameComplaintRequest(stored, requested)) {
            throw rejectedWrite(COMPLAINT_OPERATION_ID_CONSTRAINT);
          }
          context.complaint_id = stored.id;
          context.replayed = true;
          const label = await complaintPolicyVersionLabel(tx, stored);
          return Object.freeze({ complaint: complaintDto(stored, label), replayed: true });
        }
        // 4. the approved list in force at the command instant
        const now = runtime.now();
        const list = await readCategoryList(reads(tx), now);
        if (!list.codes.includes(fields.categoryCode)) {
          throw new AppError(COMPLAINT_CATEGORY_NOT_LISTED, {
            details: { policy_version: list.label },
          });
        }
        const { complaint, replayed } = await complaints.open(
          tx,
          newComplaint({ ...draft, categoryPolicyVersionId: list.policyVersionId }),
        );
        context.complaint_id = complaint.id;
        context.replayed = replayed;
        // a concurrent twin stored first names the version it was opened under
        const label =
          complaint.categoryPolicyVersionId === list.policyVersionId
            ? list.label
            : await complaintPolicyVersionLabel(tx, complaint);
        if (!replayed) {
          await runtime.audit(tx, {
            actor: { type: 'user', id: complaint.openedBy.id },
            action: COMPLAINT_OPEN.key,
            resource: { type: 'complaint', id: complaint.id },
            after: {
              status: complaint.status,
              subjectKind: complaint.subjectKind,
              categoryCode: complaint.categoryCode,
              policyName: COMPLAINT_CATEGORIES_POLICY_NAME,
              policyVersion: list.label,
              workOrderId: complaint.workOrderId,
            },
          });
          await outbox.append(tx, complaintOpenedEvent(complaint));
        }
        return Object.freeze({ complaint: complaintDto(complaint, label), replayed });
      });
    },
  });
}
