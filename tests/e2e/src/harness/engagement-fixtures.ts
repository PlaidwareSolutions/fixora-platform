import { type TestPrincipal, mintPrincipal } from './control.js';
import { api, mintPlatformAdmin, registerFor } from './home-fixtures.js';
import { CONTROL_ORIGIN } from './ports.js';
import { data } from './supply-fixtures.js';

/**
 * The notification fixtures of FIX-VS-010 Part 2a (plan section 10): the worker's Engagement
 * consumers and jobs and the Operations case intake, composed by the E2E API as `fixora-worker`
 * composes them and driven through the loopback control server. Test-only.
 */
async function post(path: string, body: unknown): Promise<Response> {
  const response = await fetch(`${CONTROL_ORIGIN}${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  if (!response.ok) throw new Error(`control ${path} answered ${String(response.status)}`);
  return response;
}

/** The worker's Engagement consumers and Operations case intake on, or off (the default). */
export async function setEngagementConsumers(on: boolean): Promise<void> {
  await post('/engagement/consumers', { on });
}

/**
 * One run of the real `SendNotification` (`send`) or `RetryDelivery` (`retry`) job, in place of the
 * worker's one-minute schedule. A run that failed for any notice is an error here.
 */
export async function runEngagementJob(job: 'send' | 'retry'): Promise<void> {
  const run = (await (await post('/engagement/jobs/run', { job })).json()) as {
    result: { outcome: string; summary: Record<string, unknown> };
  };
  if (run.result.outcome !== 'succeeded') {
    throw new Error(`the ${job} run ended ${JSON.stringify(run.result)}`);
  }
}

/** The channel stand-in (plan D-7): the queued notice is sent and its channel fails permanently. */
export async function failDelivery(notificationId: string): Promise<void> {
  await post('/engagement/channel-answer', { notification_id: notificationId });
}

export interface NoticeRow {
  readonly id: string;
  readonly notification_type: string;
  readonly channel: string;
  readonly state: string;
  readonly withheld_reason: string | null;
  readonly related_record_type: string | null;
  readonly related_record_id: string | null;
  readonly attempts: number;
}

/** Read-only: every notice one event made. */
export async function noticesOfEvent(eventId: string): Promise<readonly NoticeRow[]> {
  const response = await fetch(
    `${CONTROL_ORIGIN}/engagement/rows?source_event_id=${encodeURIComponent(eventId)}`,
  );
  if (!response.ok) throw new Error(`engagement rows answered ${String(response.status)}`);
  return ((await response.json()) as { notices: NoticeRow[] }).notices;
}

/** The catalogue wording of a notice, created once per database by staff through the real route. */
export async function ensureNoticeTemplate(
  staff: TestPrincipal,
  templateKey: string,
): Promise<void> {
  const made = await api(staff, 'POST', '/manage/message-template-versions', {
    template_key: templateKey,
    channel: 'IN_APP',
    subject: 'An update from Fixora',
    body: 'You have an update in Fixora.',
  });
  // a template that exists already needs its version: the wording is in place
  const exists =
    made.status === 400 &&
    JSON.stringify((made.body.error as { details?: unknown } | undefined)?.details ?? {}).includes(
      'expected_version',
    );
  if (made.status !== 201 && !exists) {
    throw new Error(`createMessageTemplateVersion answered ${String(made.status)}`);
  }
}

/**
 * A registered person given the `ops_agent` role through the REAL two-person routes: one platform
 * administrator proposes it, another approves it. The sign-in carries two factors (a staff route's
 * rule); the real authoriser decides every request.
 */
export async function mintOpsAgent(): Promise<{
  readonly principal: TestPrincipal;
  readonly userId: string;
}> {
  const principal = await mintPrincipal('homeowner-two-factor');
  await registerFor(principal);
  const userId = data<{ user_id: string }>(
    await api(principal, 'GET', '/me'),
    200,
    'getCurrentUserContext',
  ).user_id;
  const proposed = data<{ role_change_request_id: string }>(
    await api(await mintPlatformAdmin(), 'POST', '/manage/role-change-requests', {
      kind: 'assign',
      user_id: userId,
      role_key: 'ops_agent',
      reason: 'E2E fixture agent',
    }),
    201,
    'proposeRoleChange',
  );
  data(
    await api(
      await mintPlatformAdmin(),
      'POST',
      `/manage/role-change-requests/${proposed.role_change_request_id}/approve`,
      { reason: 'E2E fixture agent' },
    ),
    200,
    'approveRoleChange',
  );
  return { principal, userId };
}
