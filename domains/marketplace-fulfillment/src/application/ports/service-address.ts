/**
 * The address of a job, as one line for the technician who works on it (OD-W4-09, recommendation A;
 * ADR-0011 S2). Home Intelligence owns the address; Fulfillment never reads its tables and stores
 * nothing. `null`: there is no address to give (an archived or unknown home, or none recorded). A
 * rejection means that the source could not be read, and is never read as "none".
 *
 * The composition root supplies the port only where the switch `TECHNICIAN_CUSTOMER_DISCLOSURE` is on.
 * Without the port no address is ever read.
 */
export interface ServiceAddressPort {
  addressOf(propertyId: string): Promise<string | null>;
}
