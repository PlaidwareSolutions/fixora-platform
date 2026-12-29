import { type ApiClient, classifyFailure } from '@fixora/api-client';

import type { RequestView } from '../booking/request-view';
import type { LoadAnswer } from '../property-dashboard/use-revalidating-load';
import { addressLine } from '../property-dashboard/views';

/** What the request page says about the problem behind the request, and for which home it is. */
export interface Reported {
  /** The address of the home; absent when it may not be read or none is recorded. */
  readonly home: string | undefined;
  /** The household's own words of the problem; absent when they may not be read or none were written. */
  readonly words: string | undefined;
}

type About = Pick<RequestView, 'propertyId' | 'caseId'> | undefined;

export const reportedKey = (about: About): string =>
  `reported:${about?.propertyId ?? ''}:${about?.caseId ?? ''}`;

const NOTHING: Reported = Object.freeze({ home: undefined, words: undefined });

/** The value of a read; nothing when the server refuses it to this person; its failure otherwise. */
function part<T, R>(
  answer: LoadAnswer<T>,
  of: (data: T) => R,
): { readonly value: R | undefined } | Exclude<LoadAnswer<T>, 'pending' | { readonly ok: true }> {
  if (answer === 'pending') return { value: undefined };
  if (answer.ok) return { value: of(answer.data) };
  const state = classifyFailure(answer.failure);
  return state === 'forbidden' || state === 'not_found' ? { value: undefined } : answer;
}

/**
 * Reads the home and the case the request names, each under its own permission: the ids open nothing.
 * What the server refuses is left out without a word about it; any other failure fails the read, so the
 * page can say that something is missing. Only the first written answer about the problem is taken: it
 * is the description, and the answers about safety are not repeated here.
 */
export async function loadReported(
  api: Pick<ApiClient, 'call'>,
  about: About,
  correlationId: string,
): Promise<LoadAnswer<Reported>> {
  if (about?.propertyId === undefined || about.caseId === undefined)
    return { ok: true, data: NOTHING };
  const params = { diagnosticId: about.caseId };
  const [property, problem, set] = await Promise.all([
    api.call('getProperty', { params: { propertyId: about.propertyId }, correlationId }),
    api.call('getDiagnosticCase', { params, correlationId }),
    api.call('getIntakeQuestions', { params, correlationId }),
  ]);
  const home = part(property, ({ address }) =>
    address === null ? undefined : addressLine(address),
  );
  if ('ok' in home) return home;
  const answers = part(problem, (data) => data.intake_answers);
  if ('ok' in answers) return answers;
  const questions = part(set, (data) => data.questions);
  if ('ok' in questions) return questions;
  const first = questions.value?.find(
    (question) => question.section === 'intake' && question.answer_type === 'text',
  );
  const answer = answers.value?.find(
    ({ question_key: key }) => key === first?.question_key,
  )?.answer;
  const words = typeof answer === 'string' ? answer.trim() : '';
  return {
    ok: true,
    data: Object.freeze({ home: home.value, words: words === '' ? undefined : words }),
  };
}
