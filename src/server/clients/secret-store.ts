/** Where vendor keys come from: Azure Key Vault, or .env for local development (see container.ts). */
export interface SecretStore {
  /** null = there is no such secret. Rejects when the store can't be read. */
  get(name: string): Promise<string | null>;
}
