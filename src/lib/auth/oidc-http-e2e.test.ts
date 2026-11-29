import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash, generateKeyPairSync, randomBytes, sign } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:https";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { test } from "node:test";
import Database from "better-sqlite3";
import { GET as start } from "../../app/api/auth/oidc/start/route";
import { POST as link } from "../../app/api/auth/oidc/link/route";
import { POST as reauth } from "../../app/api/auth/oidc/reauth/route";
import { GET as callback } from "../../app/api/auth/oidc/callback/route";
import { POST as auth } from "../../app/api/auth/route";
import { getAuthStore } from "./store";
import { generateTotpCode } from "./mfa";
import { consumeOidcReauthProof } from "./oidc-reauth";

type Fault = "nonce" | "signature" | "issuer" | "audience" | "expired" | "pkce" | "missing-token" | "old-auth";
type Code = { sub: string; nonce: string; challenge: string; redirect: string; fault?: Fault };
const appOrigin = "https://app.example";
const clientId = "e2e-client";
const clientSecret = "e2e-secret";

function cookie(response: Response, name: string): string {
  const value = response.headers.getSetCookie().find((item) => item.startsWith(`${name}=`) && !item.includes("Max-Age=0"));
  assert.ok(value, `missing ${name} cookie`);
  return value.split(";")[0];
}

async function runMockFlow(certFile: string, keyFile: string) {
  const signing = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const wrongSigning = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const jwk = { ...signing.publicKey.export({ format: "jwk" }), alg: "RS256", use: "sig", kid: "mock-key" };
  const codes = new Map<string, Code>();
  let subject = "owner-subject";
  let fault: Fault | undefined;
  let issuer = "";
  let tokenRequests = 0;
  const server: Server = createServer({ cert: readFileSync(certFile), key: readFileSync(keyFile) }, async (request, response) => {
    try {
      const url = new URL(request.url ?? "/", issuer);
      if (url.pathname === "/.well-known/openid-configuration") {
        response.setHeader("Content-Type", "application/json");
        response.end(JSON.stringify({
          issuer, authorization_endpoint: `${issuer}/authorize`, token_endpoint: `${issuer}/token`,
          jwks_uri: `${issuer}/jwks`, response_types_supported: ["code"], subject_types_supported: ["public"],
          id_token_signing_alg_values_supported: ["RS256"], code_challenge_methods_supported: ["S256"],
          token_endpoint_auth_methods_supported: ["client_secret_basic"],
        }));
        return;
      }
      if (url.pathname === "/jwks") {
        response.setHeader("Content-Type", "application/json");
        response.end(JSON.stringify({ keys: [jwk] }));
        return;
      }
      if (url.pathname === "/authorize") {
        assert.equal(url.searchParams.get("client_id"), clientId);
        assert.equal(url.searchParams.get("code_challenge_method"), "S256");
        if (url.searchParams.has("max_age")) {
          assert.equal(url.searchParams.get("max_age"), "0");
          assert.equal(url.searchParams.get("prompt"), "login");
        }
        assert.ok(url.searchParams.get("state"));
        assert.ok(url.searchParams.get("nonce"));
        const code = randomBytes(24).toString("base64url");
        const redirect = url.searchParams.get("redirect_uri")!;
        codes.set(code, { sub: subject, nonce: url.searchParams.get("nonce")!,
          challenge: url.searchParams.get("code_challenge")!, redirect, fault });
        const target = new URL(redirect);
        target.searchParams.set("code", code);
        target.searchParams.set("state", url.searchParams.get("state")!);
        response.writeHead(302, { Location: target.href });
        response.end();
        return;
      }
      if (url.pathname === "/token" && request.method === "POST") {
        tokenRequests++;
        const chunks: Buffer[] = [];
        for await (const chunk of request) chunks.push(Buffer.from(chunk));
        const form = new URLSearchParams(Buffer.concat(chunks).toString("utf8"));
        const code = codes.get(form.get("code") ?? "");
        codes.delete(form.get("code") ?? "");
        const challenge = createHash("sha256").update(form.get("code_verifier") ?? "").digest("base64url");
        const basic = /^Basic (.+)$/.exec(request.headers.authorization ?? "")?.[1];
        const parts = basic ? Buffer.from(basic, "base64").toString("utf8").split(":")
          .map((value) => decodeURIComponent(value.replace(/\+/g, " "))) : [];
        const authenticated = parts.length === 2 && parts[0] === clientId && parts[1] === clientSecret;
        if (!code || code.challenge !== challenge || code.redirect !== form.get("redirect_uri") ||
            !authenticated) {
          console.error("Mock token validation failed", { code: Boolean(code), pkce: code?.challenge === challenge,
            redirect: code?.redirect === form.get("redirect_uri"), basic: authenticated });
          response.writeHead(400, { "Content-Type": "application/json" });
          response.end(JSON.stringify({ error: "invalid_grant" }));
          return;
        }
        const now = Math.floor(Date.now() / 1000);
        const claims = {
          iss: code.fault === "issuer" ? "https://other.invalid" : issuer,
          sub: code.sub, aud: code.fault === "audience" ? "wrong-client" : clientId, iat: now,
          exp: code.fault === "expired" ? now - 3600 : now + 300,
          nonce: code.fault === "nonce" ? "wrong-nonce" : code.nonce,
          auth_time: code.fault === "old-auth" ? now - 3600 : now,
        };
        const encoded = (value: object) => Buffer.from(JSON.stringify(value)).toString("base64url");
        const signed = `${encoded({ alg: "RS256", kid: "mock-key", typ: "JWT" })}.${encoded(claims)}`;
        const signature = sign("RSA-SHA256", Buffer.from(signed), code.fault === "signature" ? wrongSigning.privateKey : signing.privateKey).toString("base64url");
        response.setHeader("Content-Type", "application/json");
        response.end(JSON.stringify({
          access_token: "mock-access-token", token_type: "Bearer",
          ...(code.fault === "missing-token" ? {} : { id_token: `${signed}.${signature}` }),
        }));
        return;
      }
      response.writeHead(404).end();
    } catch {
      response.writeHead(500).end();
    }
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  issuer = `https://127.0.0.1:${address.port}`;
  Object.assign(process.env, {
    AUTH_ENABLED: "true", AUTH_ORIGIN: appOrigin, AUTH_COOKIE_SECURE: "true",
    AUTH_SECRET: "isolated-test-secret-with-at-least-32-characters",
    OIDC_ENABLED: "true", OIDC_ORIGIN: appOrigin, OIDC_ISSUER: issuer,
    OIDC_CLIENT_ID: clientId, OIDC_CLIENT_SECRET: clientSecret, OIDC_CLIENT_AUTH: "client_secret_basic",
    OIDC_AUTO_PROVISION: "false",
  });
  const store = getAuthStore();
  try {
    await store.initialize();
    const initial = await store.login("admin", "admin");
    assert.equal(initial.status, "authenticated");
    const password = "long-isolated-owner-password";
    const ownerToken = await store.changeCredentials(initial.user.id, "owner", "admin", password);
    const ownerCookie = `pcc-session=${ownerToken}`;
    const ownerId = initial.user.id;

    async function flow(mode: "login" | "link" | "reauth", options: {
      sub: string; fault?: Fault; session?: string; callbackSession?: string; wrongState?: boolean; wrongBrowser?: boolean;
    }) {
      subject = options.sub;
      fault = options.fault;
      const initialResponse = mode === "login"
        ? await start(new Request(`${appOrigin}/api/auth/oidc/start`))
        : await (mode === "link" ? link : reauth)(new Request(`${appOrigin}/api/auth/oidc/${mode}`, {
          method: "POST", headers: { origin: appOrigin, cookie: options.session ?? ownerCookie,
            "content-type": "application/x-www-form-urlencoded" },
          body: new URLSearchParams(mode === "link" ? { password } : { purpose: "password-set" }),
        }));
      assert.equal(initialResponse.status, 303, "start/link route");
      const transactionCookie = cookie(initialResponse, "__Host-pcc-oidc");
      const authorization = new URL(initialResponse.headers.get("location")!);
      if (options.fault === "pkce") authorization.searchParams.set("code_challenge", "tampered");
      const idpResponse = await fetch(authorization, { redirect: "manual" });
      assert.equal(idpResponse.status, 302);
      const callbackUrl = idpResponse.headers.get("location")!;
      const request = (url = callbackUrl, session = options.session) => new Request(url, {
        headers: { cookie: [transactionCookie, session].filter(Boolean).join("; ") },
      });
      const callbackTarget = new URL(callbackUrl);
      if (options.wrongState) callbackTarget.searchParams.set("state", randomBytes(32).toString("base64url"));
      const input = options.wrongBrowser ? new Request(callbackTarget, { headers: { cookie: `__Host-pcc-oidc=${randomBytes(32).toString("base64url")}` } })
        : request(callbackTarget.href, options.callbackSession ?? options.session);
      return { request, response: await callback(input), callbackUrl, transactionCookie };
    }

    const badOrigin = await link(new Request(`${appOrigin}/api/auth/oidc/link`, {
      method: "POST", headers: { origin: "https://evil.invalid", cookie: ownerCookie,
        "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams({ password }),
    }));
    assert.equal(badOrigin.status, 400);
    const badPassword = await link(new Request(`${appOrigin}/api/auth/oidc/link`, {
      method: "POST", headers: { origin: appOrigin, cookie: ownerCookie,
        "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams({ password: "wrong" }),
    }));
    assert.equal(badPassword.status, 400);
    const changedSession = await flow("link", { sub: "new-subject", session: ownerCookie, callbackSession: "pcc-session=wrong" });
    assert.equal(changedSession.response.status, 400);
    assert.equal((await callback(changedSession.request())).status, 400);
    const linked = await flow("link", { sub: "owner-subject", session: ownerCookie });
    assert.equal(linked.response.status, 303);
    assert.equal(linked.response.headers.get("location"), `${appOrigin}/account`);
    assert.equal((await callback(linked.request())).status, 400, "callback state is single-use");

    const existing = await flow("login", { sub: "owner-subject" });
    assert.equal(existing.response.status, 303);
    assert.equal(existing.response.headers.get("location"), `${appOrigin}/`);
    const existingToken = cookie(existing.response, "pcc-session").split("=")[1];
    assert.equal(store.session(existingToken)?.id, ownerId);
    assert.equal((await callback(existing.request())).status, 400);
    const wrongState = await flow("login", { sub: "owner-subject", wrongState: true });
    assert.equal(wrongState.response.status, 400);
    assert.equal((await callback(wrongState.request())).status, 303);
    const wrongBrowser = await flow("login", { sub: "owner-subject", wrongBrowser: true });
    assert.equal(wrongBrowser.response.status, 400);
    assert.equal((await callback(wrongBrowser.request())).status, 303);

    const notProvisioned = await flow("login", { sub: "viewer-subject" });
    assert.equal(notProvisioned.response.status, 400);
    process.env.OIDC_AUTO_PROVISION = "true";
    const provisioned = await flow("login", { sub: "viewer-subject" });
    assert.equal(provisioned.response.status, 303);
    const viewerToken = cookie(provisioned.response, "pcc-session").split("=")[1];
    const viewer = store.session(viewerToken);
    assert.ok(viewer);
    assert.equal(viewer.roleId, "viewer");
    assert.notEqual(viewer.id, ownerId);
    assert.equal(store.hasPassword(viewer.id), false);
    assert.equal((await flow("link", { sub: "viewer-subject", session: ownerCookie })).response.status, 400);
    assert.equal(store.session(viewerToken)?.id, viewer.id);
    const viewerCookie = `pcc-session=${viewerToken}`;
    const expiredReauth = await flow("reauth", { sub: "viewer-subject", session: viewerCookie, fault: "old-auth" });
    assert.equal(expiredReauth.response.status, 400);
    const wrongIdentity = await flow("reauth", { sub: "owner-subject", session: viewerCookie });
    assert.equal(wrongIdentity.response.status, 400);
    const fresh = await flow("reauth", { sub: "viewer-subject", session: viewerCookie });
    assert.equal(fresh.response.status, 303);
    const proofCookie = cookie(fresh.response, "__Host-pcc-oidc-proof");
    const proofRequest = () => new Request(`${appOrigin}/api/auth`, {
      method: "POST", headers: { origin: appOrigin, cookie: `${viewerCookie}; ${proofCookie}` },
    });
    await assert.rejects(consumeOidcReauthProof(proofRequest(), "passkey-delete"));
    const setPassword = await auth(new Request(`${appOrigin}/api/auth`, {
      method: "POST", headers: { origin: appOrigin, cookie: `${viewerCookie}; ${proofCookie}`, "content-type": "application/json" },
      body: JSON.stringify({ action: "setPassword", password: "long-isolated-viewer-password" }),
    }));
    assert.equal(setPassword.status, 200);
    assert.equal(store.hasPassword(viewer.id), true);
    assert.equal(store.session(viewerToken), null);
    assert.equal(store.session(cookie(setPassword, "pcc-session").split("=")[1])?.id, viewer.id);
    await assert.rejects(consumeOidcReauthProof(proofRequest(), "password-set"));
    const db = new Database(path.join(process.cwd(), "data", "auth.db"));
    try {
      db.prepare("UPDATE auth_users SET active = 0 WHERE id = ?").run(viewer.id);
      assert.equal((await flow("login", { sub: "viewer-subject" })).response.status, 400);
    } finally { db.close(); }

    for (const bad of ["nonce", "signature", "issuer", "audience", "expired", "pkce", "missing-token"] as const) {
      const rejected = await flow("login", { sub: "owner-subject", fault: bad });
      assert.equal(rejected.response.status, 400, `${bad} must be rejected`);
      assert.ok(!rejected.response.headers.getSetCookie().some((value) => value.startsWith("pcc-session=") && !value.includes("Max-Age=0")));
      assert.equal((await callback(rejected.request())).status, 400, `${bad} replay must be rejected`);
    }
    assert.ok(tokenRequests >= 10, "real HTTPS token endpoint was exercised");

    const setup = await store.beginMfaSetup(ownerId, { password });
    const enabled = store.confirmMfaSetup(ownerId, generateTotpCode(setup.secret));
    const protectedLogin = await flow("login", { sub: "owner-subject" });
    assert.equal(protectedLogin.response.status, 303);
    assert.equal(protectedLogin.response.headers.get("location"), `${appOrigin}/login/mfa`);
    assert.ok(protectedLogin.response.headers.getSetCookie().some((value) => value.startsWith("pcc-session=;") && value.includes("Max-Age=0")));
    const pending = cookie(protectedLogin.response, "pcc-mfa").split("=")[1];
    assert.equal(store.session(pending), null);
    assert.equal(store.mfaPending(pending)?.userId, ownerId);
    const mfaRequest = () => new Request(`${appOrigin}/api/auth`, {
      method: "POST", headers: { origin: appOrigin, cookie: `pcc-mfa=${pending}`, "content-type": "application/json" },
      body: JSON.stringify({ action: "mfaVerify", code: enabled.recoveryCodes[0] }),
    });
    const completed = await auth(mfaRequest());
    assert.equal(completed.status, 200);
    assert.equal(store.session(cookie(completed, "pcc-session").split("=")[1])?.id, ownerId);
    assert.equal(store.mfaPending(pending), null);
    assert.equal((await auth(mfaRequest())).status, 401);
    console.log("OIDC HTTPS route flow verified");
  } finally {
    store.close();
    await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  }
}

if (process.env.PCC_OIDC_E2E_CHILD === "1") {
  runMockFlow(process.env.PCC_OIDC_E2E_CERT!, process.env.PCC_OIDC_E2E_KEY!).catch((error) => {
    console.error(error);
    process.exitCode = 1;
  });
} else {
  test("OIDC routes interoperate with an isolated HTTPS IdP", (t) => {
    const directory = mkdtempSync(path.join(tmpdir(), "oidc-https-test-"));
    const cert = path.join(directory, "cert.pem");
    const key = path.join(directory, "key.pem");
    const config = path.join(directory, "openssl.cnf");
    try {
      writeFileSync(config, "[req]\ndistinguished_name=dn\nx509_extensions=v3\nprompt=no\n[dn]\nCN=localhost\n[v3]\nsubjectAltName=IP:127.0.0.1\nbasicConstraints=critical,CA:TRUE\nkeyUsage=critical,digitalSignature,keyEncipherment,keyCertSign\nextendedKeyUsage=serverAuth\n");
      const candidates = [process.env.OPENSSL_BIN, "openssl",
        ...(process.platform === "win32" ? [path.join(process.env.ProgramFiles ?? "C:\\Program Files", "Git", "usr", "bin", "openssl.exe")] : [])]
        .filter((value): value is string => Boolean(value));
      const openssl = candidates.find((candidate) => spawnSync(candidate, ["version"], { timeout: 10_000 }).status === 0);
      if (!openssl) {
        t.skip("OpenSSL is required to generate the isolated HTTPS certificate.");
        return;
      }
      const generated = spawnSync(openssl, ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-keyout", key,
        "-out", cert, "-days", "1", "-config", config], { encoding: "utf8", timeout: 30_000 });
      assert.equal(generated.status, 0, `Cannot generate isolated HTTPS certificate: ${generated.error?.message ?? generated.stderr}`);
      const requireModule = createRequire(import.meta.url);
      const result = spawnSync(process.execPath, ["--import", pathToFileURL(requireModule.resolve("tsx")).href, fileURLToPath(import.meta.url)], {
        cwd: directory, encoding: "utf8", timeout: 120_000,
        env: { ...process.env, TSX_TSCONFIG_PATH: path.resolve("tsconfig.json"), NODE_EXTRA_CA_CERTS: cert,
          PCC_OIDC_E2E_CHILD: "1", PCC_OIDC_E2E_CERT: cert, PCC_OIDC_E2E_KEY: key },
      });
      assert.equal(result.status, 0, `${result.error?.message ?? ""}\n${result.stdout}\n${result.stderr}`);
      assert.match(result.stdout, /OIDC HTTPS route flow verified/);
    } finally { rmSync(directory, { recursive: true, force: true }); }
  });
}
