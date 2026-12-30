import type { NextConfig } from 'next';

const nextConfig: NextConfig = {
  // Long-running Node server in a container (never serverless): the policy cache,
  // circuit breakers and provider registry live in process memory.
  output: 'standalone',

  // Keep these as plain Node requires instead of bundling them.
  serverExternalPackages: ['pino', 'mysql2', '@azure/identity', '@azure/keyvault-secrets'],

  // Public URLs from the design (/v1/...) map onto Next's /api folder.
  async rewrites() {
    return [
      { source: '/v1/sdk.js', destination: '/api/v1/sdk' }, // before the general rule
      { source: '/v1/:path*', destination: '/api/v1/:path*' },
      { source: '/health', destination: '/api/health' },
    ];
  },
};

export default nextConfig;
