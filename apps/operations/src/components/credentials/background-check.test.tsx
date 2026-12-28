import type { ApiClient, ApiFailure, ApiResult } from '@fixora/api-client';
import { expect, it, vi } from 'vitest';

import type { CredentialDeps } from '../../lib/credentials/credential-api';
import { TECHNICIAN_ID } from '../../lib/credentials/fixtures';
import { render, scriptedProvider, testServices } from '../../lib/test-services';
import { BackgroundCheckDecision } from './decision-forms';

/** The confirm button of the panel rendered last: static markup has no clicks. */
const panel = vi.hoisted(() => ({ confirm: (): void => undefined }));
vi.mock('../review/action-panel', () => ({
  ActionPanel: ({ onConfirm }: { readonly onConfirm: () => void }) => {
    panel.confirm = onConfirm;
    return null;
  },
}));

async function confirmed(answer: ApiResult<unknown>) {
  const { services, session } = testServices(scriptedProvider());
  await session.restore();
  const api = { call: () => Promise.resolve(answer) } as unknown as ApiClient;
  const deps: CredentialDeps = {
    api,
    session,
    drafts: services.drafts,
    sleep: () => Promise.resolve(),
  };
  const onDone = vi.fn<(message: string) => void>();
  const onRefetch = vi.fn();
  const onNotice = vi.fn();
  render(
    services,
    <BackgroundCheckDecision
      context={{ deps, scope: 's', onDone, onRefetch, onNotice, onBlock: vi.fn() }}
      technicianId={TECHNICIAN_ID}
    />,
  );
  panel.confirm();
  await vi.waitFor(() => {
    // the notice is cleared first; then the answer is told, or the refusal is shown
    expect(onDone.mock.calls.length + onNotice.mock.calls.length).toBe(2);
  });
  return { said: onDone.mock.calls[0]?.[0], onRefetch };
}

const recorded = (replayed: boolean): ApiResult<unknown> => ({
  ok: true,
  status: 201,
  data: { outcome_code: 'FIXTURE_CLEAR' },
  replayed,
  correlationId: TECHNICIAN_ID,
});

it('a check recorded now is told with its outcome', async () => {
  const { said } = await confirmed(recorded(false));
  expect(said).toBe('The background check is recorded (outcome FIXTURE_CLEAR).');
});

it('a replayed check names no outcome: it was already recorded, and a newer one may exist', async () => {
  const { said } = await confirmed(recorded(true));
  expect(said).toContain('This background check was already recorded');
  expect(said).not.toContain('FIXTURE_CLEAR');
});

it('a check without an answer reads the technician again', async () => {
  const failure: ApiFailure = { kind: 'timeout', correlationId: TECHNICIAN_ID };
  const { said, onRefetch } = await confirmed({ ok: false, failure });
  expect(said).toBeUndefined();
  expect(onRefetch).toHaveBeenCalledTimes(1);
});
