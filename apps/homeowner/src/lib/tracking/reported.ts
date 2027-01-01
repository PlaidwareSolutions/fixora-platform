import { type ApiClient, classifyFailure } from '@fixora/api-client';

import type { LoadAnswer } from '../property-dashboard/use-revalidating-load';
import { addressLine } from '../property-dashboard/views';

/**
 * What the request page says about the problem behind the request, and for which home it is. The two
 * are read apart, each under its own permission (the ids open nothing), so that one that fails never
 * takes the other away. What the server refuses to this person is left out without a word about it;
 * any other failure fails that read, so the page can name what is missing.
 */
export type Part = string | undefined;
type Api = Pick<ApiClient, 'call'>;

function part<T>(answer: LoadAnswer<T>, of: (data: T) => Part): LoadAnswer<Part> {
  if (answer === 'pending') return answer;
  if (answer.ok) return { ok: true, data: of(answer.data) };
  const state = classifyFailure(answer.failure);
  return state === 'forbidden' || state === 'not_found' ? { ok: true, data: undefined } : answer;
}

/** The address of the home; nothing when it may not be read or none is recorded. */
export async function loadReportedHome(
  api: Api,
  propertyId: string | undefined,
  correlationId: string,
): Promise<LoadAnswer<Part>> {
  if (propertyId === undefined) return { ok: true, data: undefined };
  return part(
    await api.call('getProperty', { params: { propertyId }, correlationId }),
    ({ address }) => (address === null ? undefined : addressLine(address)),
  );
}

/**
 * The household's own words of the problem: the first question about it that was answered in writing,
 * in the order they are asked. The answers about safety are not repeated here. Known limit: an answer
 * to a question that is no longer asked is left out, because nothing says whether it was about safety.
 * If the key of the question that asks for the description ever changes, an older request can show its
 * "anything else" answer in that place.
 */
export async function loadReportedWords(
  api: Api,
  diagnosticId: string | undefined,
  correlationId: string,
): Promise<LoadAnswer<Part>> {
  if (diagnosticId === undefined) return { ok: true, data: undefined };
  const params = { diagnosticId };
  const [problem, set] = await Promise.all([
    api.call('getDiagnosticCase', { params, correlationId }),
    api.call('getIntakeQuestions', { params, correlationId }),
  ]);
  if (!problem.ok) return part(problem, () => undefined);
  return part(set, ({ questions }) => {
    for (const { section, answer_type: type, question_key: key } of questions) {
      if (section !== 'intake' || type !== 'text') continue;
      const given = problem.data.intake_answers.find((one) => one.question_key === key)?.answer;
      if (typeof given === 'string' && given.trim() !== '') return given.trim();
    }
    return undefined;
  });
}
