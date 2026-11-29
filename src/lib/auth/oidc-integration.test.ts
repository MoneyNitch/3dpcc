import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { test } from "node:test";

test("OIDC and passkey first factors require local MFA before issuing an application session", () => {
  const directory = mkdtempSync(path.join(tmpdir(), "pcc-oidc-mfa-"));
  const requireModule = createRequire(import.meta.url);
  const moduleUrl = (file: string) => JSON.stringify(new URL(file, import.meta.url).href);
  const script = `
    import assert from "node:assert/strict";
    import { getAuthStore } from ${moduleUrl("./store.ts")};
    import { generateTotpCode } from ${moduleUrl("./mfa.ts")};
    import { finishOidcFirstFactor } from ${moduleUrl("./oidc-integration.ts")};
    import { createPasskeyStore } from ${moduleUrl("./passkeyStore.ts")};
    import { POST } from ${moduleUrl("../../app/api/auth/route.ts")};
    const store = getAuthStore();
    const initial = await store.login("admin", "admin");
    assert.equal(initial.status, "authenticated");
    const password = "a-long-test-password";
    const token = await store.changeCredentials(initial.user.id, "owner", "admin", password);
    const user = store.session(token);
    const setup = await store.beginMfaSetup(user.id, { password });
    const enabled = store.confirmMfaSetup(user.id, generateTotpCode(setup.secret));
    const response = await finishOidcFirstFactor(new Request("https://app.example/api/auth/oidc/callback"), user.id);
    assert.equal(response.status, 303);
    assert.equal(response.headers.get("location"), "https://app.example/login/mfa");
    const cookies = response.headers.getSetCookie();
    assert.ok(cookies.some((value) => value.startsWith("pcc-session=;") && value.includes("Max-Age=0")));
    const pending = cookies.find((value) => value.startsWith("pcc-mfa=")).split(";")[0].split("=")[1];
    assert.equal(store.session(pending), null);
    assert.equal(store.mfaPending(pending).userId, user.id);
    const login = store.verifyMfaLogin(pending, enabled.recoveryCodes[0]);
    assert.equal(store.session(login.token).id, user.id);
    assert.equal(store.mfaPending(pending), null);
    const passkeys = createPasskeyStore();
    const key = { id: "credential", userId: user.id, publicKey: Buffer.from([1, 2]), counter: 1,
      transports: [], name: "test", createdAt: Date.now(), deviceType: "singleDevice", backedUp: false };
    assert.equal(passkeys.add(key, login.token), true);
    const proof = passkeys.finishAuthentication(key, 2, false);
    passkeys.close();
    const passkeyRequest = () => new Request("https://app.example/api/auth", {
      method: "POST", headers: { origin: "https://app.example", "Content-Type": "application/json",
        cookie: "pcc-passkey-proof=" + proof }, body: JSON.stringify({ action: "passkeyLogin" }),
    });
    const passkeyResponse = await POST(passkeyRequest());
    assert.equal(passkeyResponse.status, 200);
    assert.equal((await passkeyResponse.json()).redirect, "/login/mfa");
    const passkeyCookies = passkeyResponse.headers.getSetCookie();
    assert.ok(passkeyCookies.some((value) => value.startsWith("pcc-session=;") && value.includes("Max-Age=0")));
    const passkeyPending = passkeyCookies.find((value) => value.startsWith("pcc-mfa=")).split(";")[0].split("=")[1];
    assert.equal(store.session(passkeyPending), null);
    assert.equal(store.mfaPending(passkeyPending).method, "passkey");
    assert.equal((await POST(passkeyRequest())).status, 401);
    assert.equal(store.session(store.verifyMfaLogin(passkeyPending, enabled.recoveryCodes[1]).token).id, user.id);
    console.log("OIDC and passkey MFA verified");
  `;
  try {
    const result = spawnSync(process.execPath, [
      "--import", pathToFileURL(requireModule.resolve("tsx")).href, "--input-type=module", "--eval", script,
    ], {
      cwd: directory,
      env: {
        ...process.env, TSX_TSCONFIG_PATH: path.resolve("tsconfig.json"), AUTH_SECRET: "test-secret-with-at-least-thirty-two-characters",
        AUTH_COOKIE_SECURE: "true", OIDC_ENABLED: "true", OIDC_ORIGIN: "https://app.example",
        OIDC_ISSUER: "https://identity.example", OIDC_CLIENT_ID: "test", OIDC_CLIENT_SECRET: "test",
        AUTH_ORIGIN: "https://app.example", PASSKEY_ORIGIN: "https://app.example",
      },
      encoding: "utf8", timeout: 60_000,
    });
    assert.equal(result.status, 0, `${result.error?.message ?? ""}\n${result.stdout}\n${result.stderr}`);
    assert.match(result.stdout, /OIDC and passkey MFA verified/);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});
