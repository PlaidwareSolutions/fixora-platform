import {
  onboardingApprovalContextSchema,
  onboardingApprovalPolicy,
  onboardingDocumentsContextSchema,
  onboardingDocumentsPolicy,
  onboardingIdentityContextSchema,
  onboardingIdentityPolicy,
  onboardingSandboxContextSchema,
  onboardingSandboxPolicy,
  onboardingTrainingContextSchema,
  onboardingTrainingPolicy,
} from '@fixora/domain-marketplace-supply/application';
import type { DeclaredPolicyEntry } from '@fixora/domain-trust-risk';

/**
 * The Marketplace Supply policy definitions this deployable hands to Trust & Risk (FIX-VS-003 Part
 * 2b; OD-W3-10; ADR-0010 PE-17): the gates of the five onboarding steps. Kept in a module of its own
 * because a module imports at most one domain's application entry
 * (`ARCH_ROUTE_SINGLE_APPLICATION`); the bootstrap spreads this list beside `POLICY_DEFINITIONS`.
 */
export const SUPPLY_POLICY_DEFINITIONS: readonly DeclaredPolicyEntry[] = Object.freeze([
  { definition: onboardingIdentityPolicy, contextSchema: onboardingIdentityContextSchema },
  { definition: onboardingDocumentsPolicy, contextSchema: onboardingDocumentsContextSchema },
  { definition: onboardingTrainingPolicy, contextSchema: onboardingTrainingContextSchema },
  { definition: onboardingSandboxPolicy, contextSchema: onboardingSandboxContextSchema },
  { definition: onboardingApprovalPolicy, contextSchema: onboardingApprovalContextSchema },
]);
