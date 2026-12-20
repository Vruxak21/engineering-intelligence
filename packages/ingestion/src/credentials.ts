import {
  createCipheriv,
  createDecipheriv,
  createHmac,
  randomBytes,
  timingSafeEqual,
} from "node:crypto";

/**
 * GitHub token handling (ING-002, ADR 0007).
 *
 * - Only fine-grained personal access tokens (`github_pat_`) are accepted (owner decision
 *   Q2). Classic tokens (`ghp_`) and every other credential format are refused.
 * - Tokens are encrypted with AES-256-GCM under a 32-byte key read from an owner-only key
 *   file. The additional authenticated data binds a ciphertext to the installation, the
 *   connection and the key, so ciphertext copied to another row, database or key fails.
 * - No function here logs, stringifies or returns a token inside an error.
 */

export type TokenFormatResult =
  | { ok: true; token: string }
  | { ok: false; code: "token_classic_not_allowed" | "token_invalid_format" };

/** GitHub supports tokens up to 255 characters (2021 token format changelog). */
const MAX_TOKEN_LENGTH = 255;
const FINE_GRAINED = /^github_pat_[A-Za-z0-9_]{20,244}$/;
const CLASSIC_OR_OTHER_GITHUB = /^gh[pousr]_/;

export function checkTokenFormat(value: unknown): TokenFormatResult {
  if (typeof value !== "string")
    return { ok: false, code: "token_invalid_format" };
  // Surrounding whitespace is a paste artefact; anything inside the token is not.
  const token = value.trim();
  if (token.length === 0 || token.length > MAX_TOKEN_LENGTH)
    return { ok: false, code: "token_invalid_format" };
  if (CLASSIC_OR_OTHER_GITHUB.test(token))
    return { ok: false, code: "token_classic_not_allowed" };
  if (!FINE_GRAINED.test(token))
    return { ok: false, code: "token_invalid_format" };
  return { ok: true, token };
}

export const TOKEN_FORMAT_MESSAGES = {
  token_classic_not_allowed:
    "Classic personal access tokens are not accepted. Create a fine-grained token with read-only access.",
  token_invalid_format:
    "This is not a fine-grained GitHub personal access token. It should start with github_pat_.",
} as const;

/**
 * Recognizable GitHub credentials anywhere in a value (T2-05): fine-grained tokens and the
 * classic, OAuth, user-to-server, server-to-server and refresh token families. Used to
 * refuse a token pasted by mistake into a text field (a label, a project name, a
 * repository URL or name), so it is never stored, echoed or logged. Lengths follow
 * GitHub's formats closely enough to avoid matching ordinary names such as `ghp_test`.
 */
const EMBEDDED_GITHUB_CREDENTIAL =
  /github_pat_[A-Za-z0-9_]{20,}|gh[pousr]_[A-Za-z0-9]{30,}/;

export function containsGitHubCredential(value: unknown): boolean {
  return typeof value === "string" && EMBEDDED_GITHUB_CREDENTIAL.test(value);
}

export const CREDENTIAL_IN_TEXT_FIELD = {
  code: "credential_in_text_field",
  message:
    "This looks like a GitHub token. Tokens belong only in a connection's token field. Nothing was saved; revoke the token on GitHub if it was shared anywhere else.",
} as const;

const KEY_ID_LABEL = "revfolio-credential-key-v1";
const AAD_PREFIX = "revfolio:github-connection:v1";

/** A stable, non-reversible identifier of a key: 128 bits of HMAC-SHA-256 as hex. */
export function keyIdentifier(key: Buffer): string {
  if (key.length !== 32) throw new Error("Credential key must be 32 bytes");
  return createHmac("sha256", key)
    .update(KEY_ID_LABEL)
    .digest("hex")
    .slice(0, 32);
}

export type CredentialBinding = {
  installationId: string;
  connectionId: string;
  keyId: string;
};

function additionalData(binding: CredentialBinding) {
  return Buffer.from(
    `${AAD_PREFIX}:${binding.installationId}:${binding.connectionId}:${binding.keyId}`,
    "utf8",
  );
}

export type EncryptedToken = { ciphertext: Buffer; nonce: Buffer };

export function encryptToken(
  token: string,
  key: Buffer,
  binding: CredentialBinding,
): EncryptedToken {
  if (key.length !== 32) throw new Error("Credential key must be 32 bytes");
  if (keyIdentifier(key) !== binding.keyId)
    throw new Error("Credential key does not match the key identifier");
  const nonce = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, nonce);
  cipher.setAAD(additionalData(binding));
  const body = Buffer.concat([cipher.update(token, "utf8"), cipher.final()]);
  return { ciphertext: Buffer.concat([body, cipher.getAuthTag()]), nonce };
}

export class CredentialDecryptError extends Error {
  constructor() {
    super("The stored credential could not be decrypted");
    this.name = "CredentialDecryptError";
  }
}

export function decryptToken(
  encrypted: EncryptedToken,
  key: Buffer,
  binding: CredentialBinding,
): string {
  if (
    key.length !== 32 ||
    encrypted.nonce.length !== 12 ||
    encrypted.ciphertext.length < 17
  )
    throw new CredentialDecryptError();
  const expectedKeyId = Buffer.from(keyIdentifier(key), "utf8");
  const storedKeyId = Buffer.from(binding.keyId, "utf8");
  if (
    expectedKeyId.length !== storedKeyId.length ||
    !timingSafeEqual(expectedKeyId, storedKeyId)
  )
    throw new CredentialDecryptError();
  try {
    const tag = encrypted.ciphertext.subarray(-16);
    const body = encrypted.ciphertext.subarray(0, -16);
    const decipher = createDecipheriv("aes-256-gcm", key, encrypted.nonce);
    decipher.setAAD(additionalData(binding));
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(body), decipher.final()]).toString(
      "utf8",
    );
  } catch {
    throw new CredentialDecryptError();
  }
}

/**
 * The HTTP Basic credentials Git sends to GitHub. GitHub documents a personal access token
 * as the HTTPS password and does not use the username for authentication, so a fixed
 * placeholder username is used.
 */
export function basicAuthorizationHeader(token: string) {
  return `Authorization: Basic ${Buffer.from(`revfolio:${token}`, "utf8").toString("base64")}`;
}
