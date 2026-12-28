/**
 * What a person's copy of their data is made from (FIX-PROD-005 Part 2, plan section 12): every table of
 * the drill's register that can name a person, once. The drill proves each answer: it makes the copy with
 * and without the person's rows of that table, and the table is in the copy exactly when the two differ.
 *
 * `left out` is a fact about the program, with the decision or the open question it falls under. No rule
 * about what the copy should hold is set here.
 */
export type CopyLine = 'in the copy' | { readonly leftOut: string };

const IN = 'in the copy';
const out = (leftOut: string): CopyLine => ({ leftOut });

/** Nobody has decided whether these belong in the copy. */
const OPEN = 'G-PROD-005-3 (open)';
/** The household's records, not one member's: the reading of round 15 that awaits the owner's word. */
const HOUSEHOLD = 'FIX-ID-006 plan C10 (shared records; the owner is still to confirm)';
const HOME_ENTRIES = 'G-HOME-009-3 (open)';
const STAFF_NOTES = 'OD-W8-07 (open, counsel)';
const TECHNICAL = 'a technical record for a short time (FD-14 statement 8)';
const PROTOCOL = 'steps of an erasure; the copy names the request itself';
const HOLD = 'a held request reads as waiting, never why (FIX-ID-006, account-erasure runbook)';

export const COPY: Readonly<Record<string, CopyLine>> = Object.freeze({
  'commerce.customer_payment_profile_references': out(OPEN),
  'commerce.customer_reference_intents': out(OPEN),
  'commerce.payments': out(OPEN),
  'commerce.provider_call_intents': out(OPEN),

  // the cases and a list of the files; not the answers, the transcripts or the estimates
  'diagnosis.deletion_intents': out(PROTOCOL),
  'diagnosis.diagnostic_cases': IN,
  'diagnosis.estimate_versions': out(OPEN),
  'diagnosis.human_reviews': out(OPEN),
  'diagnosis.intake_answers': out(OPEN),
  'diagnosis.media_assets': IN,
  'diagnosis.media_use_blocks': out(OPEN),
  'diagnosis.preliminary_scopes': out(OPEN),
  'diagnosis.transcripts': out(OPEN),

  // names nobody itself: it belongs to a notification, and the copy shows it there
  'engagement.delivery_attempts': IN,
  'engagement.erasure_intents': out(PROTOCOL),
  'engagement.marketing_opt_out_requests': IN,
  'engagement.notifications': IN,
  'engagement.preference_projections': IN,
  'engagement.promotional_sends': IN,
  'engagement.referral_attributions': out(OPEN),
  'engagement.referrals': IN,
  'engagement.reviews': IN,
  'engagement.suppressions': IN,

  'fulfillment.appointment_reschedules': out(OPEN),
  'fulfillment.service_requests': out(OPEN),

  'growth.campaign_recipients': out(OPEN),
  'growth.erasure_intents': out(PROTOCOL),
  'growth.lifecycle_states': out(OPEN),

  'home.equipment_identifiers': out(HOUSEHOLD),
  'home.fact_disputes': out(HOUSEHOLD),
  'home.fact_provenance': out(HOUSEHOLD),
  'home.facts': out(HOUSEHOLD),
  'home.installed_part_projections': out(HOUSEHOLD),
  'home.maintenance_records': out(HOME_ENTRIES),
  'home.property_addresses': out(HOUSEHOLD),
  'home.service_history_entries': out(HOUSEHOLD),
  'home.service_history_findings': out(HOUSEHOLD),
  'home.service_history_outcomes': out(HOUSEHOLD),
  'home.service_request_links': out(HOUSEHOLD),
  'home.waitlist_deletion_intents': out(PROTOCOL),
  'home.waitlist_entries': IN,
  'home.warranties': out(HOME_ENTRIES),

  'identity.auth_identity_references': IN,
  'identity.communication_preferences': IN,
  'identity.consents': IN,
  'identity.contact_addresses': IN,
  'identity.deletion_intents': out(PROTOCOL),
  'identity.deletion_requests': IN,
  'identity.export_requests': IN,
  'identity.household_invitations': out(OPEN),
  'identity.household_members': IN,
  'identity.organization_invitations': out(OPEN),
  'identity.organization_memberships': out(OPEN),
  'identity.property_access_grants': out(HOUSEHOLD),
  'identity.role_assignments': out(OPEN),
  'identity.role_change_requests': out(OPEN),
  'identity.terms_acceptances': IN,
  'identity.user_profiles': IN,
  'identity.users': IN,

  'intelligence.erasure_intents': out(PROTOCOL),
  'intelligence.evaluation_links': out(OPEN),
  'intelligence.experiment_assignments': out(OPEN),
  'intelligence.model_evaluations': out(OPEN),

  'operations.internal_notes': out(STAFF_NOTES),
  'operations.manual_actions': out(STAFF_NOTES),

  'platform.audit_events': out(OPEN),
  'platform.idempotency_records': out(TECHNICAL),
  'platform.job_failures': out(TECHNICAL),
  'platform.outbox_events': out(TECHNICAL),

  'risk.claim_evidence': out(OPEN),
  'risk.claim_transitions': out(OPEN),
  'risk.claims': out(OPEN),
  'risk.complaint_transitions': out(OPEN),
  'risk.complaints': out(OPEN),
  'risk.deletion_decisions': out(PROTOCOL),
  'risk.incidents': out(OPEN),
  'risk.manual_overrides': out(OPEN),
  'risk.policy_decisions': out(OPEN),
  'risk.retention_holds': out(HOLD),

  'service.completion_evidence': out(OPEN),
  'service.customer_concerns': out(OPEN),
  'service.customer_signoffs': out(OPEN),
  'service.installed_parts': out(OPEN),
  'service.rejection_path_choices': out(OPEN),
  'service.scope_changes': out(OPEN),
  'service.scope_versions': out(OPEN),
  'service.service_outcomes': out(OPEN),
  'service.technician_findings': out(OPEN),
  'service.work_tasks': out(OPEN),

  'supply.contractor_agreement_acceptances': out(OPEN),
  'supply.contractors': out(OPEN),
  'supply.evidence_objects': out(OPEN),
  'supply.insurance_policies': out(OPEN),
  'supply.licenses': out(OPEN),
  'supply.technicians': out(OPEN),
});
