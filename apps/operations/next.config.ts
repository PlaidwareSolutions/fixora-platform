import type { NextConfig } from 'next';

/**
 * operations-web Next.js configuration (FIX-REPO-002; the `/` redirect is FIX-OPSW-001).
 *
 * Skeleton configuration only. Deployment output mode, headers, security policy and PWA
 * behaviour are owned by the deployment (FIX-DEP-*), security (FIX-SEC-*) and client
 * requirements.
 */
const nextConfig: NextConfig = {
  reactStrictMode: true,
  poweredByHeader: false,
  // the `/` redirect is made by the request hook (`src/proxy.ts`), after the edge check: a
  // redirect configured here would be answered before the hook runs (FIX-SEC-005 Part 3)
};

export default nextConfig;
