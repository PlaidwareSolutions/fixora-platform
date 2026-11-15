import { ROUTES } from '../routes';

/** The tracking address of a request, with its appointment when one is known (the routes file is a shared kernel and is not edited). */
export const trackingHref = (requestId: string, appointmentId?: string): string =>
  appointmentId === undefined
    ? ROUTES.diagnoseRequest(requestId)
    : `${ROUTES.diagnoseRequest(requestId)}&appointment=${encodeURIComponent(appointmentId)}`;
