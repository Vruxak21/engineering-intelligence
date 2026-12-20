import {
  decryptToken,
  encryptToken,
  keyIdentifier,
  type EncryptedToken,
} from "./credentials.ts";
import { ImportError } from "./errors.ts";

/**
 * Encrypts and decrypts GitHub connection tokens around one owner-only key file
 * (ING-002, owner decisions Q1 and Q12). Shared by the API (encrypt, validate) and the
 * worker (decrypt just before Git runs). The key file is read on every use, so a replaced
 * or removed key is noticed at once.
 *
 * Key creation is fail-closed: a new key is created only when the file is missing AND no
 * ciphertext exists. If ciphertexts exist and the key is missing, changed or insecure,
 * nothing is regenerated and every operation reports `credential_unavailable`.
 */

export type KeyLoader = (options: { create: boolean }) => Promise<Buffer>;

export type VaultStore = {
  storedKeyIds(): Promise<string[]>;
  getConnectionSecret(id: string): Promise<{
    id: string;
    ciphertext: Buffer;
    nonce: Buffer;
    keyId: string;
    tokenVersion: number;
    status: "active" | "invalid";
    expiresAt: Date | null;
    githubUserId: number;
  } | null>;
};

export class CredentialKeyUnavailableError extends Error {
  constructor() {
    super("The credential key file is missing, changed or insecure");
    this.name = "CredentialKeyUnavailableError";
  }
}

export function createCredentialVault(input: {
  loadKey: KeyLoader;
  store: VaultStore;
  installationId: () => Promise<string | null>;
}) {
  async function currentKey(create: boolean): Promise<Buffer> {
    try {
      return await input.loadKey({ create: false });
    } catch {
      if (!create) throw new CredentialKeyUnavailableError();
      // Create only when no stored ciphertext would be orphaned by a new key.
      if ((await input.store.storedKeyIds()).length > 0)
        throw new CredentialKeyUnavailableError();
      try {
        return await input.loadKey({ create: true });
      } catch {
        throw new CredentialKeyUnavailableError();
      }
    }
  }

  /** The key status, for diagnostics: never returns key material. */
  async function keyStatus(): Promise<"ready" | "absent" | "unavailable"> {
    let key: Buffer;
    try {
      key = await input.loadKey({ create: false });
    } catch {
      const stored = await input.store.storedKeyIds();
      return stored.length === 0 ? "absent" : "unavailable";
    }
    const keyId = keyIdentifier(key);
    const stored = await input.store.storedKeyIds();
    return stored.every((id) => id === keyId) ? "ready" : "unavailable";
  }

  async function installation(): Promise<string> {
    const id = await input.installationId();
    if (!id) throw new CredentialKeyUnavailableError();
    return id;
  }

  /** Encrypts a token for a connection id, creating the key on first use. */
  async function encrypt(
    connectionId: string,
    token: string,
  ): Promise<EncryptedToken & { keyId: string }> {
    const key = await currentKey(true);
    const keyId = keyIdentifier(key);
    const stored = await input.store.storedKeyIds();
    // Every stored ciphertext must use this key; a mixed state means the key was swapped.
    if (stored.some((id) => id !== keyId))
      throw new CredentialKeyUnavailableError();
    const binding = {
      installationId: await installation(),
      connectionId,
      keyId,
    };
    return { ...encryptToken(token, key, binding), keyId };
  }

  /**
   * Decrypts a connection's token. Throws {@link ImportError} with a fixed code, so a
   * caller can report it without ever handling token text in an error path.
   */
  async function decrypt(
    connectionId: string,
    options: { allowInvalid?: boolean; now?: Date } = {},
  ): Promise<{ token: string; tokenVersion: number; githubUserId: number }> {
    const secret = await input.store.getConnectionSecret(connectionId);
    if (!secret) throw new ImportError("connection_missing");
    if (secret.status === "invalid" && !options.allowInvalid)
      throw new ImportError("credential_invalid");
    if (
      secret.expiresAt !== null &&
      secret.expiresAt <= (options.now ?? new Date())
    )
      throw new ImportError("credential_expired");
    let key: Buffer;
    try {
      key = await currentKey(false);
    } catch {
      throw new ImportError("credential_unavailable");
    }
    try {
      const token = decryptToken(
        { ciphertext: secret.ciphertext, nonce: secret.nonce },
        key,
        {
          installationId: await installation(),
          connectionId: secret.id,
          keyId: secret.keyId,
        },
      );
      return {
        token,
        tokenVersion: secret.tokenVersion,
        githubUserId: secret.githubUserId,
      };
    } catch {
      // Wrong key, tampered ciphertext or a ciphertext bound to another row or database.
      throw new ImportError("credential_unavailable");
    }
  }

  return { encrypt, decrypt, keyStatus };
}

export type CredentialVault = ReturnType<typeof createCredentialVault>;
