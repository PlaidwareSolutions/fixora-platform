import type { NextConfig } from 'next';

/**
 * operations-web Next.js configuration (FIX-REPO-002).
 *
 * Skeleton configuration only. Deployment output mode, headers, security policy and PWA
 * behaviour are owned by the deployment (FIX-DEP-*), security (FIX-SEC-*) and client
 * requirements.
 */
const nextConfig: NextConfig = {
  reactStrictMode: true,
  poweredByHeader: false,
};

export default nextConfig;
