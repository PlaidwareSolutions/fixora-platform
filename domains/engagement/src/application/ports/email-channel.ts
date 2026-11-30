import type { DeliveryChannel } from '../../domain/value-objects/vocabulary.js';

/**
 * The email side of Engagement's delivery (FIX-ENG-006 plan D-5, D-9, D-10). Two ports, declared
 * here in Engagement's vocabulary and implemented by the composition root (ADR-0011 S2):
 *
 * - `DeliveryAddressPort` over Customer & Identity's `GetDeliveryAddress` (manifest port
 *   `DeliveryAddress`) on the decision pool: the VERIFIED address of an `ACTIVE` account, or no
 *   address. Read at the moment of the hand-off, used for that one call, never kept, logged,
 *   audited, evented or measured. Anything but a non-empty string is "no address".
 * - `EmailSenderPort`, the shape of the platform's `EmailProvider` (`@fixora/platform-notifications`,
 *   Initial Deployment Specification section 43), which the composition passes in. Engagement names
 *   no provider.
 */
export interface DeliveryAddressRequest {
  /** The job's registered actor: Customer & Identity accepts only Engagement's two delivery actors. */
  readonly actor: { readonly type: 'system'; readonly id: string };
  readonly userId: string;
  readonly channel: Extract<DeliveryChannel, 'EMAIL'>;
}

export interface DeliveryAddressPort {
  deliveryAddress(request: DeliveryAddressRequest): Promise<unknown>;
}

export interface EmailSenderPort {
  readonly name: string;
  send(
    message: {
      readonly to: string;
      readonly subject: string;
      readonly text: string;
      readonly idempotencyKey: string;
    },
    context: {
      readonly correlationId: string;
      readonly cancellation: { readonly aborted: boolean };
    },
  ): Promise<unknown>;
}

/** The owner's send limits (ADR-0020 Spend); `null`: nothing is sent. */
export interface EmailSendLimits {
  readonly daily: number;
  readonly monthly: number;
}

/** What a composition that switches email on passes in; absent, the channel is off. */
export interface EmailChannel {
  readonly sender: EmailSenderPort;
  readonly limits: EmailSendLimits | null;
}
