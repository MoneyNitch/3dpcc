import Database from "better-sqlite3";
import { createHash, randomBytes } from "node:crypto";
import path from "node:path";

const hash = (value: string) => createHash("sha256").update(value).digest("hex");
const token = () => randomBytes(32).toString("base64url");
export const passkeyDatabasePath = path.join(process.cwd(), "data", "auth.db");

export interface PasskeyRecord {
  id: string;
  userId: string;
  publicKey: Buffer;
  counter: number;
  transports: string[];
  name: string;
  createdAt: number;
  deviceType: string;
  backedUp: boolean;
}

export function createPasskeyStore(file = passkeyDatabasePath) {
  const db = new Database(file, { fileMustExist: true });
  db.pragma("foreign_keys = ON");
  db.pragma("busy_timeout = 5000");
  db.exec(`
    CREATE TABLE IF NOT EXISTS auth_passkey_users (
      user_id TEXT PRIMARY KEY REFERENCES auth_users(id) ON DELETE CASCADE,
      handle TEXT NOT NULL UNIQUE
    );
    CREATE TABLE IF NOT EXISTS auth_passkeys (
      id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES auth_users(id) ON DELETE CASCADE,
      public_key BLOB NOT NULL, counter INTEGER NOT NULL, transports TEXT NOT NULL,
      name TEXT NOT NULL, created_at INTEGER NOT NULL, device_type TEXT NOT NULL, backed_up INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS auth_passkey_challenges (
      hash TEXT PRIMARY KEY, kind TEXT NOT NULL, challenge TEXT NOT NULL,
      user_id TEXT REFERENCES auth_users(id) ON DELETE CASCADE, session_hash TEXT,
      expires_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS auth_passkey_proofs (
      hash TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES auth_users(id) ON DELETE CASCADE,
      credential_id TEXT NOT NULL REFERENCES auth_passkeys(id) ON DELETE CASCADE, expires_at INTEGER NOT NULL
    );
  `);
  type Row = { id: string; user_id: string; public_key: Buffer; counter: number; transports: string;
    name: string; created_at: number; device_type: string; backed_up: number };
  const decode = (row: Row): PasskeyRecord => ({
    id: row.id, userId: row.user_id, publicKey: row.public_key, counter: row.counter,
    transports: JSON.parse(row.transports), name: row.name, createdAt: row.created_at,
    deviceType: row.device_type, backedUp: Boolean(row.backed_up),
  });
  function userHandle(userId: string) {
    db.prepare("INSERT OR IGNORE INTO auth_passkey_users VALUES (?, ?)").run(userId, token());
    const row = db.prepare("SELECT handle FROM auth_passkey_users WHERE user_id = ?").get(userId) as { handle: string };
    return row.handle;
  }
  function existingUserHandle(userId: string) {
    const row = db.prepare("SELECT handle FROM auth_passkey_users WHERE user_id = ?").get(userId) as { handle: string } | undefined;
    return row?.handle;
  }
  function list(userId: string) {
    return (db.prepare("SELECT * FROM auth_passkeys WHERE user_id = ? ORDER BY created_at").all(userId) as Row[]).map(decode);
  }
  function find(id: string) {
    const row = db.prepare("SELECT * FROM auth_passkeys WHERE id = ?").get(id) as Row | undefined;
    return row ? decode(row) : undefined;
  }
  function sessionValid(userId: string, session: string, now = Date.now()) {
    return Boolean(db.prepare(`SELECT s.hash FROM auth_sessions s JOIN auth_users u ON u.id = s.user_id
      WHERE s.hash = ? AND s.user_id = ? AND s.scope = 'app' AND s.expires_at > ?
      AND u.active = 1 AND u.must_change_password = 0 AND u.must_change_username = 0`).get(hash(session), userId, now));
  }
  function add(record: PasskeyRecord, session: string) {
    return db.transaction(() => {
      if (!sessionValid(record.userId, session)) return false;
      const { count } = db.prepare("SELECT COUNT(*) AS count FROM auth_passkeys WHERE user_id = ?").get(record.userId) as { count: number };
      if (count >= 20 || find(record.id)) return false;
      db.prepare("INSERT INTO auth_passkeys VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)")
        .run(record.id, record.userId, record.publicKey, record.counter, JSON.stringify(record.transports),
          record.name, record.createdAt, record.deviceType, Number(record.backedUp));
      return true;
    }).immediate();
  }
  function remove(userId: string, id: string, session: string) {
    return db.transaction(() => sessionValid(userId, session) &&
      db.prepare("DELETE FROM auth_passkeys WHERE user_id = ? AND id = ?").run(userId, id).changes === 1).immediate();
  }
  function throttle(now = Date.now()) {
    return db.transaction(() => {
      const bucket = "passkey:global";
      db.prepare("DELETE FROM auth_attempts WHERE bucket = ? AND expires_at <= ?").run(bucket, now);
      const row = db.prepare("SELECT count FROM auth_attempts WHERE bucket = ?").get(bucket) as { count: number } | undefined;
      if (row && row.count >= 200) return false;
      db.prepare("INSERT INTO auth_attempts VALUES (?, 1, ?) ON CONFLICT(bucket) DO UPDATE SET count = count + 1")
        .run(bucket, now + 60_000);
      return true;
    }).immediate();
  }
  function issueChallenge(kind: "register" | "login", challenge: string, userId?: string, session?: string, now = Date.now()) {
    const secret = token();
    db.transaction(() => {
      db.prepare("DELETE FROM auth_passkey_challenges WHERE expires_at <= ?").run(now);
      db.prepare("INSERT INTO auth_passkey_challenges VALUES (?, ?, ?, ?, ?, ?)")
        .run(hash(secret), kind, challenge, userId ?? null, session ? hash(session) : null, now + 120_000);
    }).immediate();
    return secret;
  }
  function consumeChallenge(secret: string, kind: "register" | "login", userId?: string, session?: string, now = Date.now()) {
    return db.transaction(() => {
      const row = db.prepare("DELETE FROM auth_passkey_challenges WHERE hash = ? RETURNING *").get(hash(secret)) as
        { kind: string; challenge: string; user_id: string | null; session_hash: string | null; expires_at: number } | undefined;
      if (!row || row.kind !== kind || row.expires_at <= now ||
          row.user_id !== (userId ?? null) || row.session_hash !== (session ? hash(session) : null)) return null;
      return row.challenge;
    }).immediate();
  }
  function finishAuthentication(record: PasskeyRecord, newCounter: number, backedUp: boolean, now = Date.now()) {
    return db.transaction(() => {
      if (!Number.isSafeInteger(newCounter) || newCounter < 0 ||
          ((newCounter > 0 || record.counter > 0) && newCounter <= record.counter)) return null;
      const row = db.prepare(`SELECT p.user_id FROM auth_passkeys p JOIN auth_users u ON u.id = p.user_id
        WHERE p.id = ? AND p.user_id = ? AND p.public_key = ? AND p.counter = ? AND u.active = 1`)
        .get(record.id, record.userId, record.publicKey, record.counter) as { user_id: string } | undefined;
      if (!row) return null;
      db.prepare("UPDATE auth_passkeys SET counter = ?, backed_up = ? WHERE id = ?").run(newCounter, Number(backedUp), record.id);
      db.prepare("DELETE FROM auth_passkey_proofs WHERE expires_at <= ?").run(now);
      const secret = token();
      db.prepare("INSERT INTO auth_passkey_proofs VALUES (?, ?, ?, ?)").run(hash(secret), row.user_id, record.id, now + 120_000);
      return secret;
    }).immediate();
  }
  function consumeProof(secret: string, now = Date.now()) {
    return db.transaction(() => {
      const row = db.prepare("DELETE FROM auth_passkey_proofs WHERE hash = ? RETURNING user_id, credential_id, expires_at")
        .get(hash(secret)) as { user_id: string; credential_id: string; expires_at: number } | undefined;
      if (!row || row.expires_at <= now) return null;
      const user = db.prepare(`SELECT u.id FROM auth_users u JOIN auth_passkeys p ON p.user_id = u.id
        WHERE u.id = ? AND u.active = 1 AND p.id = ?`).get(row.user_id, row.credential_id);
      return user ? row.user_id : null;
    }).immediate();
  }
  return { userHandle, existingUserHandle, list, find, add, remove, throttle, issueChallenge, consumeChallenge, finishAuthentication, consumeProof,
    close: () => db.close() };
}
