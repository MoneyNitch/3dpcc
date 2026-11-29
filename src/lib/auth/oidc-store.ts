import Database from "better-sqlite3";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { passwordlessHash, verifyPassword } from "./store";

const digest = (value: string) => createHash("sha256").update(value).digest("hex");
const random = () => randomBytes(32).toString("base64url");
const lifetime = 10 * 60 * 1000;
const proofLifetime = 2 * 60 * 1000;

export const oidcReauthPurposes = [
  "mfa-enroll", "mfa-disable", "mfa-recovery", "passkey-register", "passkey-delete", "password-set",
] as const;
export type OidcReauthPurpose = typeof oidcReauthPurposes[number];
export function isOidcReauthPurpose(value: string): value is OidcReauthPurpose {
  return (oidcReauthPurposes as readonly string[]).includes(value);
}

export interface OidcTransaction {
  state: string;
  browser: string;
  nonce: string;
  verifier: string;
  issuer: string;
  userId?: string;
  sessionHash?: string;
  purpose?: OidcReauthPurpose;
  startedAt: number;
}

export function requireFreshOidcAuthTime(authTime: unknown, startedAt: number, now = Date.now()): void {
  if (!Number.isSafeInteger(authTime) || now > startedAt + lifetime ||
      (authTime as number) < Math.max(Math.floor(startedAt / 1000) - 30, Math.floor(now / 1000) - 120) ||
      (authTime as number) > Math.floor(now / 1000) + 30) throw new Error("OIDC authentication is not fresh.");
}

export function createOidcStore(file: string) {
  const db = new Database(file, { fileMustExist: true });
  db.pragma("foreign_keys = ON");
  db.pragma("busy_timeout = 5000");
  db.exec(`
    CREATE TABLE IF NOT EXISTS auth_oidc_links (
      issuer TEXT NOT NULL, subject TEXT NOT NULL,
      user_id TEXT NOT NULL REFERENCES auth_users(id) ON DELETE CASCADE,
      PRIMARY KEY (issuer, subject)
    );
    CREATE TABLE IF NOT EXISTS auth_oidc_transactions (
      state_hash TEXT PRIMARY KEY, browser_hash TEXT NOT NULL,
      nonce TEXT NOT NULL, verifier TEXT NOT NULL, issuer TEXT NOT NULL,
      user_id TEXT, session_hash TEXT, expires_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS auth_oidc_attempts (
      user_id TEXT PRIMARY KEY, count INTEGER NOT NULL, expires_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS auth_oidc_provisioned (
      user_id TEXT PRIMARY KEY REFERENCES auth_users(id) ON DELETE CASCADE
    );
  `);
  db.transaction(() => {
    const columns = new Set((db.pragma("table_info(auth_oidc_transactions)") as { name: string }[]).map((row) => row.name));
    if (!columns.has("kind")) db.exec("ALTER TABLE auth_oidc_transactions ADD COLUMN kind TEXT NOT NULL DEFAULT 'flow'");
    if (!columns.has("purpose")) db.exec("ALTER TABLE auth_oidc_transactions ADD COLUMN purpose TEXT");
  }).immediate();
  function validSession(userId: string, sessionHash: string): boolean {
    return !!db.prepare(`SELECT 1 FROM auth_sessions s JOIN auth_users u ON u.id = s.user_id
      WHERE s.hash = ? AND s.user_id = ? AND s.scope = 'app' AND s.expires_at > ?
      AND u.active = 1 AND u.must_change_password = 0 AND u.must_change_username = 0`).get(sessionHash, userId, Date.now());
  }
  function eligible(userId: string): boolean {
    return !!db.prepare(`SELECT 1 FROM auth_oidc_provisioned p JOIN auth_users u ON u.id = p.user_id
      WHERE p.user_id = ? AND u.active = 1 AND u.password_hash = ?`).get(userId, passwordlessHash);
  }
  async function reauthenticate(userId: string, sessionToken: string, password: string): Promise<string> {
    const sessionHash = digest(sessionToken);
    const row = db.transaction(() => {
      if (!validSession(userId, sessionHash)) throw new Error("Invalid session.");
      const now = Date.now();
      db.prepare("DELETE FROM auth_oidc_attempts WHERE expires_at <= ?").run(now);
      const attempt = db.prepare("SELECT count FROM auth_oidc_attempts WHERE user_id = ?").get(userId) as { count: number } | undefined;
      if (attempt && attempt.count >= 10) throw new Error("Too many attempts.");
      db.prepare(`INSERT INTO auth_oidc_attempts VALUES (?, 1, ?)
        ON CONFLICT(user_id) DO UPDATE SET count = count + 1`).run(userId, now + 15 * 60_000);
      return db.prepare("SELECT password_hash FROM auth_users WHERE id = ?").get(userId) as { password_hash: string };
    }).immediate();
    const valid = await verifyPassword(password, row.password_hash);
    db.transaction(() => {
      const current = db.prepare("SELECT password_hash FROM auth_users WHERE id = ?").get(userId) as { password_hash: string } | undefined;
      if (!valid || !validSession(userId, sessionHash) || current?.password_hash !== row.password_hash) throw new Error("Invalid credentials.");
      db.prepare("DELETE FROM auth_oidc_attempts WHERE user_id = ?").run(userId);
    }).immediate();
    return sessionHash;
  }
  function begin(issuer: string, userId?: string, sessionHash?: string, purpose?: OidcReauthPurpose): OidcTransaction {
    const startedAt = Date.now();
    const transaction = { state: random(), browser: random(), nonce: random(), verifier: random(), issuer, userId, sessionHash, purpose, startedAt };
    db.transaction(() => {
      if (userId && (!sessionHash || !validSession(userId, sessionHash))) throw new Error("Invalid session.");
      if (purpose && (!isOidcReauthPurpose(purpose) || !userId || !eligible(userId) ||
        !db.prepare("SELECT 1 FROM auth_oidc_links WHERE user_id = ? AND issuer = ?").get(userId, issuer))) {
        throw new Error("OIDC reauthentication not available.");
      }
      db.prepare("DELETE FROM auth_oidc_transactions WHERE expires_at <= ?").run(Date.now());
      db.prepare(`INSERT INTO auth_oidc_transactions
        (state_hash, browser_hash, nonce, verifier, issuer, user_id, session_hash, expires_at, kind, purpose)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'flow', ?)`).run(
        digest(transaction.state), digest(transaction.browser), transaction.nonce, transaction.verifier, issuer,
        userId ?? null, sessionHash ?? null, startedAt + lifetime, purpose ?? null,
      );
    }).immediate();
    return transaction;
  }
  function consume(state: string, browser: string): OidcTransaction {
    return db.transaction(() => {
      const row = db.prepare(`SELECT * FROM auth_oidc_transactions
        WHERE state_hash = ? AND browser_hash = ? AND kind = 'flow' AND expires_at > ?`).get(digest(state), digest(browser), Date.now()) as
        { nonce: string; verifier: string; issuer: string; user_id: string | null; session_hash: string | null;
          purpose: OidcReauthPurpose | null; expires_at: number } | undefined;
      if (!row) throw new Error("Invalid transaction.");
      db.prepare("DELETE FROM auth_oidc_transactions WHERE state_hash = ?").run(digest(state));
      return { state, browser, nonce: row.nonce, verifier: row.verifier, issuer: row.issuer,
        userId: row.user_id ?? undefined, sessionHash: row.session_hash ?? undefined,
        purpose: row.purpose ?? undefined, startedAt: row.expires_at - lifetime };
    }).immediate();
  }
  async function resolve(issuer: string, subject: string, transaction: OidcTransaction, autoProvision: boolean): Promise<string> {
    if (issuer !== transaction.issuer || !/^[\x20-\x7e]{1,255}$/.test(subject)) throw new Error("Invalid identity.");
    return db.transaction(() => {
      const link = db.prepare("SELECT user_id FROM auth_oidc_links WHERE issuer = ? AND subject = ?").get(issuer, subject) as { user_id: string } | undefined;
      if (transaction.userId) {
        if (transaction.purpose) throw new Error("Reauthentication cannot create links.");
        if (!transaction.sessionHash || !validSession(transaction.userId, transaction.sessionHash)) throw new Error("Invalid session.");
        if (link && link.user_id !== transaction.userId) throw new Error("Identity already linked.");
        if (!link) db.prepare("INSERT INTO auth_oidc_links VALUES (?, ?, ?)").run(issuer, subject, transaction.userId);
        return transaction.userId;
      }
      if (link) {
        const user = db.prepare("SELECT active FROM auth_users WHERE id = ?").get(link.user_id) as { active: number } | undefined;
        if (!user?.active) throw new Error("Inactive user.");
        return link.user_id;
      }
      if (!autoProvision) throw new Error("Identity not linked.");
      const userId = randomUUID();
      const username = `oidc_${randomBytes(16).toString("hex")}`;
      db.prepare(`INSERT INTO auth_users
        (id, username, role_id, active, password_hash, must_change_password, must_change_username)
        VALUES (?, ?, 'viewer', 1, ?, 0, 0)`).run(userId, username, passwordlessHash);
      db.prepare("INSERT INTO auth_oidc_links VALUES (?, ?, ?)").run(issuer, subject, userId);
      db.prepare("INSERT INTO auth_oidc_provisioned VALUES (?)").run(userId);
      return userId;
    }).immediate();
  }
  function issueProof(transaction: OidcTransaction, issuer: string, subject: string, authTime: unknown): string {
    requireFreshOidcAuthTime(authTime, transaction.startedAt);
    if (issuer !== transaction.issuer || !transaction.userId || !transaction.sessionHash ||
        !transaction.purpose || !isOidcReauthPurpose(transaction.purpose)) throw new Error("Invalid reauthentication.");
    const token = random();
    db.transaction(() => {
      if (!validSession(transaction.userId!, transaction.sessionHash!) || !eligible(transaction.userId!) ||
          !db.prepare("SELECT 1 FROM auth_oidc_links WHERE issuer = ? AND subject = ? AND user_id = ?")
            .get(issuer, subject, transaction.userId)) throw new Error("Invalid reauthentication.");
      // Share the transient challenge table so restore clears proofs too; nonce stores the verified subject for proofs.
      db.prepare(`INSERT INTO auth_oidc_transactions
        (state_hash, browser_hash, nonce, verifier, issuer, user_id, session_hash, expires_at, kind, purpose)
        VALUES (?, ?, ?, '', ?, ?, ?, ?, 'proof', ?)`).run(
        digest(token), transaction.sessionHash, subject, issuer, transaction.userId, transaction.sessionHash,
        Date.now() + proofLifetime, transaction.purpose,
      );
    }).immediate();
    return token;
  }
  function consumeProof(token: string, userId: string, sessionToken: string, purpose: OidcReauthPurpose, issuer: string): void {
    if (!/^[\w-]{43}$/.test(token) || !isOidcReauthPurpose(purpose)) throw new Error("Invalid proof.");
    const sessionHash = digest(sessionToken);
    db.transaction(() => {
      if (!validSession(userId, sessionHash) || !eligible(userId)) throw new Error("Invalid session.");
      const result = db.prepare(`DELETE FROM auth_oidc_transactions WHERE state_hash = ? AND kind = 'proof'
        AND user_id = ? AND session_hash = ? AND purpose = ? AND issuer = ? AND expires_at > ?
        AND EXISTS (SELECT 1 FROM auth_oidc_links l WHERE l.issuer = auth_oidc_transactions.issuer
          AND l.subject = auth_oidc_transactions.nonce AND l.user_id = auth_oidc_transactions.user_id)`)
        .run(digest(token), userId, sessionHash, purpose, issuer, Date.now());
      if (!result.changes) throw new Error("Invalid proof.");
    }).immediate();
  }
  return { begin, consume, resolve, reauthenticate, issueProof, consumeProof, close: () => db.close() };
}
