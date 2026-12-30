'use client';

import Link from 'next/link';

import { OPS_CASE_READ_PERMISSION } from '../../lib/access';
import {
  type DispatchCaseLink,
  OPS_CASE_CREATE_PERMISSION,
  openDispatchCase,
} from '../../lib/dispatch/case-link';
import type { DispatchRefusal } from '../../lib/dispatch/refusals';
import { type ActionReportNames, useAction } from '../../lib/review/use-action';
import { useShell } from '../../lib/shell-context';
import { takeFocus } from '../../lib/use-confirm-focus';
import { ActionPanel } from '../review/action-panel';
import { shortRef } from '../review/labels';
import { type DispatchContext, answerTo, useDispatchRefusalHandler } from './dispatch-forms';

/**
 * The request's Operations case (FIX-OPSW-006 Part 2, P2-1 to P2-5). One command opens the
 * dispatch case or learns the working one; the case is then a link to its workspace, where its
 * notes, assignment and manual actions are. With a case linked, the takeover is done there as a
 * recorded manual action and the workbench withdraws its own (G-OPSW-006-5, option A). What is shown follows the server's permission list (presentation only):
 * no `ops-case.create`, no control; no `ops-case.read`, the reference without a link. Nothing here
 * changes the request, and nothing is reported but the closed action name.
 */
/**
 * The case command's reports (review item 5): never `dispatch_override_completed`, which counts
 * dispatch overrides (specification section 15). Section 15 names no event for a case link, so the
 * screen's own closed action name is used for both outcomes; the state is `open-case:<outcome>`.
 */
export const CASE_LINK_REPORTS: ActionReportNames = Object.freeze({
  ok: 'dispatch_action',
  failed: 'dispatch_action',
  route: '/ops/dispatch',
});

/** The id of the case command's panel. */
export const OPEN_CASE = 'open-case';

export function DispatchCaseLinkSection({ context }: { readonly context: DispatchContext }) {
  const { permissions = [] } = useShell();
  const action = useAction<DispatchRefusal>(CASE_LINK_REPORTS);
  const onRefusal = useDispatchRefusalHandler(context, OPEN_CASE);
  const link: DispatchCaseLink | undefined = context.caseLink;
  const mayOpen = permissions.includes(OPS_CASE_CREATE_PERMISSION);
  const mayRead = permissions.includes(OPS_CASE_READ_PERMISSION);
  return (
    <section className="card" aria-labelledby="dispatch-case-title" data-section="case-link">
      <h2 id="dispatch-case-title">Operations case</h2>
      {link === undefined ? null : (
        <p
          ref={takeFocus}
          tabIndex={-1}
          role="status"
          data-testid="case-linked"
          data-how={link.how}
        >
          {link.how === 'opened'
            ? 'A dispatch case was opened for this request: '
            : link.how === 'earlier'
              ? 'This request had already opened a dispatch case. Check its state in the case: '
              : 'A working dispatch case already exists for this request, so none was opened: '}
          {mayRead ? (
            <Link href={`/ops/cases/${link.caseId}`} data-testid="case-link">
              case {shortRef(link.caseId)}
            </Link>
          ) : (
            <span data-testid="case-reference">case {shortRef(link.caseId)}</span>
          )}
          . Its notes, assignment and manual actions are in the case. A takeover of this request is
          proposed, authorized and carried out there, so that it is recorded on the case. Refresh
          asks Fixora again.
        </p>
      )}
      {link === undefined && !mayOpen ? (
        <p data-testid="case-link-not-permitted">
          Your account cannot open a case from here. Ask a staff member who can.
        </p>
      ) : null}
      {link === undefined && mayOpen ? (
        <ActionPanel
          id={OPEN_CASE}
          answer={answerTo(context, OPEN_CASE)}
          title="Open or find the case"
          statement="This opens an operations case of the kind Dispatch about this request, in the dispatch queue. If a working case already exists, nothing is opened and that case is shown. Nothing changes on the request."
          valid
          action={action}
          onConfirm={() => {
            context.onNotice(undefined);
            void action.run(
              'open-case',
              () => openDispatchCase(context.deps, context.scope, context.requestId),
              {
                onOk: (data) => {
                  context.onCaseLink?.(data);
                },
                onRefusal,
              },
            );
          }}
        />
      ) : null}
    </section>
  );
}
