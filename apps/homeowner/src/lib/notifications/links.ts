import { ROUTES } from '../routes';
import type { RelatedRecord } from './read';

/**
 * The screen that shows the record a notice is about (FIX-HO-017 D-5). Navigation only: which
 * notices exist and who may open a record stay the server's (the record's own screen reads it).
 * The record types are the catalogue's (OD-W7-18 option A); an appointment and a work order have no
 * route of their own in this app, so they are first read for their service request.
 */
export type RecordTarget =
  | { readonly kind: 'route'; readonly href: string }
  | { readonly kind: 'appointment'; readonly id: string }
  | { readonly kind: 'work_order'; readonly id: string }
  | { readonly kind: 'none' };

export function recordTarget(related: RelatedRecord | null): RecordTarget {
  if (related === null) return { kind: 'none' };
  switch (related.type) {
    case 'DIAGNOSTIC_CASE':
      return { kind: 'route', href: ROUTES.diagnoseStatus(related.id) };
    case 'SERVICE_REQUEST':
      return { kind: 'route', href: ROUTES.diagnoseRequest(related.id) };
    case 'PRIVACY_EXPORT':
      return { kind: 'route', href: ROUTES.accountPrivacy };
    case 'APPOINTMENT':
      return { kind: 'appointment', id: related.id };
    case 'WORK_ORDER':
      return { kind: 'work_order', id: related.id };
    default:
      return { kind: 'none' };
  }
}
