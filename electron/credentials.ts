import path from 'node:path';
import type { ConfigurableAIProviderId } from '../src/shared/types';
import { readJson, writeJson } from './storage';
import { serial } from './ownership';
import { endpoint, providerEndpoint } from './validation';

export interface SecretCrypto {
  available(): boolean;
  backend(): string;
  encrypt(value: string): Buffer;
  decrypt(value: Buffer): string;
}

interface CredentialFile {
  version: 1;
  entries: Partial<Record<ConfigurableAIProviderId, string>>;
  endpoints?: Partial<Record<ConfigurableAIProviderId, string>>;
}

export class CredentialStore {
  private readonly filePath: string;
  constructor(appDataPath: string, private readonly crypto: SecretCrypto) {
    this.filePath = path.join(appDataPath, 'credentials.enc.json');
  }

  storageStatus(): { available: boolean; backend: string; secure: boolean } {
    const backend = this.crypto.backend();
    const available = this.crypto.available();
    return { available, backend, secure: available && backend !== 'basic_text' };
  }

  private assertSecure(): void {
    const status = this.storageStatus();
    if (!status.available) throw new Error('Secure credential storage is unavailable. No API key was saved.');
    if (!status.secure) throw new Error(process.platform === 'linux'
      ? 'The Linux keyring is unavailable and Electron selected an insecure plaintext fallback. Unlock or configure GNOME Keyring/KWallet before saving API keys.'
      : 'The operating system credential protection backend is unavailable and Electron selected an insecure plaintext fallback. No API key was saved.');
  }

  private async read(): Promise<CredentialFile> {
    return readJson<CredentialFile>(this.filePath, { version: 1, entries: {} });
  }

  set(provider: ConfigurableAIProviderId, value: string, destination = providerEndpoint(provider, {})): Promise<void> {
    return serial(this.filePath, async () => {
    const clean = value.trim();
    if (!clean) return this.delete(provider);
    this.assertSecure();
    const current = await this.read();
    current.entries[provider] = this.crypto.encrypt(clean).toString('base64');
    current.endpoints = { ...current.endpoints, [provider]: endpoint(destination) };
    await writeJson(this.filePath, current);
    });
  }

  async get(provider: ConfigurableAIProviderId, destination = providerEndpoint(provider, {})): Promise<string | undefined> {
    const current = await this.read();
    const encrypted = current.entries[provider];
    if (!encrypted) return undefined;
    // Legacy secrets are restricted to the provider default until explicitly saved again.
    if (endpoint(destination) !== (current.endpoints?.[provider] ?? providerEndpoint(provider, {}))) throw new Error('Saved credential belongs to a different endpoint. Re-enter it explicitly for this destination.');
    this.assertSecure();
    try { return this.crypto.decrypt(Buffer.from(encrypted, 'base64')); }
    catch { throw new Error(`The saved ${provider} credential cannot be decrypted on this computer. Re-enter it in AI Providers settings.`); }
  }

  async has(provider: ConfigurableAIProviderId): Promise<boolean> {
    const current = await this.read();
    return Boolean(current.entries[provider]);
  }

  delete(provider: ConfigurableAIProviderId): Promise<void> {
    return serial(this.filePath, async () => {
    const current = await this.read();
    delete current.entries[provider];
    if (current.endpoints) delete current.endpoints[provider];
    await writeJson(this.filePath, current);
    });
  }
}
