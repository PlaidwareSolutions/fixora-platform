/**
 * What a person's copy of their data is made from (FIX-PROD-005 plan sections 12 and 17): every table of
 * the drill's register that names a person, or leads to one through another record, once. The drill proves
 * each answer: it makes the copy with and without the person's rows of that table, and the table is in the
 * copy, or decides what is in it, exactly when the two differ. `privacy-drill-copy.test.ts` refuses a new table without a line.
 *
 * `left out` is a fact about the program, with the decision or the open question it falls under. No rule
 * about what the copy should hold is set here.
 */
export type CopyLine =
  | 'in the copy'
  /** Its rows decide what else is in the copy; they are not in it themselves. */
  | 'decides what is in it'
  | { readonly leftOut: string };

const IN = 'in the copy';
const out = (leftOut: string): CopyLine => ({ leftOut });

/** Nobody has decided whether these belong in the copy. */
const OPEN = 'G-PROD-005-3 (open)';
/** The same question, for a table that names or leads to staff only; `what` it holds about them. */
const staff = (what: string): CopyLine => out(`${OPEN}; staff only: ${what}`);
/** The household's records, not one member's: the reading of round 15 that awaits the owner's word. */
const HOUSEHOLD = 'FIX-ID-006 plan C10 (shared records; the owner is still to confirm)';
const HOME_ENTRIES = 'G-HOME-009-3 (open)';
const STAFF_NOTES = 'OD-W8-07 (open, counsel)';
const TECHNICAL = 'a technical record for a short time (FD-14 statement 8)';
const COMMAND_IDS = 'the ids of commands already done';
const PROTOCOL = 'steps of an erasure; the copy names the request itself';
const HOLD = 'a held request reads as waiting, never why (FIX-ID-006, account-erasure runbook)';

export const COPY: Readonly<Record<string, CopyLine>> = Object.freeze({
  'commerce.check_failures': out(OPEN),
  'commerce.customer_payment_profile_references': out(OPEN),
  'commerce.customer_reference_intents': out(OPEN),
  'commerce.dispute_check_returns': out(OPEN),
  'commerce.dispute_checks': out(OPEN),
  'commerce.disputes': out(OPEN),
  'commerce.false_charge_reviews': out(OPEN),
  'commerce.found_payouts': out(OPEN),
  'commerce.hold_looks': out(OPEN),
  'commerce.item_settlements': out(OPEN),
  'commerce.request_confirmers': out(OPEN),
  'commerce.kept_hold_charges': out(OPEN),
  'commerce.kept_hold_decisions': out(OPEN),
  'commerce.payee_amounts': out(OPEN),
  'commerce.payee_onboarding_intents': out(OPEN),
  'commerce.payee_setup_people': out(OPEN),
  'commerce.payee_status_items': out(OPEN),
  'commerce.payment_authorizations': out(OPEN),
  'commerce.payment_captures': out(OPEN),
  'commerce.payments': out(OPEN),
  'commerce.payout_adjustments': out(OPEN),
  'commerce.payout_claim_holds': out(OPEN),
  'commerce.payout_list_checks': out(OPEN),
  'commerce.payout_outcome_reviews': out(OPEN),
  'commerce.payout_release_intents': out(OPEN),
  'commerce.payout_release_repeats': out(OPEN),
  'commerce.payouts': out(OPEN),
  'commerce.platform_fees': out(OPEN),
  'commerce.processing_fees': out(OPEN),
  'commerce.provider_call_intents': out(OPEN),
  'commerce.provider_call_read_attempts': out(OPEN),
  'commerce.provider_event_fact_amounts': out(OPEN),
  'commerce.provider_event_fact_sweep_failures': out(OPEN),
  'commerce.provider_event_fact_sweeps': out(OPEN),
  'commerce.provider_event_facts': out(OPEN),
  'commerce.provider_events': out(OPEN),
  'commerce.reconciliation_item_operations': out(OPEN),
  'commerce.reconciliation_items': out(OPEN),
  'commerce.refund_checks': out(OPEN),
  'commerce.not_taken_reads': out(OPEN),
  'commerce.not_taken_read_holds': out(OPEN),
  'commerce.not_taken_confirmations': out(OPEN),
  'commerce.refund_confirmations': out(OPEN),
  'commerce.refund_fee_readings': out(OPEN),
  'commerce.refund_outside_decisions': out(OPEN),
  'commerce.refund_outside_records': out(OPEN),
  'commerce.refund_take_backs': out(OPEN),
  'commerce.found_refunds': out(OPEN),
  'commerce.found_refund_records': out(OPEN),
  'commerce.found_refund_looks': out(OPEN),
  'commerce.found_refund_take_backs': out(OPEN),
  'commerce.refunds': out(OPEN),
  'commerce.unreadable_provider_events': out(OPEN),
  'commerce.work_order_service_facts': out(OPEN),

  // the cases and a list of the files; not the answers, the transcripts or the estimates
  'diagnosis.ai_analyses': out(OPEN),
  'diagnosis.ai_hypotheses': out(OPEN),
  'diagnosis.case_openings': out(OPEN),
  'diagnosis.case_operations': out(COMMAND_IDS),
  'diagnosis.deletion_intents': out(PROTOCOL),
  'diagnosis.diagnostic_cases': IN,
  'diagnosis.estimate_versions': out(OPEN),
  'diagnosis.estimates': out(OPEN),
  'diagnosis.human_reviews': out(OPEN),
  'diagnosis.intake_answers': out(OPEN),
  'diagnosis.media_assets': IN,
  'diagnosis.media_use_blocks': out(OPEN),
  'diagnosis.preliminary_scopes': out(OPEN),
  'diagnosis.recommendations': out(OPEN),
  'diagnosis.safety_checks': out(OPEN),
  'diagnosis.safety_findings': out(OPEN),
  'diagnosis.transcripts': out(OPEN),

  'ecosystem.partner_entitlements': staff('who gave a partner access, and who took it away'),
  'ecosystem.webhook_deliveries': staff('sent for a partner access, which names who gave it'),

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

  // the requests the person made and their appointments; of dispatch only the questions to the person
  'fulfillment.appointment_reschedules': out(OPEN),
  'fulfillment.appointments': IN,
  'fulfillment.assignments': out(OPEN),
  // G-ID-009-4: only the questions asked in the app and the person's own answers
  'fulfillment.dispatch_attempts': IN,
  'fulfillment.eta_records': out(OPEN),
  'fulfillment.fulfillment_decisions': out(OPEN),
  'fulfillment.job_offers': out(OPEN),
  'fulfillment.match_candidates': out(OPEN),
  'fulfillment.request_availability_windows': out(OPEN),
  'fulfillment.service_requests': IN,
  'fulfillment.technician_operational_locations': out('nothing writes it (OD-W4-05 A)'),

  'growth.attributions': out(OPEN),
  'growth.audience_definitions': staff('who wrote an audience'),
  'growth.campaign_recipients': out(OPEN),
  'growth.campaign_runs': staff('a run of a campaign, which names who wrote it'),
  'growth.campaign_triggers': staff('a rule of a campaign version, which names who wrote it'),
  'growth.campaign_versions': staff('who wrote a version of a campaign'),
  'growth.campaigns': staff('who wrote, checked and approved a campaign'),
  'growth.eligibility_rules': staff('a rule of a campaign version, which names who wrote it'),
  'growth.erasure_intents': out(PROTOCOL),
  'growth.lifecycle_states': out(OPEN),
  'growth.segments': staff('who wrote a segment'),
  'growth.suppression_rules': staff('a rule of a campaign version, which names who wrote it'),

  'home.equipment': out(HOUSEHOLD),
  'home.equipment_identifiers': out(HOUSEHOLD),
  'home.fact_disputes': out(HOUSEHOLD),
  'home.fact_provenance': out(HOUSEHOLD),
  'home.facts': out(HOUSEHOLD),
  'home.installed_part_projections': out(HOUSEHOLD),
  'home.maintenance_records': out(HOME_ENTRIES),
  'home.part_equipment_fact_records': out(HOUSEHOLD),
  'home.properties': out(HOUSEHOLD),
  'home.property_addresses': out(HOUSEHOLD),
  'home.property_systems': out(HOUSEHOLD),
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
  'identity.households': out(HOUSEHOLD),
  'identity.organization_invitations': out(OPEN),
  'identity.organization_memberships': out(OPEN),
  'identity.property_access_grants': 'decides what is in it',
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
  'operations.ops_assignments': out(OPEN),
  'operations.ops_case_signals': out(OPEN),
  'operations.ops_cases': out(OPEN),
  'operations.ops_escalations': out(OPEN),
  'operations.timeline_entries': out(OPEN),

  'platform.audit_events': out(OPEN),
  'platform.event_redeliveries': out(
    `${OPEN}; which staff member asked for an event to be sent again, and that event, which can be about a customer`,
  ),
  'platform.idempotency_records': out(TECHNICAL),
  'platform.job_failures': out(TECHNICAL),
  'platform.outbox_events': out(TECHNICAL),
  'platform.payment_call_answer_amounts': out(OPEN),
  'platform.payment_call_answers': out(OPEN),
  'platform.payment_closed_call_charges': out(OPEN),
  'platform.payment_closed_call_fees': out(OPEN),
  'platform.payment_closed_call_reads': out(OPEN),
  'platform.payment_payout_reads': out(OPEN),
  'platform.payment_provider_call_amounts': out(OPEN),
  'platform.payment_provider_calls': out(OPEN),

  'risk.claim_evidence': out(OPEN),
  'risk.claim_transitions': out(OPEN),
  'risk.claims': out(OPEN),
  'risk.complaint_transitions': out(OPEN),
  'risk.complaints': out(OPEN),
  'risk.deletion_decisions': out(PROTOCOL),
  'risk.eligibility_blocks': out(OPEN),
  'risk.fraud_signals': out(OPEN),
  'risk.incidents': out(OPEN),
  'risk.manual_overrides': out(OPEN),
  'risk.payment_facts': out(OPEN),
  'risk.policy_decisions': out(OPEN),
  'risk.retention_holds': out(HOLD),
  'risk.risk_findings': out(OPEN),

  // the person's own problem reports, and the jobs as the app shows them to whoever booked
  'service.completion_evidence': out(OPEN),
  'service.customer_concerns': IN,
  'service.customer_signoffs': out(OPEN),
  'service.installed_parts': IN,
  'service.needs_person_records': out(OPEN),
  'service.refused_completions': out(OPEN),
  'service.rejection_path_choices': out(OPEN),
  'service.scope_changes': IN,
  'service.scope_confirmations': out(OPEN),
  'service.scope_version_price_lines': IN,
  'service.scope_version_prices': IN,
  'service.scope_versions': IN,
  'service.service_outcomes': IN,
  'service.technician_completions': out(OPEN),
  'service.technician_findings': IN,
  'service.work_orders': IN,
  'service.work_tasks': out(OPEN),

  'supply.availability': out(OPEN),
  'supply.background_checks': out(OPEN),
  'supply.contractor_agreement_acceptances': out(OPEN),
  'supply.contractors': out(OPEN),
  'supply.credentials': out(OPEN),
  'supply.eligibility_decisions': out(OPEN),
  'supply.equipment_expertise': out(OPEN),
  'supply.evidence_objects': out(OPEN),
  'supply.insurance_policies': out(OPEN),
  'supply.job_preferences': out(OPEN),
  'supply.licenses': out(OPEN),
  'supply.manual_confirmations': out(OPEN),
  'supply.minimum_tickets': out(OPEN),
  'supply.service_profiles': out(OPEN),
  'supply.service_zones': out(OPEN),
  'supply.technician_skills': out(OPEN),
  'supply.technicians': out(OPEN),
  'supply.training_records': out(OPEN),
});

/** What the check below needs of a column (`Column` of the planter). */
interface LeadingColumn {
  readonly name: string;
  /** The table a foreign key on this column points to. */
  readonly references: string | null;
}

/** `service.work_orders` is named `work_order_id` in another table, also where no foreign key says so. */
const idNameOf = (table: string): string =>
  `${(table.split('.')[1] ?? '').replace(/ies$/, 'y').replace(/s$/, '')}_id`;

const ACCOUNTS = 'identity.users';

/**
 * Tables that lead to a person although nobody said what the copy does with them: the register calls them
 * "no person", and a column points to a table of the list, by a foreign key or by its name. Every
 * `..._user_id` is an account, whoever it names. An id kept under a general name (`aggregate_id`,
 * `subject_id`, `approved_by`) is not recognised.
 */
export function leadsUnsaid(
  columns: ReadonlyMap<string, readonly LeadingColumn[]>,
  copy: Readonly<Record<string, CopyLine>> = COPY,
): string[] {
  const names = new Map(Object.keys(copy).map((table) => [idNameOf(table), table]));
  return [...columns]
    .filter(([table]) => copy[table] === undefined)
    .flatMap(([table, named]) =>
      named.flatMap(({ name, references }) => {
        const to =
          references !== null && copy[references] !== undefined
            ? references
            : (names.get(name) ?? (name.endsWith('_user_id') ? ACCOUNTS : undefined));
        return to === undefined
          ? []
          : [`${table}.${name}: leads to ${to}, and the copy's list does not name it`];
      }),
    )
    .sort();
}
