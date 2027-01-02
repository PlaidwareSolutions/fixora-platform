'use client';

import type {
  OpsQueueCasePageResponse,
  PayeeSetupResponse,
  ReconciliationItemListResponse,
  StaffPaymentResponse,
  StaffPayoutResponse,
} from '@fixora/api-client';
import { useCallback, useMemo, useRef } from 'react';

import { readQueueCases, readQueues } from '../queues/queues-api';
import type { QueueRefusal } from '../queues/refusals';
import type { ActionResult } from '../review/use-action';
import { useReviewDeps } from '../review/use-review-data';
import { type ReadState, useRead } from '../use-read';
import {
  type PaymentDeps,
  readCompanySetup,
  readOpenItems,
  readPayment,
  readPayout,
} from './payment-api';
import type { PaymentRefusal } from './refusals';

/**
 * The reads of the payment screens (FIX-OPSW-008 D-10), through the shared `useRead`: on open, on
 * Refresh, when the tab is visible again and when back online, with no timer.
 */

const REPORT = Object.freeze({ name: 'payment_load_failed', route: '/ops/payments' });
const COMPANY_REPORT = Object.freeze({ ...REPORT, route: '/ops/credentials' });

export type PaymentRead<T> = ReadState<T, PaymentRefusal>;
export const usePaymentDeps = (): PaymentDeps | undefined => useReviewDeps();

/**
 * The open items, as many pages as were shown last, or one more after `more`. Every later read takes the shown
 * pages again: the page reads again after each command and whenever the browser tab is looked at again, and a
 * person who went to look something up at the provider must find the item, and what they typed about it, still
 * there. A next page that cannot be read leaves what is shown as it is, and stale; only `more` asks for it again,
 * so that Refresh can bring the actions back.
 */
export function useOpenItems(): PaymentRead<ReconciliationItemListResponse> & {
  readonly more: () => void;
} {
  const pages = useRef({ shown: 1, asked: 1 });
  const read = useCallback((d: PaymentDeps) => readOpenItems(d, pages.current.asked), []);
  // both follow only the answers that count, so a late failure never takes back what was asked for since
  const base = useRead(
    usePaymentDeps(),
    read,
    REPORT,
    () => {
      pages.current.shown = pages.current.asked;
    },
    false,
    undefined,
    undefined,
    () => {
      pages.current.asked = pages.current.shown;
    },
  );
  const { refresh } = base;
  const more = useCallback(() => {
    pages.current.asked = pages.current.shown + 1;
    refresh();
  }, [refresh]);
  return { ...base, more };
}

/** `undefined` reads nothing (an identifier that is not one, or not known yet). */
export function usePayment(paymentId: string | undefined): PaymentRead<StaffPaymentResponse> {
  const read = useMemo(
    () => (paymentId === undefined ? undefined : (d: PaymentDeps) => readPayment(d, paymentId)),
    [paymentId],
  );
  return useRead(usePaymentDeps(), read, REPORT);
}

export function usePayout(
  payoutId: string | undefined,
  onSuccess: (payout: StaffPayoutResponse) => void,
): PaymentRead<StaffPayoutResponse> {
  const read = useMemo(
    () => (payoutId === undefined ? undefined : (d: PaymentDeps) => readPayout(d, payoutId)),
    [payoutId],
  );
  return useRead(usePaymentDeps(), read, REPORT, onSuccess);
}

/**
 * The page's read starts this one, through `page`. It has no triggers of its own: coming back to the
 * browser tab, or back online, would read the setup twice. A constant, because `page` says when.
 */
const FOLLOWS_THE_PAGE = 0;

/** `undefined` reads nothing. Read again whenever `page`, the read of the page around it, is a new one. */
export function useCompanySetup(
  companyId: string | undefined,
  page: unknown,
): PaymentRead<PayeeSetupResponse> {
  const read = useMemo(
    () =>
      companyId === undefined ? undefined : (d: PaymentDeps) => readCompanySetup(d, companyId),
    // the page's read is a reason to read again, not an input of the read
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [companyId, page],
  );
  return useRead(usePaymentDeps(), read, COMPANY_REPORT, undefined, false, FOLLOWS_THE_PAGE);
}

/** The key of the queue the failed captures and payouts go to (FIX-OPS-004 Part B). */
const PAYMENT_QUEUE_KEY = 'PAYMENT';

/** The open cases of the payments queue; `null` when the server lists no such queue. */
export function usePaymentCases(
  enabled: boolean,
): ReadState<OpsQueueCasePageResponse | null, QueueRefusal> {
  const read = useCallback(
    async (
      d: PaymentDeps,
    ): Promise<ActionResult<OpsQueueCasePageResponse | null, QueueRefusal>> => {
      const queues = await readQueues(d);
      if (!queues.ok) return queues;
      const queue = queues.data.queues.find((q) => q.queue_key === PAYMENT_QUEUE_KEY);
      return queue === undefined
        ? { ok: true, data: null, replayed: false }
        : readQueueCases(d, queue.id, { order: 'oldest' });
    },
    [],
  );
  return useRead(usePaymentDeps(), enabled ? read : undefined, REPORT);
}
