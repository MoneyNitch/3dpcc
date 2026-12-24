import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { test } from "node:test";
import Database from "better-sqlite3";
import { AuthError, createAuthStore, mfaPendingSeconds, passwordlessHash } from "./store";
import { decryptTotpSecret, encryptTotpSecret, generateTotpCode, mfaKey } from "./mfa";

const password = "a-long-test-password";
const authSecret = "s".repeat(40);
const env = (values: Record<string, string>) => values as NodeJS.ProcessEnv;
const errorCode = (code: string) => (error: unknown) => error instanceof AuthError && error.code === code;
type Store = ReturnType<typeof createAuthStore>;

async function withSecret<T>(secret: string | undefined, work: () => Promise<T> | T): Promise<T> {
  const previous = process.env.AUTH_SECRET;
  if (secret === undefined) delete process.env.AUTH_SECRET; else process.env.AUTH_SECRET = secret;
  try { return await work(); } finally {
    if (previous === undefined) delete process.env.AUTH_SECRET; else process.env.AUTH_SECRET = previous;
  }
}
async function owner(store: Store) {
  await store.initialize();
  const initial = await store.login("admin", "admin");
  assert.equal(initial.status, "authenticated");
  if (initial.status !== "authenticated") throw new Error("unreachable");
  const token = await store.changeCredentials(initial.user.id, "owner", "admin", password);
  return { id: initial.user.id, token };
}
async function enroll(store: Store, userId: string, now: number) {
  const { secret } = await store.beginMfaSetup(userId, { password, now });
  const confirmed = store.confirmMfaSetup(userId, generateTotpCode(secret, now), now);
  return { secret, ...confirmed };
}

test("AUTH_SECRET is validated fail-closed and binds TOTP secrets to the user", async () => {
  assert.throws(() => mfaKey(env({})), errorCode("mfaSecretMissing"));
  assert.throws(() => mfaKey(env({ AUTH_SECRET: "short" })), errorCode("mfaSecretInvalid"));
  const key = mfaKey(env({ AUTH_SECRET: authSecret }));
  const encrypted = encryptTotpSecret("JBSWY3DPEHPK3PXP", "user-a", key);
  assert.ok(!encrypted.includes("JBSWY3DPEHPK3PXP"));
  assert.equal(decryptTotpSecret(encrypted, "user-a", key), "JBSWY3DPEHPK3PXP");
  assert.throws(() => decryptTotpSecret(encrypted, "user-b", key), errorCode("mfaSecretInvalid"));
  assert.throws(() => decryptTotpSecret(encrypted, "user-a", mfaKey(env({ AUTH_SECRET: "t".repeat(40) }))), errorCode("mfaSecretInvalid"));
});

test("TOTP enrollment, pending login, replay protection, recovery codes, limits and reset", () => withSecret(authSecret, async () => {
  const store = createAuthStore(":memory:");
  try {
    const admin = await owner(store);
    const start = Date.now();
    await assert.rejects(store.beginMfaSetup(admin.id, { password: "wrong", now: start }), errorCode("invalidPassword"));
    const docs = store.newSession(admin.id, "docs");
    const { secret, token, recoveryCodes } = await enroll(store, admin.id, start);
    assert.equal(recoveryCodes.length, 10);
    assert.equal(store.session(admin.token), null, "existing sessions are revoked after enabling 2FA");
    assert.equal(store.session(docs, Date.now(), "docs"), null);
    assert.equal(store.session(token)?.id, admin.id);
    assert.equal(store.overview().users.find((user) => user.id === admin.id)?.mfaEnabled, true);
    assert.ok(!JSON.stringify(store.overview()).includes(secret));

    const pending = await store.login("owner", password, start, true);
    assert.equal(pending.status, "mfaRequired");
    if (pending.status !== "mfaRequired") return;
    assert.equal(store.session(pending.pendingToken), null, "a pending token grants no app access");
    // The enrollment code's time step is already used.
    assert.throws(() => store.verifyMfaLogin(pending.pendingToken, generateTotpCode(secret, start), start), errorCode("mfaInvalidCode"));
    const later = start + 30_000;
    const done = store.verifyMfaLogin(pending.pendingToken, generateTotpCode(secret, later), later);
    assert.equal(done.user.id, admin.id);
    assert.equal(done.maxAge, 30 * 24 * 60 * 60);
    assert.equal(store.session(done.token)?.id, admin.id);
    assert.throws(() => store.verifyMfaLogin(pending.pendingToken, generateTotpCode(secret, later), later), errorCode("mfaExpired"), "pending tokens are single-use");
    const replay = await store.completeFirstFactor(admin.id, { method: "passkey", now: later });
    assert.equal(replay.status, "mfaRequired");
    if (replay.status !== "mfaRequired") return;
    assert.throws(() => store.verifyMfaLogin(replay.pendingToken, generateTotpCode(secret, later), later), errorCode("mfaInvalidCode"));
    const recovered = store.verifyMfaLogin(replay.pendingToken, recoveryCodes[0].toLowerCase(), later);
    assert.equal(recovered.factor, "recovery");
    assert.equal(recovered.recoveryCodesRemaining, 9);
    const again = await store.completeFirstFactor(admin.id, { method: "oidc", now: later });
    if (again.status !== "mfaRequired") throw new Error("OIDC must use the same second factor");
    assert.throws(() => store.verifyMfaLogin(again.pendingToken, recoveryCodes[0], later), errorCode("mfaInvalidCode"), "recovery codes are single-use");
    for (let index = 1; index < 5; index++) {
      assert.throws(() => store.verifyMfaLogin(again.pendingToken, "000000", later), (error: unknown) => error instanceof AuthError);
    }
    assert.throws(() => store.verifyMfaLogin(again.pendingToken, recoveryCodes[1], later), errorCode("mfaExpired"), "pending login is burned after five failures");
    const expiring = await store.completeFirstFactor(admin.id, { now: later });
    if (expiring.status !== "mfaRequired") throw new Error("expected pending login");
    const expired = later + (mfaPendingSeconds + 1) * 1000;
    assert.throws(() => store.verifyMfaLogin(expiring.pendingToken, generateTotpCode(secret, expired), expired), errorCode("mfaExpired"));

    let limited = false;
    for (let index = 0; index < 12 && !limited; index++) {
      const attempt = await store.completeFirstFactor(admin.id, { now: later });
      if (attempt.status !== "mfaRequired") throw new Error("expected pending login");
      try { store.verifyMfaLogin(attempt.pendingToken, "000000", later); } catch (error) { limited = errorCode("rateLimited")(error); }
    }
    assert.ok(limited, "per-user 2FA attempts are rate-limited across pending logins");
    store.clearSessions();

    await store.saveUser(admin.id, undefined, { username: "helper", roleId: "superadmin", active: true, password });
    const helperId = store.overview().users.find((user) => user.username === "helper")!.id;
    assert.throws(() => store.resetMfa(admin.id, admin.id), errorCode("ownAccount"));
    const regenerated = await store.regenerateRecoveryCodes(admin.id, { password, code: recoveryCodes[2] });
    assert.equal(regenerated.length, 10);
    assert.equal(store.mfaStatus(admin.id).recoveryCodesRemaining, 10);
    await assert.rejects(store.disableMfa(admin.id, { password, code: recoveryCodes[3] }), errorCode("mfaInvalidCode"), "old codes are invalid after regeneration");
    await assert.rejects(store.disableMfa(admin.id, { password: "wrong", code: regenerated[0] }), errorCode("invalidPassword"));
    const helperLogin = await store.login("helper", password);
    if (helperLogin.status !== "authenticated") throw new Error("helper has no 2FA");
    store.resetMfa(helperId, admin.id);
    assert.equal(store.session(token), null, "admin reset signs the user out");
    assert.equal(store.mfaStatus(admin.id).enabled, false);
    assert.equal((await store.login("owner", password)).status, "authenticated");
  } finally { store.close(); }
}));

test("passwordless accounts need a matching purpose-bound proof and keep 2FA for every sign-in", () => withSecret(authSecret, async () => {
  const store = createAuthStore(":memory:");
  try {
    await owner(store);
    const sso = store.createPasswordlessUser("SSO.User");
    assert.equal(store.hasPassword(sso.id), false);
    assert.equal(await store.verifyUserPassword(sso.id, passwordlessHash), false);
    await assert.rejects(store.login("sso.user", passwordlessHash), errorCode("invalidLogin"));
    await assert.rejects(store.beginMfaSetup(sso.id, {}), errorCode("reauthRequired"));
    const sessionToken = store.newSession(sso.id);
    await assert.rejects(store.beginMfaSetup(sso.id, { proofUserId: "someone-else", sessionToken }), errorCode("reauthRequired"));
    await assert.rejects(store.beginMfaSetup(sso.id, { proofUserId: sso.id }), errorCode("reauthRequired"), "proofs are bound to a session");
    await assert.rejects(store.beginMfaSetup(sso.id, { proofUserId: sso.id, sessionToken: store.newSession(sso.id, "docs") }), errorCode("loginRequired"));
    const now = Date.now();
    const { secret } = await store.beginMfaSetup(sso.id, { proofUserId: sso.id, sessionToken, now });
    const { token } = store.confirmMfaSetup(sso.id, generateTotpCode(secret, now), now);
    assert.equal((await store.completeFirstFactor(sso.id, { method: "oidc" })).status, "mfaRequired");
    await assert.rejects(store.setInitialPassword(sso.id, { proofUserId: sso.id, sessionToken, password }), errorCode("loginRequired"), "revoked session cannot use a proof");
    const passwordToken = await store.setInitialPassword(sso.id, { proofUserId: sso.id, sessionToken: token, password });
    assert.equal(store.session(token), null);
    assert.equal(store.session(passwordToken)?.id, sso.id);
    assert.equal(store.hasPassword(sso.id), true);
    await assert.rejects(store.setInitialPassword(sso.id, { proofUserId: sso.id, sessionToken: passwordToken, password: password + "x" }), errorCode("accountChanged"));
    assert.equal((await store.login("sso.user", password)).status, "mfaRequired", "the new password still requires 2FA");
  } finally { store.close(); }
}));

test("auth.db backups keep TOTP usable with the same AUTH_SECRET and fail closed otherwise", async () => {
  const directory = mkdtempSync(path.join(tmpdir(), "pcc-mfa-backup-"));
  try {
    const now = Date.now();
    const { secret, recoveryCodes } = await withSecret(authSecret, async () => {
      const store = createAuthStore(path.join(directory, "auth.db"));
      try {
        const admin = await owner(store);
        const enrolled = await enroll(store, admin.id, now);
        await store.backup(path.join(directory, "backup.db"));
        return enrolled;
      } finally { store.close(); }
    });
    const later = now + 60_000;
    await withSecret(authSecret, async () => {
      const restored = createAuthStore(path.join(directory, "backup.db"));
      try {
        restored.clearSessions();
        const pending = await restored.login("owner", password);
        if (pending.status !== "mfaRequired") throw new Error("2FA must survive restore");
        assert.equal(restored.verifyMfaLogin(pending.pendingToken, generateTotpCode(secret, later), later).factor, "totp");
      } finally { restored.close(); }
    });
    for (const wrong of [undefined, "w".repeat(40)]) {
      await withSecret(wrong, async () => {
        const restored = createAuthStore(path.join(directory, "backup.db"));
        try {
          const pending = await restored.login("owner", password);
          if (pending.status !== "mfaRequired") throw new Error("2FA must never be skipped");
          assert.throws(() => restored.verifyMfaLogin(pending.pendingToken, generateTotpCode(secret, later + 30_000), later + 30_000),
            errorCode(wrong ? "mfaSecretInvalid" : "mfaSecretMissing"));
          assert.equal(restored.verifyMfaLogin(pending.pendingToken, recoveryCodes[wrong ? 1 : 0], later).factor, "recovery");
        } finally { restored.close(); }
      });
    }
  } finally { rmSync(directory, { recursive: true, force: true }); }
});

test("session schema migration is safe for concurrently starting processes", async () => {
  const directory = mkdtempSync(path.join(tmpdir(), "pcc-mfa-migrate-"));
  const file = path.join(directory, "auth.db");
  try {
    const legacy = new Database(file);
    legacy.exec(`CREATE TABLE auth_users (id TEXT PRIMARY KEY, username TEXT NOT NULL UNIQUE, role_id TEXT NOT NULL,
      active INTEGER NOT NULL, password_hash TEXT NOT NULL, must_change_password INTEGER NOT NULL, must_change_username INTEGER NOT NULL);
      CREATE TABLE auth_sessions (hash TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES auth_users(id) ON DELETE CASCADE,
      expires_at INTEGER NOT NULL, scope TEXT NOT NULL);`);
    legacy.close();
    const requireModule = createRequire(import.meta.url);
    const script = `import { createAuthStore } from ${JSON.stringify(new URL("./store.ts", import.meta.url).href)};
      const store = createAuthStore(${JSON.stringify(file)}); await store.initialize(); store.close(); console.log("ok");`;
    const runs = Array.from({ length: 4 }, () => new Promise<{ code: number | null; output: string }>((resolve) => {
      const child = spawn(process.execPath, ["--import", pathToFileURL(requireModule.resolve("tsx")).href, "--input-type=module", "--eval", script],
        { env: { ...process.env, TSX_TSCONFIG_PATH: path.resolve("tsconfig.json") } });
      let output = "";
      child.stdout.on("data", (chunk) => { output += chunk; });
      child.stderr.on("data", (chunk) => { output += chunk; });
      child.on("close", (code) => resolve({ code, output }));
    }));
    for (const run of await Promise.all(runs)) assert.equal(run.code, 0, run.output);
    const migrated = new Database(file, { readonly: true });
    try {
      const columns = (migrated.prepare("PRAGMA table_info(auth_sessions)").all() as { name: string }[]).map((column) => column.name);
      assert.deepEqual(columns.filter((name) => name === "created_at"), ["created_at"]);
    } finally { migrated.close(); }
  } finally { rmSync(directory, { recursive: true, force: true }); }
});

test("routes keep pending 2FA logins out of the app until the second factor succeeds", () => {
  const directory = mkdtempSync(path.join(tmpdir(), "pcc-mfa-routes-"));
  const requireModule = createRequire(import.meta.url);
  const moduleUrl = (relative: string) => JSON.stringify(new URL(relative, import.meta.url).href);
  const script = `
    import assert from "node:assert/strict";
    import { NextRequest } from ${JSON.stringify(pathToFileURL(requireModule.resolve("next/server")).href)};
    import * as auth from ${moduleUrl("../../app/api/auth/route.ts")};
    import * as mfa from ${moduleUrl("../../app/api/auth/mfa/route.ts")};
    import * as prints from ${moduleUrl("../../app/api/prints/route.ts")};
    import { generateTotpCode } from ${moduleUrl("./mfa.ts")};
    const password = ${JSON.stringify(password)};
    function request(url, body, cookie = "") {
      return new NextRequest("http://localhost" + url, { method: body ? "POST" : "GET",
        headers: { Origin: "http://localhost", ...(cookie ? { Cookie: cookie } : {}), ...(body ? { "Content-Type": "application/json" } : {}) },
        ...(body ? { body: JSON.stringify(body) } : {}) });
    }
    const cookies = (response) => Object.fromEntries(response.headers.getSetCookie().map((value) => value.split(";")[0].split("=")));
    const header = (jar) => Object.entries(jar).filter(([, value]) => value).map(([name, value]) => name + "=" + value).join("; ");
    let jar = cookies(await auth.POST(request("/api/auth", { action: "login", username: "admin", password: "admin" })));
    jar = cookies(await auth.POST(request("/api/auth", { action: "change", username: "owner", oldPassword: "admin", password }, header(jar))));
    const setup = await mfa.POST(request("/api/auth/mfa", { action: "setup", password }, header(jar)));
    assert.equal(setup.status, 200);
    const { secret, qr } = await setup.json();
    assert.match(qr, /^data:image\\/png;base64,/);
    const now = Date.now();
    const confirm = await mfa.POST(request("/api/auth/mfa", { action: "confirm", code: generateTotpCode(secret, now) }, header(jar)));
    assert.equal(confirm.status, 200);
    assert.equal((await prints.GET(request("/api/prints", undefined, header(jar)))).status, 401, "old session revoked");
    jar = { ...jar, ...cookies(confirm) };
    assert.equal((await prints.GET(request("/api/prints", undefined, header(jar)))).status, 200);
    const login = await auth.POST(request("/api/auth", { action: "login", username: "owner", password }));
    const body = await login.json();
    assert.equal(body.mfaRequired, true);
    assert.equal(body.redirect, "/login/mfa");
    const pending = cookies(login);
    assert.equal(pending["pcc-session"], "");
    assert.ok(pending["pcc-mfa"]);
    assert.equal((await prints.GET(request("/api/prints", undefined, "pcc-session=" + pending["pcc-mfa"] + "; pcc-mfa=" + pending["pcc-mfa"]))).status, 401);
    assert.equal((await mfa.GET(request("/api/auth/mfa", undefined, header(pending)))).status, 401);
    const wrong = await auth.POST(request("/api/auth", { action: "mfaVerify", code: "000000" }, header(pending)));
    assert.equal(wrong.status, 401);
    const verified = await auth.POST(request("/api/auth", { action: "mfaVerify", code: generateTotpCode(secret, now + 30_000) }, header(pending)));
    assert.equal(verified.status, 200, JSON.stringify(await verified.clone().json()));
    const session = cookies(verified);
    assert.equal(session["pcc-mfa"], "");
    assert.equal((await prints.GET(request("/api/prints", undefined, "pcc-session=" + session["pcc-session"]))).status, 200);
    console.log("MFA route integration verified");
  `;
  try {
    const result = spawnSync(process.execPath, [
      "--import", pathToFileURL(requireModule.resolve("tsx")).href, "--input-type=module", "--eval", script,
    ], {
      cwd: directory, env: { ...process.env, AUTH_ENABLED: "true", AUTH_ORIGIN: "", AUTH_COOKIE_SECURE: "false", AUTH_SECRET: authSecret,
        TSX_TSCONFIG_PATH: path.resolve("tsconfig.json") },
      encoding: "utf8", timeout: 60_000,
    });
    assert.equal(result.status, 0, `${result.error?.message ?? ""}\n${result.stdout}\n${result.stderr}`);
    assert.ok(result.stdout.includes("MFA route integration verified"));
  } finally { rmSync(directory, { recursive: true, force: true }); }
});
