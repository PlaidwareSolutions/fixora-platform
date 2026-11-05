import type {
  ApiClient,
  CommandOutcome,
  DiagnosticCaseResponse,
  SubmittedDiagnosticCaseResponse,
} from '@fixora/api-client';
import type { SessionController } from '@fixora/auth-client';

import { submitCommand } from '../commands';
import { createIntentBook } from '../onboarding-property/intent-book';
import type { ClientReporter } from '../reporting';
import type { Change } from './answers';
import { type OutcomeView, outcomeView, reportableOutcome } from './outcome';
import { ROUTES } from '../routes';

/**
 * The orchestration of the intake screens (FIX-HO-004 D6 to D8), free of React so it is tested
 * without a DOM. Every call is `api.call(operationId, ...)` of `@fixora/api-client`. One intent
 * (one `Idempotency-Key`) per step and payload: create by property, each answer by question, submit
 * by case and version; an unchanged retry reuses the key, an edited payload gets a new one, a
 * success drops it. Nothing here reports, logs or navigates with an answer: funnel events carry a
 * name, the route and (for the safety event) one of three closed outcomes; URLs carry a case id.
 */
export interface FlowDeps {
  readonly api: Pick<ApiClient, 'call'>;
  readonly session: Pick<SessionController, 'withRenewal'>;
  readonly reporter: ClientReporter;
  /** Test seam: the wait between the retries of a transient failure. */
  readonly sleep?: (ms: number) => Promise<void>;
}

export type SaveResult =
  | {
      readonly ok: true;
      readonly version: number;
      readonly case: DiagnosticCaseResponse | undefined;
    }
  | {
      readonly ok: false;
      readonly outcome: Extract<CommandOutcome<unknown>, { ok: false }>;
      /** The last good state of the case, when some answers were saved before the failure. */
      readonly version: number;
      readonly case: DiagnosticCaseResponse | undefined;
    };

export type SubmitResult =
  | {
      readonly ok: true;
      readonly submitted: SubmittedDiagnosticCaseResponse;
      readonly view: OutcomeView;
    }
  | { readonly ok: false; readonly outcome: Extract<CommandOutcome<unknown>, { ok: false }> };

export function createIntakeFlow(deps: FlowDeps, route: () => string) {
  const book = createIntentBook();

  async function run<T>(
    step: string,
    payload: string,
    send: Parameters<typeof submitCommand<T>>[0]['send'],
  ): Promise<CommandOutcome<T>> {
    const known = book.intentFor(step, payload);
    const outcome = await submitCommand<T>({
      session: deps.session,
      send,
      ...(known === undefined ? {} : { intent: known }),
      ...(deps.sleep === undefined ? {} : { sleep: deps.sleep }),
    });
    book.record(step, payload, outcome);
    return outcome;
  }

  return Object.freeze({
    /** Step 2: creates the case; a retry after a timeout reuses the key, so it makes one case (AC-03). */
    async createCase(propertyId: string): Promise<CommandOutcome<DiagnosticCaseResponse>> {
      const outcome = await run<DiagnosticCaseResponse>('create', propertyId, (intent) =>
        deps.api.call('createDiagnosticCase', {
          body: { property_id: propertyId },
          idempotencyKey: intent.idempotencyKey,
          correlationId: intent.correlationId,
        }),
      );
      if (outcome.ok) {
        deps.reporter.report({ kind: 'funnel', name: 'diagnostic_started', route: route() });
      }
      return outcome;
    },

    /** Saves the changed answers in order, each at the version the last answer returned (AC-02). */
    async saveAnswers(
      caseId: string,
      startVersion: number,
      changes: readonly Change[],
    ): Promise<SaveResult> {
      let version = startVersion;
      let latest: DiagnosticCaseResponse | undefined;
      for (const change of changes) {
        const expected = version;
        const key = change.question.question_key;
        const outcome = await run<DiagnosticCaseResponse>(
          `answer:${key}`,
          `${String(expected)}|${JSON.stringify(change.wire)}`,
          (intent) =>
            deps.api.call('recordIntakeAnswer', {
              params: { diagnosticId: caseId },
              body: { expected_version: expected, question_key: key, answer: change.wire },
              idempotencyKey: intent.idempotencyKey,
              correlationId: intent.correlationId,
            }),
        );
        if (!outcome.ok) return { ok: false, outcome, version, case: latest };
        version = outcome.data.version;
        latest = outcome.data;
        // the event names the step only: no key, no answer, no case id
        deps.reporter.report({
          kind: 'funnel',
          name: 'diagnostic_question_answered',
          route: route(),
        });
      }
      return { ok: true, version, case: latest };
    },

    /** Step 5: submits at the case version and turns the server's safety outcome into a view. */
    async submit(
      caseId: string,
      version: number,
      notices: Parameters<typeof outcomeView>[1],
    ): Promise<SubmitResult> {
      const outcome = await run<SubmittedDiagnosticCaseResponse>(
        'submit',
        `${caseId}|${String(version)}`,
        (intent) =>
          deps.api.call('submitDiagnosticCase', {
            params: { diagnosticId: caseId },
            body: { expected_version: version },
            idempotencyKey: intent.idempotencyKey,
            correlationId: intent.correlationId,
          }),
      );
      if (!outcome.ok) return { ok: false, outcome };
      const view = outcomeView(outcome.data, notices);
      deps.reporter.report({ kind: 'funnel', name: 'diagnostic_submitted', route: route() });
      const shown = reportableOutcome(view);
      deps.reporter.report({
        kind: 'funnel',
        name: 'diagnostic_safety_shown',
        route: route(),
        ...(shown === undefined ? {} : { state: shown }),
      });
      return { ok: true, submitted: outcome.data, view };
    },
  });
}

export type IntakeFlow = ReturnType<typeof createIntakeFlow>;

/** Where a created case is continued: the case id is an identifier, never content. */
export const intakeUrl = (caseId: string): string =>
  `${ROUTES.diagnoseIntake}?case=${encodeURIComponent(caseId)}`;
