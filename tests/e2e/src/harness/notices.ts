import { randomUUID } from 'node:crypto';

import type { TestPrincipal } from './control.js';
import { API_ORIGIN, CONTROL_ORIGIN } from './ports.js';

/** The person switches one in-app topic on through the real `updateCommunicationPreference`. */
export async function switchNoticesOn(principal: TestPrincipal, topic: string): Promise<void> {
  const response = await fetch(
    `${API_ORIGIN}/api/v1/me/communication-preferences/in_app/${topic}`,
    {
      method: 'PUT',
      headers: {
        authorization: `Bearer ${principal.token}`,
        'content-type': 'application/json',
        'idempotency-key': randomUUID(),
      },
      body: JSON.stringify({ enabled: true }),
    },
  );
  if (response.status !== 200) throw new Error(`the topic answered ${String(response.status)}`);
}

/** One notice delivered through the real Engagement commands; answers its id and state. */
export async function deliverNotice(
  principal: TestPrincipal,
  notificationType: string,
): Promise<{ notification_id: string; state: string }> {
  const response = await fetch(`${CONTROL_ORIGIN}/engagement/notices`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      token: principal.token,
      notification_type: notificationType,
      related_record_id: randomUUID(),
    }),
  });
  if (response.status !== 201) throw new Error(`the notice answered ${String(response.status)}`);
  return (await response.json()) as { notification_id: string; state: string };
}
