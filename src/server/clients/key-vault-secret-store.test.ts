import { expect, it, vi } from 'vitest';
import { KeyVaultSecretStore } from './key-vault-secret-store';

const storeWith = (getSecret: () => Promise<unknown>) => new KeyVaultSecretStore({ getSecret: vi.fn(getSecret) as never });

it('returns the value; null when the secret does not exist', async () => {
  expect(await storeWith(async () => ({ value: 'v' })).get('a')).toBe('v');
  expect(await storeWith(() => Promise.reject(Object.assign(new Error('x'), { statusCode: 404 }))).get('a')).toBeNull();
});

it('rejects on any other failure, so it is not mistaken for a missing secret', async () => {
  await expect(storeWith(() => Promise.reject(Object.assign(new Error('no access'), { statusCode: 403 }))).get('a')).rejects.toThrow('no access');
});
