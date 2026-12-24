import { createCipheriv, createDecipheriv, createHash, hkdfSync, randomBytes, randomInt } from "node:crypto";
import { Secret, TOTP } from "otpauth";
import { AuthError } from "./authError";

/**
 * TOTP secrets are stored AES-256-GCM encrypted in auth.db. The key is derived from the
 * AUTH_SECRET environment variable (not from a file in data/) so encrypted secrets remain
 * usable after restoring an auth/auth.db backup on any installation that uses the same
 * AUTH_SECRET. Without the original AUTH_SECRET, TOTP cannot be verified (fail-closed);
 * affected users must sign in with a recovery code or have an administrator reset 2FA.
 */
export const authSecretMinLength = 32;
const period = 30;
const digits = 6;
const issuer = "3D-PCC";
export const recoveryCodeCount = 10;
const recoveryAlphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";

export function mfaKey(env: NodeJS.ProcessEnv = process.env): Buffer {
  const secret = env.AUTH_SECRET?.trim() ?? "";
  if (!secret) throw new AuthError(503, "mfaSecretMissing");
  if (secret.length < authSecretMinLength) throw new AuthError(503, "mfaSecretInvalid");
  return Buffer.from(hkdfSync("sha256", secret, "3d-pcc-auth", "totp-secret-v1", 32));
}

export function encryptTotpSecret(secret: string, userId: string, key = mfaKey()): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  // Binding to the user id prevents copying an encrypted secret to another account.
  cipher.setAAD(Buffer.from(userId));
  const ciphertext = Buffer.concat([cipher.update(secret, "utf8"), cipher.final()]);
  return ["v1", iv.toString("base64url"), cipher.getAuthTag().toString("base64url"), ciphertext.toString("base64url")].join(":");
}

export function decryptTotpSecret(stored: string, userId: string, key = mfaKey()): string {
  const [version, iv, tag, ciphertext] = stored.split(":");
  if (version !== "v1" || !iv || !tag || !ciphertext) throw new AuthError(503, "mfaSecretInvalid");
  try {
    const decipher = createDecipheriv("aes-256-gcm", key, Buffer.from(iv, "base64url"));
    decipher.setAAD(Buffer.from(userId));
    decipher.setAuthTag(Buffer.from(tag, "base64url"));
    return Buffer.concat([decipher.update(Buffer.from(ciphertext, "base64url")), decipher.final()]).toString("utf8");
  } catch {
    throw new AuthError(503, "mfaSecretInvalid");
  }
}

export function generateTotpSecret(): string {
  return new Secret({ size: 20 }).base32;
}

function totp(secret: string, label = "") {
  return new TOTP({ issuer, label, algorithm: "SHA1", digits, period, secret: Secret.fromBase32(secret) });
}

export function totpUri(secret: string, username: string): string {
  return totp(secret, username).toString();
}

export function normalizeTotpCode(code: string): string | null {
  const value = code.replace(/[\s-]/g, "");
  return new RegExp(`^\\d{${digits}}$`).test(value) ? value : null;
}

/** Returns the matched time step, or null. Steps <= lastStep are rejected to prevent replay. */
export function verifyTotp(secret: string, code: string, lastStep: number, now = Date.now()): number | null {
  const token = normalizeTotpCode(code);
  if (!token) return null;
  const delta = totp(secret).validate({ token, timestamp: now, window: 1 });
  if (delta === null) return null;
  const step = TOTP.counter({ period, timestamp: now }) + delta;
  return step > lastStep ? step : null;
}

export function generateTotpCode(secret: string, now = Date.now()): string {
  return totp(secret).generate({ timestamp: now });
}

export function normalizeRecoveryCode(code: string): string | null {
  const value = code.replace(/[\s-]/g, "").toUpperCase();
  return /^[A-Z0-9]{12}$/.test(value) ? value : null;
}

export function hashRecoveryCode(normalized: string): string {
  return createHash("sha256").update(`3d-pcc-recovery:${normalized}`).digest("hex");
}

export function generateRecoveryCodes(count = recoveryCodeCount): string[] {
  return Array.from({ length: count }, () => {
    const value = Array.from({ length: 12 }, () => recoveryAlphabet[randomInt(recoveryAlphabet.length)]).join("");
    return `${value.slice(0, 4)}-${value.slice(4, 8)}-${value.slice(8)}`;
  });
}
