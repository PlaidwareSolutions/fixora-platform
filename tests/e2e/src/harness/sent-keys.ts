import type { Page, Request } from '@playwright/test';

import { API_ORIGIN } from './ports.js';

export interface SentCommand {
  readonly key: string | undefined;
  readonly body: string | null;
}

/** Every command the page sends to a path that ends so, with its key, oldest first. */
export function sentTo(page: Page, end: string): SentCommand[] {
  const sent: SentCommand[] = [];
  page.on('request', (request: Request) => {
    if (request.method() === 'GET' || request.method() === 'OPTIONS') return;
    if (!request.url().startsWith(`${API_ORIGIN}/api/`)) return;
    if (!new URL(request.url()).pathname.endsWith(end)) return;
    sent.push({ key: request.headers()['idempotency-key'], body: request.postData() });
  });
  return sent;
}
