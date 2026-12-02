import { useCallback } from 'react';

import { useServices } from '../app-context';
import { currentRoute } from '../telemetry/route-template';

/**
 * FIX-HO-013 D-13: the payment page's one report, `payment_ui_opened`, with the page template as
 * its route and nothing else. The function takes no argument, so no amount, state, id, reference or
 * outcome can be passed to it; a payment outcome is never reported (server canonical events are the
 * payment truth, Homeowner App Specification section 15).
 */
export function usePaymentFunnel(): () => void {
  const { reporter } = useServices();
  return useCallback(() => {
    reporter.report({ kind: 'funnel', name: 'payment_ui_opened', route: currentRoute() });
  }, [reporter]);
}
