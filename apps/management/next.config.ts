import type { NextConfig } from 'next';

/**
 * management-web Next.js configuration (FIX-REPO-002; the `/` redirect is FIX-MGMT-001 D7).
 *
 * Skeleton configuration only. Deployment output mode, headers, security policy and PWA
 * behaviour are owned by the deployment (FIX-DEP-*), security (FIX-SEC-*) and client
 * requirements.
 */
const nextConfig: NextConfig = {
  reactStrictMode: true,
  poweredByHeader: false,
  // `/` has no page of its own (every page is a client component inside the access gate)
  redirects: () => Promise.resolve([{ source: '/', destination: '/manage', permanent: false }]),
};

export default nextConfig;
