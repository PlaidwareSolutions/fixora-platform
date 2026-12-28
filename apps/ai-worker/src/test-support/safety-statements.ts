import type { Transaction } from '@fixora/platform-database';

/**
 * `createDiagnosticCase(...).then(confirmed(tx))`: the two safety statements of the question set are
 * confirmed, as in every case of the homeowner app. Without them a case needs a person whatever the
 * policy says (G-HO-004-1), so no analysis would start. Test-only: excluded from the build.
 */
export const confirmed =
  (tx: Transaction) =>
  async <R extends { readonly data: { readonly diagnostic_case_id: string } }>(
    created: R,
  ): Promise<R> => {
    await tx.query(
      `INSERT INTO diagnosis.intake_answers (diagnostic_case_id, question_key, answer, answered_at)
       SELECT $1, key, 'true'::jsonb, now() FROM unnest(ARRAY[
         'placeholder_understood_emergency', 'placeholder_understood_not_watched']) AS key`,
      [created.data.diagnostic_case_id],
    );
    return created;
  };
