/**
 * The composition-root adapters of Growth's ports (FIX-GROW-002 plan D-10 to D-12). Since
 * FIX-GROW-004 D-13 they live in Growth's `./application` entry, so `fixora-api` and
 * `fixora-worker` build the same set; this module re-exports them for the bootstrap, the
 * integration harness and the E2E server.
 */
export {
  composeGrowthPorts,
  createCampaignStaffGrantsAdapter,
  createFrequencyPolicyAdapter,
  createMarketingContactAdapter,
  createPropertyRegionAdapter,
} from '@fixora/domain-growth/application';
export type {
  CampaignStaffGrantChecks,
  ContactFactsSource,
  GrowthPortSources,
  PolicyEvaluator,
  PropertyRegionSources,
} from '@fixora/domain-growth/application';
