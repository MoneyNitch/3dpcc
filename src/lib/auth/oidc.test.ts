import assert from "node:assert/strict";
import { randomUUID, createHash } from "node:crypto";
import { rmSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import Database from "better-sqlite3";
import { createAuthStore } from "./store";
import { createOidcStore, requireFreshOidcAuthTime } from "./oidc-store";
import { oidcSettings, requireOidcOrigin } from "./oidc-config";
import { logOidcFailure } from "./oidc-logging";
import { oidcProofCookie } from "./oidc-reauth";

const issuer = "https://id.example/";
const password = "a-long-test-password";

async function fixture() {
  const file = path.join(process.cwd(), `oidc-test-${randomUUID()}.db`);
  const auth = createAuthStore(file);
  await auth.initialize();
  const initial = await auth.login("admin", "admin");
  assert.equal(initial.status, "authenticated");
  const token = await auth.changeCredentials(initial.user.id, "owner", "admin", password);
  const oidc = createOidcStore(file);
  return { file, auth, oidc, userId: initial.user.id, token,
    close() {
      oidc.close(); auth.close();
      for (const suffix of ["", "-wal", "-shm"]) rmSync(file + suffix, { force: true });
    } };
}

test("configuration requires an explicit fixed origin and exact secure issuer", () => {
  const env = { OIDC_ENABLED: "true", OIDC_ORIGIN: "https://app.example", OIDC_ISSUER: issuer,
    OIDC_CLIENT_ID: "client", OIDC_CLIENT_SECRET: "secret" };
  assert.equal(oidcSettings(env)?.autoProvision, false);
  assert.equal(oidcSettings({ ...env, OIDC_ISSUER: "https://id.example" })?.issuer, "https://id.example");
  assert.equal(oidcSettings({}), null);
  assert.throws(() => oidcSettings({ ...env, OIDC_ORIGIN: "https://app.example/path" }));
  assert.throws(() => oidcSettings({ ...env, OIDC_ISSUER: "http://id.example/" }));
  assert.throws(() => oidcSettings({ ...env, OIDC_AUTO_PROVISION: "yes" }));
  requireOidcOrigin(new Request("https://internal/", { method: "POST", headers: { origin: env.OIDC_ORIGIN } }), env.OIDC_ORIGIN);
  assert.throws(() => requireOidcOrigin(new Request("https://internal/", { method: "POST", headers: { origin: "https://evil.example" } }), env.OIDC_ORIGIN));
});

test("transactions are browser-bound and atomically consumed", async () => {
  const f = await fixture();
  try {
    const tx = f.oidc.begin(issuer);
    assert.throws(() => f.oidc.consume(tx.state, "wrong-browser"));
    assert.deepEqual(f.oidc.consume(tx.state, tx.browser), tx);
    const second = createOidcStore(f.file);
    try { assert.throws(() => second.consume(tx.state, tx.browser)); }
    finally { second.close(); }
    const expired = f.oidc.begin(issuer);
    const db = new Database(f.file);
    try { db.prepare("UPDATE auth_oidc_transactions SET expires_at = 0").run(); }
    finally { db.close(); }
    assert.throws(() => f.oidc.consume(expired.state, expired.browser));
  } finally { f.close(); }
});

test("identity links are included in the auth database backup", async () => {
  const f = await fixture();
  const backup = `${f.file}.backup`;
  try {
    const sessionHash = await f.oidc.reauthenticate(f.userId, f.token, password);
    const tx = f.oidc.begin(issuer, f.userId, sessionHash);
    await f.oidc.resolve(issuer, "backup-subject", tx, false);
    const provisioned = await f.oidc.resolve(issuer, "provisioned-subject", f.oidc.begin(issuer), true);
    await f.auth.backup(backup);
    const db = new Database(backup, { readonly: true });
    try {
      assert.deepEqual(db.prepare("SELECT issuer, subject, user_id FROM auth_oidc_links WHERE subject = ?").get("backup-subject"),
        { issuer, subject: "backup-subject", user_id: f.userId });
      assert.ok(db.prepare("SELECT 1 FROM auth_oidc_provisioned WHERE user_id = ?").get(provisioned));
    } finally { db.close(); }
    const pending = f.oidc.begin(issuer);
    f.auth.clearSessions();
    assert.throws(() => f.oidc.consume(pending.state, pending.browser));
    assert.equal(await f.oidc.resolve(issuer, "backup-subject", f.oidc.begin(issuer), false), f.userId);
  } finally {
    for (const suffix of ["", "-wal", "-shm"]) rmSync(backup + suffix, { force: true });
    f.close();
  }
});

test("explicit links require fresh password and the original active session", async () => {
  const f = await fixture();
  try {
    await assert.rejects(f.oidc.reauthenticate(f.userId, f.token, "bad-password"));
    const sessionHash = await f.oidc.reauthenticate(f.userId, f.token, password);
    assert.equal(sessionHash, createHash("sha256").update(f.token).digest("hex"));
    const tx = f.oidc.begin(issuer, f.userId, sessionHash);
    assert.equal(await f.oidc.resolve(issuer, "subject", tx, false), f.userId);
    assert.equal(await f.oidc.resolve(issuer, "subject", f.oidc.begin(issuer), false), f.userId);
    await assert.rejects(f.oidc.resolve("https://other.example/", "subject", tx, false));
    await assert.rejects(f.oidc.resolve(issuer, "Subject", f.oidc.begin(issuer), false));
    await f.auth.saveUser(f.userId, undefined, { username: "other", password, roleId: "viewer", active: true });
    const other = f.auth.overview().users.find((user) => user.username === "other")!;
    const otherToken = await f.auth.changeCredentials(other.id, "other", password, "another-long-password");
    const otherHash = createHash("sha256").update(otherToken).digest("hex");
    const conflicting = f.oidc.begin(issuer, other.id, otherHash);
    await assert.rejects(f.oidc.resolve(issuer, "subject", conflicting, false), /already linked/);
    f.auth.logout(f.token);
    await assert.rejects(f.oidc.resolve(issuer, "second", tx, false));
  } finally { f.close(); }
});

test("autoprovision creates a distinct passwordless viewer and respects disabled accounts", async () => {
  const f = await fixture();
  try {
    const tx = f.oidc.begin(issuer);
    await assert.rejects(f.oidc.resolve(issuer, "owner", tx, false));
    const userId = await f.oidc.resolve(issuer, "owner", tx, true);
    assert.notEqual(userId, f.userId);
    const anotherIssuer = "https://another.example/";
    const otherId = await f.oidc.resolve(anotherIssuer, "owner", f.oidc.begin(anotherIssuer), true);
    assert.notEqual(otherId, userId);
    const user = f.auth.identity(userId)!;
    assert.equal(user.roleId, "viewer");
    assert.equal(f.auth.hasPassword(userId), false);
    const db = new Database(f.file);
    try { db.prepare("UPDATE auth_users SET active = 0 WHERE id = ?").run(userId); }
    finally { db.close(); }
    await assert.rejects(f.oidc.resolve(issuer, "owner", f.oidc.begin(issuer), true));
  } finally { f.close(); }
});

test("fresh reauthentication proof is tied to provisioned account, session, identity, issuer and purpose", async () => {
  const f = await fixture();
  try {
    const userId = await f.oidc.resolve(issuer, "reauth-subject", f.oidc.begin(issuer), true);
    const result = await f.auth.completeFirstFactor(userId, { method: "oidc" });
    assert.equal(result.status, "authenticated");
    const token = result.token;
    const sessionHash = createHash("sha256").update(token).digest("hex");
    const ownerHash = createHash("sha256").update(f.token).digest("hex");
    assert.throws(() => f.oidc.begin(issuer, f.userId, ownerHash, "password-set"));
    const privileged = f.auth.createPasswordlessUser("privileged", "superadmin");
    const privilegedToken = f.auth.newSession(privileged.id);
    const db = new Database(f.file);
    try { db.prepare("INSERT INTO auth_oidc_links VALUES (?, ?, ?)").run(issuer, "privileged", privileged.id); }
    finally { db.close(); }
    assert.throws(() => f.oidc.begin(issuer, privileged.id, createHash("sha256").update(privilegedToken).digest("hex"), "password-set"));
    const started = f.oidc.begin(issuer, userId, sessionHash, "passkey-register");
    const tx = f.oidc.consume(started.state, started.browser);
    const authTime = Math.floor(Date.now() / 1000);
    assert.throws(() => f.oidc.issueProof(tx, issuer, "unknown-subject", authTime));
    assert.throws(() => f.oidc.issueProof(tx, "https://other.example/", "reauth-subject", authTime));
    assert.throws(() => f.oidc.issueProof(tx, issuer, "reauth-subject", authTime - 300));
    assert.throws(() => f.oidc.issueProof(tx, issuer, "reauth-subject", undefined));
    const proof = f.oidc.issueProof(tx, issuer, "reauth-subject", authTime);
    assert.throws(() => f.oidc.consumeProof(proof, userId, token, "passkey-delete", issuer));
    assert.throws(() => f.oidc.consumeProof(proof, userId, f.token, "passkey-register", issuer));
    assert.throws(() => f.oidc.consumeProof(proof, userId, token, "passkey-register", "https://other.example/"));
    f.oidc.consumeProof(proof, userId, token, "passkey-register", issuer);
    const another = createOidcStore(f.file);
    try { assert.throws(() => another.consumeProof(proof, userId, token, "passkey-register", issuer)); }
    finally { another.close(); }
  } finally { f.close(); }
});

test("proofs expire and are revoked when session, link, password or account status changes", async () => {
  const f = await fixture();
  try {
    const userId = await f.oidc.resolve(issuer, "subject", f.oidc.begin(issuer), true);
    const result = await f.auth.completeFirstFactor(userId, { method: "oidc" });
    assert.equal(result.status, "authenticated");
    const token = result.token;
    const hash = createHash("sha256").update(token).digest("hex");
    const proof = () => {
      const tx = f.oidc.begin(issuer, userId, hash, "mfa-enroll");
      const consumed = f.oidc.consume(tx.state, tx.browser);
      return f.oidc.issueProof(consumed, issuer, "subject", Math.floor(Date.now() / 1000));
    };
    const db = new Database(f.file);
    try {
      const expired = proof();
      db.prepare("UPDATE auth_oidc_transactions SET expires_at = 0 WHERE kind = 'proof'").run();
      assert.throws(() => f.oidc.consumeProof(expired, userId, token, "mfa-enroll", issuer));
      const inactive = proof();
      db.prepare("UPDATE auth_users SET active = 0 WHERE id = ?").run(userId);
      assert.throws(() => f.oidc.consumeProof(inactive, userId, token, "mfa-enroll", issuer));
      db.prepare("UPDATE auth_users SET active = 1, password_hash = 'changed' WHERE id = ?").run(userId);
      assert.throws(() => f.oidc.consumeProof(inactive, userId, token, "mfa-enroll", issuer));
      db.prepare("UPDATE auth_users SET password_hash = '!' WHERE id = ?").run(userId);
      db.prepare("DELETE FROM auth_oidc_links WHERE user_id = ?").run(userId);
      assert.throws(() => f.oidc.consumeProof(inactive, userId, token, "mfa-enroll", issuer));
      db.prepare("INSERT INTO auth_oidc_links VALUES (?, ?, ?)").run(issuer, "subject", userId);
      const revoked = proof();
      f.auth.logout(token);
      assert.throws(() => f.oidc.consumeProof(revoked, userId, token, "mfa-enroll", issuer));
      f.auth.clearSessions();
      assert.equal((db.prepare("SELECT COUNT(*) AS count FROM auth_oidc_transactions WHERE kind = 'proof'").get() as { count: number }).count, 0);
    } finally { db.close(); }
  } finally { f.close(); }
});

test("fresh auth time, secure proof cookie and error logging do not expose secrets", () => {
  const now = 1_700_000_000_000;
  requireFreshOidcAuthTime(now / 1000, now, now);
  assert.throws(() => requireFreshOidcAuthTime(now / 1000 - 31, now, now));
  assert.throws(() => requireFreshOidcAuthTime(now / 1000 + 31, now, now));
  assert.throws(() => requireFreshOidcAuthTime(now / 1000, now, now + 121_000));
  assert.throws(() => requireFreshOidcAuthTime("1700000000", now, now));
  const cookie = oidcProofCookie("https://app.example", "proof", 120);
  assert.match(cookie, /^__Host-pcc-oidc-proof=/);
  assert.match(cookie, /Path=\/; HttpOnly; SameSite=Strict; Max-Age=120; Secure/);
  const entries: unknown[][] = [];
  const original = console.error;
  try { console.error = (...args) => { entries.push(args); }; logOidcFailure("exchange", new Error("secret-code-token")); }
  finally { console.error = original; }
  assert.equal(entries.length, 1);
  assert.doesNotMatch(JSON.stringify(entries), /secret-code-token/);
  assert.match(JSON.stringify(entries), /exchange/);
});
