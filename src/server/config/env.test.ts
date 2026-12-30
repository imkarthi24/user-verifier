import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { envSecretStore, getEnv, getProviderConfig, resetEnvCache } from './env';

const verisoul = {
  VERISOUL_API_URL: 'https://api.example.test', VERISOUL_SDK_HOST: 'sandbox.js.verisoul.ai',
};
const rd = { RESEARCH_DEFENDER_ENV: 'staging' };

function load(vars: Record<string, string>) {
  vi.stubEnv('DATABASE_URL', 'mysql://x');
  for (const name of [...Object.keys(verisoul), ...Object.keys(rd)]) vi.stubEnv(name, vars[name]);
  resetEnvCache();
  return getProviderConfig();
}

it('PUBLIC_BASE_URL is required, and loses a trailing slash', () => {
  vi.stubEnv('DATABASE_URL', 'mysql://x');
  vi.stubEnv('PUBLIC_BASE_URL', 'https://verify.example.test/');
  resetEnvCache();
  expect(getEnv().PUBLIC_BASE_URL).toBe('https://verify.example.test');
  vi.stubEnv('PUBLIC_BASE_URL', undefined);
  resetEnvCache();
  expect(() => getEnv()).toThrow('PUBLIC_BASE_URL');
  vi.unstubAllEnvs();
  resetEnvCache();
});

describe('provider env config', () => {
  beforeEach(resetEnvCache);
  afterEach(() => {
    vi.unstubAllEnvs();
    resetEnvCache();
  });

  it('reads each provider, and leaves out one with nothing set', () => {
    expect(load({ ...verisoul, ...rd })).toEqual({
      verisoul: { apiUrl: 'https://api.example.test', sdkHost: 'sandbox.js.verisoul.ai' },
      research_defender: { env: 'staging' },
    });
    expect(load(rd).verisoul).toBeUndefined();
  });

  it('reads local vendor keys from VENDOR_* variables', async () => {
    vi.stubEnv('VENDOR_RESEARCH_DEFENDER_TPS_REG', '{}');
    expect(await envSecretStore.get('vendor-research-defender-tps-reg')).toBe('{}');
    expect(await envSecretStore.get('vendor-research-defender-nobody')).toBeNull();
  });

  it('refuses a half-configured provider and a host with https://', () => {
    expect(() => load({ VERISOUL_API_URL: 'https://api.example.test' })).toThrow(/VERISOUL.*partially configured/);
    expect(() => load({ ...verisoul, VERISOUL_SDK_HOST: 'https://js.verisoul.ai' })).toThrow('must be a host');
  });
});
