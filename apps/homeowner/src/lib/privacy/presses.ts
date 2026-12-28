import type { ApiClient, ApiFailure, ApiResult, ClientState, Intent } from '@fixora/api-client';

import {
  type Commands,
  type PressOutcome,
  type ReadSession,
  confirmPress,
  mayHaveWorked,
  readBack,
} from '../onboarding-property/press';
import { wordingVersion } from '../wording-version';
import { CONSENT_WORDING } from './copy';
import { accountClosed, consentIs, deletionAsked, deletionCancelled, exportAsked } from './holds';

/**
 * The presses of the privacy page: what each sends, what it reads afterwards and when that read says
 * that it is done. "Done" is said only when the server's state is what was asked for: an answer may
 * be the repeat of a try whose effect was undone on another device meanwhile, and a try without an
 * answer may have worked.
 */
export interface PrivacyPage {
  /** A new press: what was said about the last one goes, and no other press starts until `ended`. */
  readonly began: (step: string) => void;
  readonly ended: () => void;
  readonly done: () => void;
  /** An answer said so and the state does not; `read` is false when the state could not be read. */
  readonly unconfirmed: (read: boolean) => void;
  readonly signInAgain: () => void;
  readonly failed: (failure: { readonly state: ClientState; readonly failure: ApiFailure }) => void;
  /** Reads what the page shows again: after every answer and every try that may have worked. */
  readonly reread: () => void;
}

export function createPrivacyPresses({
  api,
  session,
  commands,
}: {
  readonly api: Pick<ApiClient, 'call'>;
  readonly session: ReadSession;
  readonly commands: Commands;
}) {
  const settle = async (
    outcome: PressOutcome<unknown>,
    holds: () => Promise<boolean | undefined>,
    page: PrivacyPage,
  ): Promise<void> => {
    const { settled, held } = await confirmPress(outcome, holds);
    page.ended();
    if (settled === 'done') page.done();
    else if (settled === 'unconfirmed') page.unconfirmed(held !== undefined);
    else if (!outcome.ok) {
      // a stale sign-in is a session_expired answer: the session controller flags it and the
      // in-place sign-in panel appears; the action is chosen again afterwards
      if (outcome.state === 'session_expired') page.signInAgain();
      else page.failed({ state: outcome.state, failure: outcome.failure });
    }
    if (outcome.ok || mayHaveWorked(outcome)) page.reread();
  };

  /**
   * A command whose repeat changes nothing on the server: each press has a key of its own, because a
   * kept key would only bring back the answer of an earlier press.
   */
  const press = async <T, S>(
    page: PrivacyPage,
    step: string,
    send: (intent: Intent) => Promise<ApiResult<T>>,
    read: (correlationId: string) => Promise<ApiResult<S>>,
    holds: (state: S, answer: T | undefined) => boolean,
  ): Promise<void> => {
    page.began(step);
    commands.forget(step);
    const outcome = await commands.run(step, step, send);
    const answer = outcome.ok ? outcome.data : undefined;
    await settle(outcome, () => readBack(session, read, (state) => holds(state, answer)), page);
  };

  const readDeletion = (correlationId: string) =>
    api.call('getAccountDeletionStatus', { correlationId });

  return Object.freeze({
    requestDeletion: (page: PrivacyPage) =>
      press(
        page,
        'request-deletion',
        (intent) => api.call('requestAccountDeletion', { ...intent }),
        readDeletion,
        deletionAsked,
      ),
    cancelDeletion: (page: PrivacyPage) =>
      press(
        page,
        'cancel-deletion',
        (intent) => api.call('cancelAccountDeletion', { ...intent }),
        readDeletion,
        deletionCancelled,
      ),
    /** `before`: the copy the page showed when the person pressed, if any. */
    requestExport: (page: PrivacyPage, before: string | undefined) =>
      press(
        page,
        'request-export',
        (intent) => api.call('requestDataExport', { ...intent }),
        (correlationId) => api.call('getPrivacyExportStatus', { correlationId }),
        (state, answer) => exportAsked(before, answer?.export_id)(state),
      ),
    consent: (page: PrivacyPage, verb: 'grant' | 'withdraw', type: string) =>
      press(
        page,
        `${verb}:${type}`,
        (intent) =>
          api.call(verb === 'grant' ? 'grantConsent' : 'withdrawConsent', {
            params: { consentType: type },
            // a grant is recorded with the words it was given under; a withdrawal needs none
            body:
              verb === 'grant' ? { policy_or_terms_version: wordingVersion(CONSENT_WORDING) } : {},
            ...intent,
          }),
        (correlationId) => api.call('getEffectiveConsent', { correlationId }),
        consentIs(type, verb === 'grant' ? 'GRANTED' : 'WITHDRAWN'),
      ),
    /**
     * Closing is final: a repeated answer of an earlier try stays true, so this step keeps its key
     * and its answer needs no read. Without a clear answer the account says whether it is closed.
     */
    close: async (page: PrivacyPage, version: number): Promise<void> => {
      page.began('close');
      const outcome = await commands.run('close', 'close', (intent) =>
        api.call('closeOwnAccount', { body: { expected_version: version }, ...intent }),
      );
      await settle(
        outcome,
        outcome.ok
          ? () => Promise.resolve(true)
          : () =>
              readBack(
                session,
                (correlationId) => api.call('getCurrentUserContext', { correlationId }),
                accountClosed,
              ),
        page,
      );
    },
  });
}
