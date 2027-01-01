import type { WebServerErrorOutput } from '@fixora/platform-observability/web-server-errors';
import type { Instrumentation } from 'next';

let output: WebServerErrorOutput | undefined;

/**
 * Called once by Next.js before the server answers. In a built application the server then writes a
 * safe line about an error instead of the error (docs/implementation/web-uncaught-output-plan.md);
 * `next dev` prints as it always does.
 */
export async function register(): Promise<void> {
  if (process.env.NEXT_RUNTIME !== 'nodejs' || process.env.NODE_ENV !== 'production') return;
  const { installWebServerErrorOutput } =
    await import('@fixora/platform-observability/web-server-errors');
  output = installWebServerErrorOutput({
    service: 'technician-web',
    source: process.env,
    routesManifest: '.next/app-path-routes-manifest.json',
  });
}

export const onRequestError: Instrumentation.onRequestError = (error, _request, context) => {
  output?.requestFailed(error, context);
};
