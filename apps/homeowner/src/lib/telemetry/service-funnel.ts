import { useCallback } from 'react';

import { useServices } from '../app-context';
import { currentRoute } from './route-template';

/**
 * FIX-HO-020 D-6: the one way the service-work screens (FIX-HO-012 scope change, FIX-HO-014
 * completion and feedback) report, so that the rule of those screens ("no id or word of the scope,
 * no statement and no answer leaves the device") still holds by construction. The type admits only
 * these five names and, for the four the server confirmed, the correlation id of the command that
 * the server answered (a UUID the reporter checks). It takes no other value: no change, work-order,
 * review or request id, no answer, no statement, no state word. The route is the page's template.
 *
 * The approval, decline, sign-off and feedback events are reported only after the server's 2xx:
 * they record that Fixora recorded it, never a tap. Server canonical events stay the truth
 * (Homeowner App Specification section 15).
 */
export type ServiceFunnelEvent =
  | 'scope_change_viewed'
  | 'scope_change_approved'
  | 'scope_change_rejected'
  | 'service_signed_off'
  | 'review_submitted';

export type ServiceFunnel = (event: ServiceFunnelEvent, correlationId?: string) => void;

export function useServiceFunnel(): ServiceFunnel {
  const { reporter } = useServices();
  return useCallback(
    (event, correlationId) => {
      reporter.report({
        kind: 'funnel',
        name: event,
        route: currentRoute(),
        ...(correlationId === undefined ? {} : { correlationId }),
      });
    },
    [reporter],
  );
}
