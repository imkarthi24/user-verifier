import { DefaultAzureCredential } from '@azure/identity';
import { SecretClient } from '@azure/keyvault-secrets';
import type { SecretStore } from './secret-store';

const TIMEOUT_MS = 5000; // a visitor may be waiting

/**
 * Reads secrets from Azure Key Vault. Signs in with the App Service's managed identity (role: Key Vault
 * Secrets User), or with your own `az login` on a developer machine. No password or key to configure.
 */
export class KeyVaultSecretStore implements SecretStore {
  constructor(private readonly client: Pick<SecretClient, 'getSecret'>) {}

  static connect(vaultUrl: string): KeyVaultSecretStore {
    return new KeyVaultSecretStore(
      new SecretClient(vaultUrl, new DefaultAzureCredential(), { retryOptions: { maxRetries: 1 } }),
    );
  }

  async get(name: string): Promise<string | null> {
    try {
      const secret = await this.client.getSecret(name, { abortSignal: AbortSignal.timeout(TIMEOUT_MS) });
      return secret.value ?? null;
    } catch (err) {
      if ((err as { statusCode?: number } | null)?.statusCode === 404) return null;
      throw err;
    }
  }
}
