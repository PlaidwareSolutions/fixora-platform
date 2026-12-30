'use client';

import Link from 'next/link';
import { useState } from 'react';

import { OPS_CASE_READ_PERMISSION } from '../../lib/access';
import {
  type CaseSubject,
  type ReviewCaseLink,
  openReviewCase,
} from '../../lib/credentials/case-link';
import type { CredentialRefusal } from '../../lib/credentials/refusals';
import { OPS_CASE_CREATE_PERMISSION } from '../../lib/dispatch/case-link';
import { useAction } from '../../lib/review/use-action';
import { useShell } from '../../lib/shell-context';
import { ActionPanel } from '../review/action-panel';
import { shortRef } from '../review/labels';
import { type DecisionContext, ONBOARDING_REPORTS, useRefusalHandler } from './decision-forms';

/**
 * The record's Operations case (FIX-OPSW-007 Part 2, P2-7): one command opens the credential case or
 * learns the working one, which is then a link to its workspace. Without `ops-case.create` there is
 * no control, without `ops-case.read` no link (presentation only).
 */
export function CaseLinkSection({
  context,
  subject,
  subjectId,
}: {
  readonly context: DecisionContext;
  readonly subject: CaseSubject;
  readonly subjectId: string;
}) {
  const { permissions = [] } = useShell();
  const [link, setLink] = useState<ReviewCaseLink | undefined>(undefined);
  const action = useAction<CredentialRefusal>(ONBOARDING_REPORTS);
  const onRefusal = useRefusalHandler(context);
  const about = subject === 'TECHNICIAN' ? 'technician' : 'company';
  return (
    <section className="card" aria-labelledby="case-title" data-section="case-link">
      <h2 id="case-title">Operations case</h2>
      {link === undefined ? null : (
        <p role="status" data-testid="case-linked" data-how={link.how}>
          {link.how === 'opened'
            ? `A credential case was opened for this ${about}: `
            : link.how === 'earlier'
              ? `This request had already opened a credential case for this ${about}. Check its state in the case: `
              : `A working credential case already exists for this ${about}, so none was opened: `}
          {permissions.includes(OPS_CASE_READ_PERMISSION) ? (
            <Link href={`/ops/cases/${link.caseId}`} data-testid="case-link">
              case {shortRef(link.caseId)}
            </Link>
          ) : (
            <span data-testid="case-reference">case {shortRef(link.caseId)}</span>
          )}
          . Its notes and assignment are in the case.
        </p>
      )}
      {link !== undefined ? null : permissions.includes(OPS_CASE_CREATE_PERMISSION) ? (
        <ActionPanel
          id="open-case"
          title="Open or find the case"
          statement={`This opens an operations case of the kind Credential about this ${about}. If a working case already exists, nothing is opened and that case is shown. Nothing changes on the ${about}.`}
          valid
          action={action}
          onConfirm={() => {
            context.onNotice(undefined);
            void action.run(
              'open-case',
              () => openReviewCase(context.deps, context.scope, subject, subjectId),
              { onOk: setLink, onRefusal },
            );
          }}
        />
      ) : (
        <p data-testid="case-link-not-permitted">
          Your account cannot open a case from here. Ask a staff member who can.
        </p>
      )}
    </section>
  );
}
