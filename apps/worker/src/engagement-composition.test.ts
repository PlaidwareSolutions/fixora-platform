import { describe, expect, test } from 'vitest';

import { type EngagementLookups, createNoticeRecipients } from './engagement-composition.js';

const REQUESTER = 'requester';
const HOME = 'home';
type Question = Awaited<ReturnType<EngagementLookups['homeownerQuestion']>>;

function answererOf(
  question: () => Promise<Question>,
  homes: () => Promise<readonly string[]>,
): Promise<{ readonly userId: string | null } | null> {
  const never = () => Promise.reject(new Error('not asked here'));
  return createNoticeRecipients(
    { caseOwner: never, requestFacts: never, workOrderFacts: never, homeownerQuestion: question },
    {
      getPropertyAccess: async (userId) => ({ userId, propertyIds: await homes() }),
      listOrganizationAdministrators: never,
    },
  ).homeownerQuestionAnswerer('request');
}
const open = () => Promise.resolve({ waitsFor: { requesterUserId: REQUESTER, propertyId: HOME } });

describe('G-ID-009-4: who is told that a question waits', () => {
  test('the requester, while the question is open and they still have the home', async () => {
    expect(await answererOf(open, () => Promise.resolve(['other', HOME]))).toEqual({
      userId: REQUESTER,
    });
  });

  test('nobody once the question is over, or once the requester lost the home; an unknown request is unknown', async () => {
    const over = () => Promise.resolve({ waitsFor: null });
    expect(await answererOf(over, () => Promise.resolve([HOME]))).toEqual({ userId: null });
    expect(await answererOf(open, () => Promise.resolve(['other']))).toEqual({ userId: null });
    expect(
      await answererOf(
        () => Promise.resolve(undefined),
        () => Promise.resolve([HOME]),
      ),
    ).toBeNull();
  });

  test('a read that fails is a failure, never "nobody"', async () => {
    const down = () => Promise.reject(new Error('down'));
    await expect(answererOf(down, () => Promise.resolve([HOME]))).rejects.toThrow('down');
    await expect(answererOf(open, down)).rejects.toThrow('down');
  });
});
