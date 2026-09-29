/**
 * The three required deployment environments (Initial Deployment Specification section 31; Data
 * Architecture section 28; Railway + Cloudflare Deployment Manifest section 1). The optional
 * preview/ephemeral environment of section 31 is not added here; it is a deployment decision.
 */
export const APP_ENVIRONMENTS = Object.freeze(['development', 'staging', 'production'] as const);
export type AppEnvironment = (typeof APP_ENVIRONMENTS)[number];

/** The Node.js runtime modes the platform validates. Next.js sets this value itself. */
export const NODE_ENVIRONMENTS = Object.freeze(['development', 'test', 'production'] as const);
export type NodeEnvironment = (typeof NODE_ENVIRONMENTS)[number];
