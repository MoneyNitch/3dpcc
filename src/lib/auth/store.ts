import Database from "better-sqlite3";
import { createHash, randomBytes, randomUUID, scrypt, timingSafeEqual } from "node:crypto";
import { mkdirSync } from "node:fs";
import { readFile, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import { z } from "zod";
import { builtInRoles, permissions, withRequiredReadPermissions, type AuthUser, type Identity, type Role } from "./permissions";
import { defaultPasswordPolicy, passwordPolicyError, passwordPolicySchema } from "./passwordPolicy";
import { AuthError } from "./authError";
import {
  decryptTotpSecret, encryptTotpSecret, generateRecoveryCodes, generateTotpSecret, hashRecoveryCode, mfaKey,
  normalizeRecoveryCode, totpUri, verifyTotp,
} from "./mfa";

export { AuthError, isAuthError } from "./authError";

const deriveKey = promisify(scrypt);
export const usernameSchema = z.string().trim().min(3).max(64).regex(/^[a-zA-Z0-9_.-]+$/).transform((value) => value.toLowerCase());
export const passwordSchema = z.string().min(1).max(128);
export const userSchema = z.strictObject({
  username: usernameSchema, roleId: z.string().min(1).max(64), active: z.boolean(),
  password: passwordSchema.optional(),
});
export const roleSchema = z.strictObject({
  name: z.string().trim().min(1).max(64),
  permissions: z.array(z.enum(permissions)).max(permissions.length),
});

export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16).toString("hex");
  const key = await deriveKey(password, salt, 64) as Buffer;
  return `${salt}:${key.toString("hex")}`;
}
export async function verifyPassword(password: string, stored: string): Promise<boolean> {
  const [salt, hash] = stored.split(":");
  // Passwordless accounts (passwordlessHash) and malformed hashes never match.
  if (!salt || !hash || !/^[0-9a-f]{128}$/.test(hash)) return false;
  const key = await deriveKey(password, salt, 64) as Buffer;
  return timingSafeEqual(key, Buffer.from(hash, "hex"));
}
function digest(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}
interface UserRow {
  id: string; username: string; role_id: string; active: number;
  must_change_password: number; must_change_username: number; password_hash: string;
}
interface TokenRow { id: string; user_id: string; name: string; created_at: number }
export interface ApiKeyView { id: string; userId: string; name: string; createdAt: number }
export const sessionSeconds = 12 * 60 * 60;
export const rememberedSessionSeconds = 30 * 24 * 60 * 60;
/** Stored as password_hash for accounts without a password (for example SSO-provisioned users). */
export const passwordlessHash = "!";
/** Lifetime of the pending (pre-2FA) login token. It grants no application access. */
export const mfaPendingSeconds = 5 * 60;
const mfaSetupSeconds = 15 * 60;
const maxPendingAttempts = 5;
export const firstFactorMethods = ["password", "passkey", "oidc"] as const;
export type FirstFactorMethod = typeof firstFactorMethods[number];
export type FirstFactorResult =
  | { status: "authenticated"; user: Identity; token: string; maxAge: number }
  | { status: "mfaRequired"; pendingToken: string; maxAge: number };
export interface FirstFactorOptions { method?: FirstFactorMethod; rememberMe?: boolean; now?: number }
/**
 * Re-authentication for sensitive account changes. Accounts with a password must supply it.
 * Passwordless accounts must supply proofUserId: the user id returned by an already consumed,
 * single-use, purpose-bound fresh re-authentication proof (consumeOidcReauthProof). Session age
 * alone is never accepted. sessionToken is the caller's current app session token; it is required
 * for the proof path and, when given, the change is only applied if that session is still valid for
 * the same user inside the mutating transaction (guards against concurrent logout/revocation).
 * The password state verified during re-authentication is re-checked in the same transaction.
 */
export interface ReauthInput { password?: string; proofUserId?: string; sessionToken?: string; now?: number }
export interface MfaStatus { enabled: boolean; setupPending: boolean; recoveryCodesRemaining: number; hasPassword: boolean }
export type ManagedUser = AuthUser & { mfaEnabled: boolean };
interface MfaRow { user_id: string; secret: string; enabled: number; last_step: number; created_at: number; enabled_at: number | null }
interface PendingRow { hash: string; user_id: string; expires_at: number; remember: number; method: string; attempts: number }

export function createAuthStore(file: string) {
  const db = new Database(file);
  db.pragma("journal_mode = WAL");
  db.pragma("foreign_keys = ON");
  db.pragma("busy_timeout = 5000");
  db.exec(`
    CREATE TABLE IF NOT EXISTS auth_users (
      id TEXT PRIMARY KEY, username TEXT NOT NULL UNIQUE, role_id TEXT NOT NULL,
      active INTEGER NOT NULL, password_hash TEXT NOT NULL,
      must_change_password INTEGER NOT NULL, must_change_username INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS auth_roles (id TEXT PRIMARY KEY, name TEXT NOT NULL UNIQUE, permissions TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS auth_sessions (
      hash TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES auth_users(id) ON DELETE CASCADE,
      expires_at INTEGER NOT NULL, scope TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS auth_api_keys (
      id TEXT PRIMARY KEY, hash TEXT NOT NULL UNIQUE, user_id TEXT NOT NULL REFERENCES auth_users(id) ON DELETE CASCADE,
      name TEXT NOT NULL, created_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS auth_attempts (bucket TEXT PRIMARY KEY, count INTEGER NOT NULL, expires_at INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS auth_meta (id INTEGER PRIMARY KEY CHECK(id = 1));
    CREATE TABLE IF NOT EXISTS auth_password_policy (id INTEGER PRIMARY KEY CHECK(id = 1), value TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS auth_mfa (
      user_id TEXT PRIMARY KEY REFERENCES auth_users(id) ON DELETE CASCADE, secret TEXT NOT NULL,
      enabled INTEGER NOT NULL, last_step INTEGER NOT NULL, created_at INTEGER NOT NULL, enabled_at INTEGER
    );
    CREATE TABLE IF NOT EXISTS auth_mfa_recovery_codes (
      user_id TEXT NOT NULL REFERENCES auth_users(id) ON DELETE CASCADE, hash TEXT NOT NULL, used_at INTEGER,
      PRIMARY KEY (user_id, hash)
    );
    CREATE TABLE IF NOT EXISTS auth_mfa_pending (
      hash TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES auth_users(id) ON DELETE CASCADE,
      expires_at INTEGER NOT NULL, remember INTEGER NOT NULL, method TEXT NOT NULL, attempts INTEGER NOT NULL
    );
  `);
  // Databases and backups from older versions lack the session creation time used for re-authentication.
  // Re-check inside an immediate transaction so concurrent workers do not both add the column.
  const hasSessionCreatedAt = () => (db.prepare("PRAGMA table_info(auth_sessions)").all() as { name: string }[])
    .some((column) => column.name === "created_at");
  if (!hasSessionCreatedAt()) {
    db.transaction(() => {
      if (!hasSessionCreatedAt()) db.exec("ALTER TABLE auth_sessions ADD COLUMN created_at INTEGER NOT NULL DEFAULT 0");
    }).immediate();
  }
  let ready: Promise<void> | undefined;
  function initialize() {
    ready ??= (async () => {
      if (db.prepare("SELECT id FROM auth_meta WHERE id = 1").get()) return;
      const passwordHash = await hashPassword("admin");
      // A persistent marker prevents re-seeding deleted accounts; the transaction handles concurrent workers.
      db.transaction(() => {
        if (db.prepare("SELECT id FROM auth_meta WHERE id = 1").get()) return;
        db.prepare(`INSERT INTO auth_users VALUES (?, 'admin', 'superadmin', 1, ?, 1, 1)`).run(randomUUID(), passwordHash);
        db.prepare("INSERT INTO auth_meta VALUES (1)").run();
      }).immediate();
    })();
    return ready;
  }
  function roles(): Role[] {
    const rows = db.prepare("SELECT id, name, permissions FROM auth_roles ORDER BY name").all() as { id: string; name: string; permissions: string }[];
    return [...builtInRoles, ...rows.map((row) => ({
      ...row, builtIn: false, permissions: z.array(z.enum(permissions)).parse(JSON.parse(row.permissions)),
    }))];
  }
  function publicUser(row: UserRow): AuthUser {
    return {
      id: row.id, username: row.username, roleId: row.role_id, active: Boolean(row.active),
      mustChangePassword: Boolean(row.must_change_password), mustChangeUsername: Boolean(row.must_change_username),
    };
  }
  function userRow(id: string): UserRow | undefined {
    return db.prepare("SELECT * FROM auth_users WHERE id = ?").get(id) as UserRow | undefined;
  }
  function identity(id: string): Identity | null {
    const row = userRow(id);
    if (!row?.active) return null;
    const role = roles().find((role) => role.id === row.role_id);
    if (!role) throw new Error("Stored authentication role is missing.");
    return { ...publicUser(row), permissions: role.permissions };
  }
  function passwordPolicy() {
    const row = db.prepare("SELECT value FROM auth_password_policy WHERE id = 1").get() as { value: string } | undefined;
    return row ? passwordPolicySchema.parse(JSON.parse(row.value)) : { ...defaultPasswordPolicy };
  }
  function savePasswordPolicy(actor: string, raw: unknown) {
    const policy = passwordPolicySchema.parse(raw);
    if (!identity(actor)?.permissions.includes("users.manage")) throw new AuthError(403, "forbidden");
    db.prepare("INSERT INTO auth_password_policy VALUES (1, ?) ON CONFLICT(id) DO UPDATE SET value = excluded.value")
      .run(JSON.stringify(policy));
  }
  function validatePassword(password: string) {
    const error = passwordPolicyError(password, passwordPolicy());
    if (error) throw new AuthError(400, error);
  }
  function invalidate(id: string) {
    db.prepare("DELETE FROM auth_sessions WHERE user_id = ?").run(id);
    db.prepare("DELETE FROM auth_mfa_pending WHERE user_id = ?").run(id);
    db.prepare("DELETE FROM auth_api_keys WHERE user_id = ?").run(id);
  }
  function requireRole(id: string) {
    if (!roles().some((role) => role.id === id)) throw new AuthError(400, "roleMissing");
  }
  function ensureSuperadmin(id: string, active: boolean, roleId: string) {
    const row = userRow(id);
    if (row?.active && row.role_id === "superadmin" && (!active || roleId !== "superadmin")) {
      const others = db.prepare("SELECT id FROM auth_users WHERE active = 1 AND role_id = 'superadmin' AND id <> ?").get(id);
      if (!others) throw new AuthError(409, "lastSuperadmin");
    }
  }
  function session(token: string, now = Date.now(), scope = "app"): Identity | null {
    const row = db.prepare("SELECT user_id FROM auth_sessions WHERE hash = ? AND expires_at > ? AND scope = ?").get(digest(token), now, scope) as { user_id: string } | undefined;
    return row ? identity(row.user_id) : null;
  }
  function newSession(id: string, scope = "app", lifetimeSeconds?: number): string {
    const token = randomBytes(32).toString("base64url");
    db.prepare("DELETE FROM auth_sessions WHERE expires_at <= ?").run(Date.now());
    const lifetime = lifetimeSeconds ?? (scope === "docs" ? 3600 : sessionSeconds);
    db.prepare("INSERT INTO auth_sessions (hash, user_id, expires_at, scope, created_at) VALUES (?, ?, ?, ?, ?)")
      .run(digest(token), id, Date.now() + lifetime * 1000, scope, Date.now());
    return token;
  }
  function throttle(username: string, now: number) {
    db.transaction(() => {
      db.prepare("DELETE FROM auth_attempts WHERE expires_at <= ?").run(now);
      for (const [bucket, limit, duration] of [["global", 100, 60_000], [`user:${username}`, 10, 900_000]] as const) {
        const row = db.prepare("SELECT count FROM auth_attempts WHERE bucket = ?").get(bucket) as { count: number } | undefined;
        if (row && row.count >= limit) throw new AuthError(429, "rateLimited");
        db.prepare("INSERT INTO auth_attempts VALUES (?, 1, ?) ON CONFLICT(bucket) DO UPDATE SET count = count + 1").run(bucket, now + duration);
      }
    }).immediate();
  }
  let dummyHash: Promise<string> | undefined;
  async function login(username: string, password: string, now = Date.now(), rememberMe = false): Promise<FirstFactorResult> {
    await initialize();
    throttle(username, now);
    const row = db.prepare("SELECT * FROM auth_users WHERE username = ?").get(username) as UserRow | undefined;
    // Always run scrypt so response timing does not reveal whether the account exists or has a password.
    const fallback = db.prepare("SELECT password_hash FROM auth_users WHERE password_hash <> ? LIMIT 1").get(passwordlessHash) as { password_hash: string } | undefined;
    const comparison = row && row.password_hash !== passwordlessHash ? row.password_hash
      : fallback?.password_hash ?? await (dummyHash ??= hashPassword(randomBytes(16).toString("hex")));
    const valid = await verifyPassword(password, comparison) && row?.password_hash === comparison;
    if (!valid || !row?.active) throw new AuthError(401, "invalidLogin");
    // Recheck after asynchronous password verification in case an administrator changed the account.
    const current = userRow(row.id);
    if (!current?.active || current.password_hash !== row.password_hash) throw new AuthError(401, "invalidLogin");
    db.prepare("DELETE FROM auth_attempts WHERE bucket = ?").run(`user:${username}`);
    return completeFirstFactor(row.id, { method: "password", rememberMe, now });
  }
  function mfaRow(userId: string): MfaRow | undefined {
    return db.prepare("SELECT * FROM auth_mfa WHERE user_id = ?").get(userId) as MfaRow | undefined;
  }
  function mfaEnabled(userId: string): boolean {
    return Boolean(mfaRow(userId)?.enabled);
  }
  /**
   * Central login step for every sign-in method AFTER the caller has fully verified the first
   * factor (password, passkey assertion, OIDC callback). Never call it for unverified users.
   *
   * - Users without enabled TOTP get a normal app session ({ status: "authenticated", token }).
   * - Users with enabled TOTP get only a short-lived pending token ({ status: "mfaRequired",
   *   pendingToken }); it is stored separately from app sessions, so session() never accepts it.
   *   The pending token must be completed with verifyMfaLogin().
   *
   * Use applyFirstFactorResult()/firstFactorRedirect() from ./mfaHttp to set the right cookie.
   * Throws AuthError(401, "invalidLogin") for missing or inactive users.
   */
  async function completeFirstFactor(userId: string, options: FirstFactorOptions = {}): Promise<FirstFactorResult> {
    await initialize();
    const now = options.now ?? Date.now();
    const method = options.method ?? "password";
    if (!firstFactorMethods.includes(method)) throw new AuthError(400, "invalidInput");
    const rememberMe = options.rememberMe ?? false;
    return db.transaction((): FirstFactorResult => {
      const user = identity(userId);
      if (!user) throw new AuthError(401, "invalidLogin");
      if (mfaEnabled(userId)) {
        const pendingToken = randomBytes(32).toString("base64url");
        db.prepare("DELETE FROM auth_mfa_pending WHERE expires_at <= ?").run(now);
        // Keep at most five concurrent pending logins per user.
        db.prepare(`DELETE FROM auth_mfa_pending WHERE user_id = ? AND hash NOT IN (
          SELECT hash FROM auth_mfa_pending WHERE user_id = ? ORDER BY expires_at DESC LIMIT 4)`).run(userId, userId);
        db.prepare("INSERT INTO auth_mfa_pending (hash, user_id, expires_at, remember, method, attempts) VALUES (?, ?, ?, ?, ?, 0)")
          .run(digest(pendingToken), userId, now + mfaPendingSeconds * 1000, Number(rememberMe), method);
        return { status: "mfaRequired", pendingToken, maxAge: mfaPendingSeconds };
      }
      const maxAge = rememberMe ? rememberedSessionSeconds : sessionSeconds;
      return { status: "authenticated", user, token: newSession(userId, "app", maxAge), maxAge };
    }).immediate();
  }
  function pendingRow(token: string, now: number): PendingRow | undefined {
    if (!token) return undefined;
    return db.prepare("SELECT * FROM auth_mfa_pending WHERE hash = ? AND expires_at > ?").get(digest(token), now) as PendingRow | undefined;
  }
  /** Information about a pending (pre-2FA) login, or null. Grants no access. */
  function mfaPending(token: string, now = Date.now()): { userId: string; method: string } | null {
    const row = pendingRow(token, now);
    return row && identity(row.user_id) ? { userId: row.user_id, method: row.method } : null;
  }
  /** Atomically verifies and consumes a TOTP (replay-protected) or single-use recovery code. Call inside a transaction. */
  function consumeSecondFactor(userId: string, code: string, now: number): "totp" | "recovery" | null {
    const row = mfaRow(userId);
    if (!row?.enabled) return null;
    const recovery = normalizeRecoveryCode(code);
    if (recovery) {
      return db.prepare("UPDATE auth_mfa_recovery_codes SET used_at = ? WHERE user_id = ? AND hash = ? AND used_at IS NULL")
        .run(now, userId, hashRecoveryCode(recovery)).changes ? "recovery" : null;
    }
    const step = verifyTotp(decryptTotpSecret(row.secret, userId), code, row.last_step, now);
    if (step === null) return null;
    return db.prepare("UPDATE auth_mfa SET last_step = ? WHERE user_id = ? AND last_step < ?").run(step, userId, step).changes ? "totp" : null;
  }
  function remainingRecoveryCodes(userId: string): number {
    return (db.prepare("SELECT COUNT(*) AS count FROM auth_mfa_recovery_codes WHERE user_id = ? AND used_at IS NULL").get(userId) as { count: number }).count;
  }
  function replaceRecoveryCodes(userId: string): string[] {
    const codes = generateRecoveryCodes();
    db.prepare("DELETE FROM auth_mfa_recovery_codes WHERE user_id = ?").run(userId);
    const insert = db.prepare("INSERT INTO auth_mfa_recovery_codes (user_id, hash, used_at) VALUES (?, ?, NULL)");
    for (const code of codes) insert.run(userId, hashRecoveryCode(normalizeRecoveryCode(code)!));
    return codes;
  }
  /**
   * Completes a pending login with a TOTP or recovery code. The pending token is single-use,
   * limited to five attempts and additionally rate-limited per user.
   */
  function verifyMfaLogin(pendingToken: string, code: string, now = Date.now()) {
    const hash = digest(pendingToken);
    const pending = pendingRow(pendingToken, now);
    if (!pending) throw new AuthError(401, "mfaExpired");
    throttle(`mfa:${pending.user_id}`, now);
    const outcome = db.transaction(() => {
      const current = pendingRow(pendingToken, now);
      if (!current) return { error: new AuthError(401, "mfaExpired") };
      if (current.attempts >= maxPendingAttempts) {
        db.prepare("DELETE FROM auth_mfa_pending WHERE hash = ?").run(hash);
        return { error: new AuthError(429, "rateLimited") };
      }
      db.prepare("UPDATE auth_mfa_pending SET attempts = attempts + 1 WHERE hash = ?").run(hash);
      const user = identity(current.user_id);
      if (!user) {
        db.prepare("DELETE FROM auth_mfa_pending WHERE hash = ?").run(hash);
        return { error: new AuthError(401, "mfaExpired") };
      }
      let factor: "totp" | "recovery" | null;
      try { factor = consumeSecondFactor(current.user_id, code, now); }
      catch (error) { return { error }; }
      if (!factor) {
        if (current.attempts + 1 >= maxPendingAttempts) db.prepare("DELETE FROM auth_mfa_pending WHERE hash = ?").run(hash);
        return { error: new AuthError(401, "mfaInvalidCode") };
      }
      db.prepare("DELETE FROM auth_mfa_pending WHERE hash = ?").run(hash);
      db.prepare("DELETE FROM auth_attempts WHERE bucket = ?").run(`user:mfa:${current.user_id}`);
      const maxAge = current.remember ? rememberedSessionSeconds : sessionSeconds;
      return {
        result: {
          status: "authenticated" as const, user, token: newSession(current.user_id, "app", maxAge), maxAge,
          factor, recoveryCodesRemaining: remainingRecoveryCodes(current.user_id),
        },
      };
    }).immediate();
    if ("error" in outcome) throw outcome.error;
    return outcome.result;
  }
  /** Verifies re-authentication and returns the verified password state for assertReauthBound(). */
  async function reauthenticate(userId: string, input: ReauthInput): Promise<string> {
    const now = input.now ?? Date.now();
    const row = userRow(userId);
    if (!row?.active) throw new AuthError(401, "loginRequired");
    if (row.password_hash !== passwordlessHash) {
      throttle(`reauth:${userId}`, now);
      if (!input.password || !await verifyPassword(input.password, row.password_hash) || userRow(userId)?.password_hash !== row.password_hash) {
        throw new AuthError(401, "invalidPassword");
      }
      db.prepare("DELETE FROM auth_attempts WHERE bucket = ?").run(`user:reauth:${userId}`);
    } else if (!input.proofUserId || input.proofUserId !== userId || !input.sessionToken) {
      throw new AuthError(401, "reauthRequired");
    }
    assertReauthBound(userId, input, row.password_hash);
    return row.password_hash;
  }
  /** Must run inside the mutating transaction: user, password state and bound session are unchanged. */
  function assertReauthBound(userId: string, input: ReauthInput, passwordHash: string) {
    const row = userRow(userId);
    if (!row?.active || row.password_hash !== passwordHash) throw new AuthError(409, "accountChanged");
    if (input.sessionToken !== undefined && session(input.sessionToken, input.now ?? Date.now())?.id !== userId) {
      throw new AuthError(401, "loginRequired");
    }
  }
  /** Rate-limited password re-check for account linking; false for passwordless accounts. */
  async function verifyUserPassword(userId: string, password: string, now = Date.now()): Promise<boolean> {
    const row = userRow(userId);
    if (!row?.active || row.password_hash === passwordlessHash) return false;
    throttle(`reauth:${userId}`, now);
    const valid = await verifyPassword(password, row.password_hash) && userRow(userId)?.password_hash === row.password_hash;
    if (valid) db.prepare("DELETE FROM auth_attempts WHERE bucket = ?").run(`user:reauth:${userId}`);
    return valid;
  }
  function hasPassword(userId: string): boolean {
    const row = userRow(userId);
    return Boolean(row && row.password_hash !== passwordlessHash);
  }
  function mfaStatus(userId: string): MfaStatus {
    const row = mfaRow(userId);
    return {
      enabled: Boolean(row?.enabled), setupPending: Boolean(row && !row.enabled),
      recoveryCodesRemaining: row?.enabled ? remainingRecoveryCodes(userId) : 0, hasPassword: hasPassword(userId),
    };
  }
  /** Starts TOTP enrollment after re-authentication. Returns the plain secret once for the authenticator app. */
  async function beginMfaSetup(userId: string, input: ReauthInput) {
    const now = input.now ?? Date.now();
    const key = mfaKey();
    const passwordHash = await reauthenticate(userId, input);
    const secret = generateTotpSecret();
    const encrypted = encryptTotpSecret(secret, userId, key);
    const username = db.transaction(() => {
      assertReauthBound(userId, input, passwordHash);
      const user = userRow(userId)!;
      if (mfaEnabled(userId)) throw new AuthError(409, "mfaAlreadyEnabled");
      db.prepare("DELETE FROM auth_mfa_recovery_codes WHERE user_id = ?").run(userId);
      db.prepare(`INSERT INTO auth_mfa (user_id, secret, enabled, last_step, created_at, enabled_at) VALUES (?, ?, 0, 0, ?, NULL)
        ON CONFLICT(user_id) DO UPDATE SET secret = excluded.secret, enabled = 0, last_step = 0, created_at = excluded.created_at, enabled_at = NULL`)
        .run(userId, encrypted, now);
      return user.username;
    }).immediate();
    return { secret, uri: totpUri(secret, username) };
  }
  /**
   * Confirms enrollment with a current TOTP code. Revokes all existing sessions of the user
   * (including documentation sessions and pending logins) and returns a new app session plus
   * recovery codes that are shown once.
   */
  function confirmMfaSetup(userId: string, code: string, now = Date.now()) {
    throttle(`mfa-setup:${userId}`, now);
    const outcome = db.transaction(() => {
      const row = mfaRow(userId);
      if (!identity(userId)) return { error: new AuthError(401, "loginRequired") };
      if (!row || row.enabled) return { error: new AuthError(409, row ? "mfaAlreadyEnabled" : "mfaSetupExpired") };
      if (row.created_at <= now - mfaSetupSeconds * 1000) return { error: new AuthError(409, "mfaSetupExpired") };
      const step = verifyTotp(decryptTotpSecret(row.secret, userId), code, 0, now);
      if (step === null) return { error: new AuthError(400, "mfaInvalidCode") };
      db.prepare("UPDATE auth_mfa SET enabled = 1, last_step = ?, enabled_at = ? WHERE user_id = ?").run(step, now, userId);
      const recoveryCodes = replaceRecoveryCodes(userId);
      db.prepare("DELETE FROM auth_sessions WHERE user_id = ?").run(userId);
      db.prepare("DELETE FROM auth_mfa_pending WHERE user_id = ?").run(userId);
      db.prepare("DELETE FROM auth_attempts WHERE bucket = ?").run(`user:mfa-setup:${userId}`);
      return { result: { recoveryCodes, token: newSession(userId, "app", sessionSeconds), maxAge: sessionSeconds } };
    }).immediate();
    if ("error" in outcome) throw outcome.error;
    return outcome.result;
  }
  async function requireFactor(userId: string, input: ReauthInput & { code: string }, change: () => void) {
    const now = input.now ?? Date.now();
    const passwordHash = await reauthenticate(userId, input);
    throttle(`mfa:${userId}`, now);
    const outcome = db.transaction(() => {
      try { assertReauthBound(userId, input, passwordHash); } catch (error) { return error; }
      if (!mfaEnabled(userId)) return new AuthError(409, "mfaNotEnabled");
      let factor: "totp" | "recovery" | null;
      try { factor = consumeSecondFactor(userId, input.code, now); }
      catch (error) { return error; }
      if (!factor) return new AuthError(400, "mfaInvalidCode");
      db.prepare("DELETE FROM auth_attempts WHERE bucket = ?").run(`user:mfa:${userId}`);
      change();
      return null;
    }).immediate();
    if (outcome) throw outcome;
  }
  /** Disables TOTP after password (or recent sign-in for passwordless accounts) plus a valid TOTP/recovery code. */
  async function disableMfa(userId: string, input: ReauthInput & { code: string }) {
    await requireFactor(userId, input, () => {
      db.prepare("DELETE FROM auth_mfa WHERE user_id = ?").run(userId);
      db.prepare("DELETE FROM auth_mfa_recovery_codes WHERE user_id = ?").run(userId);
      db.prepare("DELETE FROM auth_mfa_pending WHERE user_id = ?").run(userId);
    });
  }
  async function regenerateRecoveryCodes(userId: string, input: ReauthInput & { code: string }): Promise<string[]> {
    let codes: string[] = [];
    await requireFactor(userId, input, () => { codes = replaceRecoveryCodes(userId); });
    return codes;
  }
  /** Administrator reset for a locked-out user: removes TOTP and recovery codes and signs the user out. */
  function resetMfa(actor: string, userId: string) {
    db.transaction(() => {
      if (!identity(actor)?.permissions.includes("users.manage")) throw new AuthError(403, "forbidden");
      if (actor === userId) throw new AuthError(409, "ownAccount");
      if (!userRow(userId)) throw new AuthError(404, "userMissing");
      db.prepare("DELETE FROM auth_mfa WHERE user_id = ?").run(userId);
      db.prepare("DELETE FROM auth_mfa_recovery_codes WHERE user_id = ?").run(userId);
      db.prepare("DELETE FROM auth_mfa_pending WHERE user_id = ?").run(userId);
      db.prepare("DELETE FROM auth_sessions WHERE user_id = ?").run(userId);
    }).immediate();
  }
  /** Creates an active account without a usable password (for SSO provisioning). */
  function createPasswordlessUser(username: string, roleId = "viewer"): AuthUser {
    const name = usernameSchema.parse(username);
    return db.transaction(() => {
      requireRole(roleId);
      if (db.prepare("SELECT id FROM auth_users WHERE username = ?").get(name)) throw new AuthError(409, "usernameTaken");
      const id = randomUUID();
      db.prepare(`INSERT INTO auth_users (id, username, role_id, active, password_hash, must_change_password, must_change_username)
        VALUES (?, ?, ?, 1, ?, 0, 0)`).run(id, name, roleId, passwordlessHash);
      return publicUser(userRow(id)!);
    }).immediate();
  }
  /**
   * Sets the first password of a passwordless (SSO-provisioned) account. Requires a consumed
   * "password-set" re-authentication proof (proofUserId) and the current session token; both are
   * re-checked in the write transaction. Revokes all sessions/API keys and returns a new session.
   */
  async function setInitialPassword(userId: string, input: ReauthInput & { password: string }): Promise<string> {
    passwordSchema.parse(input.password);
    validatePassword(input.password);
    const row = userRow(userId);
    if (!row?.active) throw new AuthError(401, "loginRequired");
    if (row.password_hash !== passwordlessHash) throw new AuthError(409, "accountChanged");
    await reauthenticate(userId, { ...input, password: undefined });
    const hash = await hashPassword(input.password);
    return db.transaction(() => {
      assertReauthBound(userId, input, passwordlessHash);
      validatePassword(input.password);
      db.prepare("UPDATE auth_users SET password_hash = ?, must_change_password = 0 WHERE id = ?").run(hash, userId);
      invalidate(userId);
      return newSession(userId);
    }).immediate();
  }
  async function changeCredentials(id: string, username: string, oldPassword: string, password: string) {
    username = usernameSchema.parse(username);
    passwordSchema.parse(password);
    validatePassword(password);
    const row = userRow(id);
    throttle(`credentials:${id}`, Date.now());
    if (!row || !await verifyPassword(oldPassword, row.password_hash)) throw new AuthError(401, "invalidLogin");
    if (row.must_change_username && username === "admin") throw new AuthError(400, "usernameUnchanged");
    if (password === oldPassword) throw new AuthError(400, "passwordUnchanged");
    const hash = await hashPassword(password);
    db.transaction(() => {
      const current = userRow(id);
      if (!current?.active || current.password_hash !== row.password_hash) throw new AuthError(409, "accountChanged");
      validatePassword(password);
      const existing = db.prepare("SELECT id FROM auth_users WHERE username = ? AND id <> ?").get(username, id);
      if (existing) throw new AuthError(409, "usernameTaken");
      db.prepare("UPDATE auth_users SET username = ?, password_hash = ?, must_change_password = 0, must_change_username = 0 WHERE id = ?").run(username, hash, id);
      invalidate(id);
    }).immediate();
    return newSession(id);
  }
  async function saveUser(actor: string, id: string | undefined, raw: unknown) {
    const input = userSchema.parse(raw);
    if (!id && !input.password) throw new AuthError(400, "passwordRequired");
    if (input.password) validatePassword(input.password);
    const hash = input.password ? await hashPassword(input.password) : undefined;
    db.transaction(() => {
      if (!identity(actor)?.permissions.includes("users.manage")) throw new AuthError(403, "forbidden");
      if (input.password) validatePassword(input.password);
      requireRole(input.roleId);
      if (id && !userRow(id)) throw new AuthError(404, "userMissing");
      if (actor === id && (!input.active || input.roleId !== "superadmin" || hash)) throw new AuthError(409, "ownAccount");
      if (id) ensureSuperadmin(id, input.active, input.roleId);
      const existing = db.prepare("SELECT id FROM auth_users WHERE username = ?").get(input.username) as { id: string } | undefined;
      if (existing && existing.id !== id) throw new AuthError(409, "usernameTaken");
      if (id) {
        db.prepare("UPDATE auth_users SET username = ?, role_id = ?, active = ? WHERE id = ?").run(input.username, input.roleId, Number(input.active), id);
        if (hash) db.prepare("UPDATE auth_users SET password_hash = ?, must_change_password = 1 WHERE id = ?").run(hash, id);
        invalidate(id);
      } else {
        db.prepare("INSERT INTO auth_users VALUES (?, ?, ?, ?, ?, 1, 0)").run(randomUUID(), input.username, input.roleId, Number(input.active), hash);
      }
    }).immediate();
  }
  function deleteUser(actor: string, id: string) {
    db.transaction(() => {
      if (!identity(actor)?.permissions.includes("users.manage")) throw new AuthError(403, "forbidden");
      if (actor === id) throw new AuthError(409, "ownAccount");
      if (!userRow(id)) throw new AuthError(404, "userMissing");
      ensureSuperadmin(id, false, "");
      db.prepare("DELETE FROM auth_users WHERE id = ?").run(id);
    }).immediate();
  }
  function saveRole(actor: string, id: string | undefined, raw: unknown) {
    const input = roleSchema.parse(raw);
    db.transaction(() => {
      if (!identity(actor)?.permissions.includes("users.manage")) throw new AuthError(403, "forbidden");
      if (id && builtInRoles.some((role) => role.id === id)) throw new AuthError(400, "builtInRole");
      if (id && !roles().some((role) => role.id === id)) throw new AuthError(404, "roleMissing");
      if (roles().some((role) => role.id !== id && role.name.toLowerCase() === input.name.toLowerCase())) throw new AuthError(409, "roleNameTaken");
      db.prepare("INSERT INTO auth_roles VALUES (?, ?, ?) ON CONFLICT(id) DO UPDATE SET name = excluded.name, permissions = excluded.permissions")
        .run(id ?? randomUUID(), input.name, JSON.stringify(withRequiredReadPermissions(input.permissions)));
      // Role changes take effect immediately; revoke tokens as well.
      if (id) for (const row of db.prepare("SELECT id FROM auth_users WHERE role_id = ?").all(id) as { id: string }[]) invalidate(row.id);
    }).immediate();
  }
  function deleteRole(actor: string, id: string) {
    db.transaction(() => {
      if (!identity(actor)?.permissions.includes("users.manage")) throw new AuthError(403, "forbidden");
      if (builtInRoles.some((role) => role.id === id)) throw new AuthError(400, "builtInRole");
      if (db.prepare("SELECT id FROM auth_users WHERE role_id = ?").get(id)) throw new AuthError(409, "roleInUse");
      if (!db.prepare("DELETE FROM auth_roles WHERE id = ?").run(id).changes) throw new AuthError(404, "roleMissing");
    }).immediate();
  }
  function apiIdentity(token: string): Identity | null {
    const row = db.prepare("SELECT user_id FROM auth_api_keys WHERE hash = ?").get(digest(token)) as { user_id: string } | undefined;
    const user = row ? identity(row.user_id) : null;
    return user && !user.mustChangePassword && !user.mustChangeUsername && user.permissions.includes("api.use") ? user : null;
  }
  function requireApiUser(userId: string) {
    const user = identity(userId);
    if (!user || user.mustChangePassword || user.mustChangeUsername || !user.permissions.includes("api.use")) throw new AuthError(409, "apiUserNotReady");
  }
  function createApiKey(actor: string, userId: string, name: string): string {
    return db.transaction(() => {
      if (!identity(actor)?.permissions.includes("users.manage")) throw new AuthError(403, "forbidden");
      requireApiUser(userId);
      const count = db.prepare("SELECT COUNT(*) AS count FROM auth_api_keys WHERE user_id = ?").get(userId) as { count: number };
      if (count.count >= 10) throw new AuthError(409, "keyLimit");
      const token = `pcc_${randomBytes(32).toString("base64url")}`;
      db.prepare("INSERT INTO auth_api_keys VALUES (?, ?, ?, ?, ?)").run(randomUUID(), digest(token), userId, name, Date.now());
      return token;
    }).immediate();
  }
  function regenerateApiKey(actor: string, id: string): string {
    return db.transaction(() => {
      if (!identity(actor)?.permissions.includes("users.manage")) throw new AuthError(403, "forbidden");
      const key = db.prepare("SELECT user_id FROM auth_api_keys WHERE id = ?").get(id) as { user_id: string } | undefined;
      if (!key) throw new AuthError(404, "keyMissing");
      requireApiUser(key.user_id);
      const token = `pcc_${randomBytes(32).toString("base64url")}`;
      db.prepare("UPDATE auth_api_keys SET hash = ?, created_at = ? WHERE id = ?").run(digest(token), Date.now(), id);
      db.prepare("DELETE FROM auth_sessions WHERE user_id = ? AND scope = 'docs'").run(key.user_id);
      return token;
    }).immediate();
  }
  function revokeApiKey(actor: string, id: string) {
    if (!identity(actor)?.permissions.includes("users.manage")) throw new AuthError(403, "forbidden");
    db.transaction(() => {
      const key = db.prepare("SELECT user_id FROM auth_api_keys WHERE id = ?").get(id) as { user_id: string } | undefined;
      if (!key) throw new AuthError(404, "keyMissing");
      db.prepare("DELETE FROM auth_api_keys WHERE id = ?").run(id);
      db.prepare("DELETE FROM auth_sessions WHERE user_id = ? AND scope = 'docs'").run(key.user_id);
    }).immediate();
  }
  function overview() {
    const enabled = new Set((db.prepare("SELECT user_id FROM auth_mfa WHERE enabled = 1").all() as { user_id: string }[]).map((row) => row.user_id));
    const users = (db.prepare("SELECT * FROM auth_users ORDER BY username").all() as UserRow[])
      .map((row): ManagedUser => ({ ...publicUser(row), mfaEnabled: enabled.has(row.id) }));
    const keys = (db.prepare("SELECT id, user_id, name, created_at FROM auth_api_keys ORDER BY created_at DESC").all() as TokenRow[])
      .map((row): ApiKeyView => ({ id: row.id, userId: row.user_id, name: row.name, createdAt: row.created_at }));
    return { users, roles: roles(), keys, passwordPolicy: passwordPolicy() };
  }
  function clearSessions() {
    db.exec(`DELETE FROM auth_sessions; DELETE FROM auth_attempts; DELETE FROM auth_mfa_pending;
      DELETE FROM auth_mfa_recovery_codes WHERE user_id IN (SELECT user_id FROM auth_mfa WHERE enabled = 0);
      DELETE FROM auth_mfa WHERE enabled = 0;`);
    // Short-lived challenge tables of other sign-in methods; older backups may not contain them.
    const tables = new Set((db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as { name: string }[]).map((row) => row.name));
    for (const table of ["auth_passkey_challenges", "auth_passkey_proofs", "auth_oidc_transactions", "auth_oidc_attempts"]) {
      if (tables.has(table)) db.exec(`DELETE FROM ${table}`);
    }
  }
  return { initialize, login, session, identity, newSession, changeCredentials, saveUser, deleteUser,
    saveRole, deleteRole, apiIdentity, createApiKey, regenerateApiKey, revokeApiKey, overview, passwordPolicy, savePasswordPolicy,
    completeFirstFactor, mfaPending, verifyMfaLogin, mfaStatus, beginMfaSetup, confirmMfaSetup, disableMfa,
    regenerateRecoveryCodes, resetMfa, reauthenticate, setInitialPassword, verifyUserPassword, hasPassword, createPasswordlessUser,
    cancelMfaLogin: (token: string) => { if (token) db.prepare("DELETE FROM auth_mfa_pending WHERE hash = ?").run(digest(token)); },
    logout: (token: string) => { db.prepare("DELETE FROM auth_sessions WHERE hash = ?").run(digest(token)); },
    backup: (destination: string) => db.backup(destination),
    clearSessions,
    close: () => db.close(),
  };
}

const globalAuth = globalThis as typeof globalThis & { __pccAuthStore?: ReturnType<typeof createAuthStore> };
const authDatabasePath = path.join(process.cwd(), "data", "auth.db");

export function getAuthStore() {
  if (!globalAuth.__pccAuthStore) {
    mkdirSync(path.dirname(authDatabasePath), { recursive: true });
    globalAuth.__pccAuthStore = createAuthStore(authDatabasePath);
  }
  return globalAuth.__pccAuthStore;
}

export async function exportAuthDatabase(): Promise<Buffer> {
  const file = `${authDatabasePath}.${randomUUID()}.backup`;
  try {
    const store = getAuthStore();
    await store.initialize();
    await store.backup(file);
    return await readFile(file);
  } finally {
    await rm(file, { force: true });
  }
}

export async function verifyAuthDatabase(data: Buffer): Promise<void> {
  const file = `${authDatabasePath}.${randomUUID()}.verify`;
  await writeFile(file, data, { mode: 0o600 });
  try {
    const database = new Database(file, { readonly: true, fileMustExist: true });
    try {
      const integrity = database.pragma("integrity_check") as { integrity_check: string }[];
      if (integrity.length !== 1 || integrity[0].integrity_check !== "ok") {
        throw new Error("Backup authentication database is corrupt.");
      }
      const tables = new Set((database.prepare(
        "SELECT name FROM sqlite_master WHERE type = 'table'"
      ).all() as { name: string }[]).map((table) => table.name));
      for (const table of ["auth_users", "auth_roles", "auth_sessions", "auth_api_keys", "auth_meta"]) {
        if (!tables.has(table)) throw new Error("Backup authentication database is incomplete.");
      }
      if (!database.prepare("SELECT id FROM auth_meta WHERE id = 1").get()) {
        throw new Error("Backup authentication database is not initialized.");
      }
    } finally {
      database.close();
    }
  } finally {
    await rm(file, { force: true });
  }
}

export async function restoreAuthDatabase(data: Buffer): Promise<void> {
  const tempFile = `${authDatabasePath}.${randomUUID()}.restore`;
  await writeFile(tempFile, data, { mode: 0o600 });
  const prepared = createAuthStore(tempFile);
  try {
    await prepared.initialize();
    prepared.clearSessions();
  } finally {
    await prepared.close();
  }
  await rm(`${tempFile}-shm`, { force: true });
  await rm(`${tempFile}-wal`, { force: true });
  const current = globalAuth.__pccAuthStore;
  if (current) await current.close();
  await rm(`${authDatabasePath}-shm`, { force: true });
  await rm(`${authDatabasePath}-wal`, { force: true });
  await rm(authDatabasePath, { force: true });
  await rename(tempFile, authDatabasePath);
  const restored = createAuthStore(authDatabasePath);
  await restored.initialize();
  globalAuth.__pccAuthStore = restored;
}
