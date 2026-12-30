import type { NextConfig } from 'next';

const nextConfig: NextConfig = {
  // Long-running Node server in a container (never serverless): the policy cache,
  // circuit breakers and provider registry live in process memory.
  output: 'standalone',

  // Keep these as plain Node requires instead of bundling them.
  serverExternalPackages: ['pino', 'mysql2', '@azure/identity', '@azure/keyvault-secrets'],
};

export default nextConfig;
