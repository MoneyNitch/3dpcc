import assert from "node:assert/strict";
import { test } from "node:test";
import { createHash, randomUUID } from "node:crypto";
import { mkdirSync, rmSync } from "node:fs";
import path from "node:path";
import Database from "better-sqlite3";
import { authorizePasskeyChange } from "./passkeyReauth";
import { isAuthError } from "./authError";
import { createOidcStore } from "./oidc-store";
import { createPasskeyStore } from "./passkeyStore";

function failure(code: string) {
  return (error: unknown) => isAuthError(error) && error.code === code;
}

test("passkey management requires a valid password when the account has one", async () => {
  let oidcCalls = 0;
  const checks = {
    hasPassword: () => true,
    verifyPassword: async (_user: string, value: string) => value === "correct",
    consumeOidcProof: async () => { oidcCalls++; return "user"; },
    currentUserId: async () => "user",
  };
  await assert.rejects(authorizePasskeyChange("user", undefined, "passkey-register", checks), failure("invalidLogin"));
  await assert.rejects(authorizePasskeyChange("user", "bad", "passkey-delete", checks), failure("invalidLogin"));
  await authorizePasskeyChange("user", "correct", "passkey-register", checks);
  assert.equal(oidcCalls, 0);
});

test("passwordless management accepts only the matching one-use OIDC proof and session", async () => {
  let proof: string | null = "passkey-register";
  const checks = {
    hasPassword: () => false,
    verifyPassword: async () => { throw new Error("password must not be used"); },
    consumeOidcProof: async (purpose: string) => {
      if (proof !== purpose) throw new Error("invalid proof");
      proof = null;
      return "user";
    },
    currentUserId: async () => "user",
  };
  await assert.rejects(authorizePasskeyChange("user", undefined, "passkey-delete", checks), failure("reauthRequired"));
  await authorizePasskeyChange("user", undefined, "passkey-register", checks);
  await assert.rejects(authorizePasskeyChange("user", undefined, "passkey-register", checks), failure("reauthRequired"));
  proof = "passkey-delete";
  await authorizePasskeyChange("user", undefined, "passkey-delete", checks);
  proof = "passkey-register";
  await assert.rejects(authorizePasskeyChange("other", undefined, "passkey-register", checks), failure("reauthRequired"));
});

test("revoked session or changed password status rejects an in-flight reauthentication", async () => {
  let hasPassword = false;
  const checks = {
    hasPassword: () => hasPassword,
    verifyPassword: async () => false,
    consumeOidcProof: async () => "user",
    currentUserId: async (): Promise<string | undefined> => undefined,
  };
  await assert.rejects(authorizePasskeyChange("user", undefined, "passkey-register", checks), failure("loginRequired"));
  checks.currentUserId = async () => { hasPassword = true; return "user"; };
  await assert.rejects(authorizePasskeyChange("user", undefined, "passkey-register", checks), failure("loginRequired"));
});

test("OIDC proof authorizes only its passkey action and original session", async () => {
  mkdirSync("data", { recursive: true });
  const file = path.resolve("data", `passkey-oidc-test-${randomUUID()}.db`);
  const base = new Database(file);
  base.exec(`CREATE TABLE auth_users (id TEXT PRIMARY KEY, active INTEGER, must_change_password INTEGER,
      must_change_username INTEGER, password_hash TEXT);
    CREATE TABLE auth_sessions (hash TEXT PRIMARY KEY, user_id TEXT, scope TEXT, expires_at INTEGER);
    CREATE TABLE auth_attempts (bucket TEXT PRIMARY KEY, count INTEGER, expires_at INTEGER);
    INSERT INTO auth_users VALUES ('user', 1, 0, 0, '!');`);
  const session = "original-session";
  const sessionHash = createHash("sha256").update(session).digest("hex");
  base.prepare("INSERT INTO auth_sessions VALUES (?, 'user', 'app', ?)").run(sessionHash, Date.now() + 60_000);
  const oidc = createOidcStore(file);
  const passkeys = createPasskeyStore(file);
  try {
    const issuer = "https://id.example";
    base.prepare("INSERT INTO auth_oidc_links VALUES (?, 'subject', 'user')").run(issuer);
    base.prepare("INSERT INTO auth_oidc_provisioned VALUES ('user')").run();
    const tx = oidc.begin(issuer, "user", sessionHash, "passkey-register");
    const consumed = oidc.consume(tx.state, tx.browser);
    const token = oidc.issueProof(consumed, issuer, "subject", Math.floor(Date.now() / 1000));
    const checks = {
      hasPassword: () => false,
      verifyPassword: async () => false,
      consumeOidcProof: async (purpose: "passkey-register" | "passkey-delete") => {
        oidc.consumeProof(token, "user", session, purpose, issuer);
        return "user";
      },
      currentUserId: async () => "user",
    };
    await assert.rejects(authorizePasskeyChange("user", undefined, "passkey-delete", checks), failure("reauthRequired"));
    assert.throws(() => oidc.consumeProof(token, "user", "another-session", "passkey-register", issuer));
    assert.equal(await authorizePasskeyChange("user", undefined, "passkey-register", checks), "oidc");
    await assert.rejects(authorizePasskeyChange("user", undefined, "passkey-register", checks), failure("reauthRequired"));
    const challenge = passkeys.issueChallenge("register", "challenge", "user", session);
    assert.equal(passkeys.consumeChallenge(challenge, "register", "user", "another-session"), null);
    assert.equal(passkeys.consumeChallenge(challenge, "register", "user", session), null);
  } finally {
    passkeys.close(); oidc.close(); base.close();
    for (const suffix of ["", "-wal", "-shm"]) rmSync(file + suffix, { force: true });
  }
});
