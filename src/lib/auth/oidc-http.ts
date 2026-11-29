import * as client from "openid-client";
import path from "node:path";
import { authEnabled, cookieToken, requestIdentity } from "./server";
import { getAuthStore } from "./store";
import { oidcSettings, requireOidcOrigin, type OidcSettings } from "./oidc-config";
import { createOidcStore, isOidcReauthPurpose, type OidcReauthPurpose } from "./oidc-store";
import { finishOidcFirstFactor } from "./oidc-integration";
import { createHash } from "node:crypto";
import { oidcProofCookie } from "./oidc-reauth";
import { logOidcFailure } from "./oidc-logging";

const cookieName = (origin: string) => origin.startsWith("https:") ? "__Host-pcc-oidc" : "pcc-oidc";
const callbackPath = "/api/auth/oidc/callback";
const headers = { "Cache-Control": "no-store", "Referrer-Policy": "no-referrer", "X-Content-Type-Options": "nosniff" };
const cookie = (value: string, origin: string, maxAge: number) =>
  `${cookieName(origin)}=${value}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${origin.startsWith("https:") ? "; Secure" : ""}`;

async function configured() {
  const settings = oidcSettings();
  if (!settings || !authEnabled()) throw new Error("SSO disabled.");
  await getAuthStore().initialize();
  return settings;
}

async function provider(settings: OidcSettings) {
  const auth = settings.clientAuth === "none" ? client.None()
    : settings.clientAuth === "client_secret_post" ? client.ClientSecretPost(settings.clientSecret)
    : client.ClientSecretBasic(settings.clientSecret);
  const config = await client.discovery(new URL(settings.issuer), settings.clientId, settings.clientSecret,
    auth, { execute: [client.enableNonRepudiationChecks] });
  if (config.serverMetadata().issuer !== settings.issuer || !config.serverMetadata().supportsPKCE()) {
    throw new Error("Issuer or S256 PKCE not supported.");
  }
  return config;
}

function openStore() {
  return createOidcStore(path.join(process.cwd(), "data", "auth.db"));
}

function failure(settings?: OidcSettings): Response {
  const response = Response.json({ error: "oidcFailed" }, { status: 400, headers });
  if (settings) response.headers.append("Set-Cookie", cookie("", settings.origin, 0));
  return response;
}

async function readFormValue(request: Request, key: string, maxLength: number): Promise<string> {
  if (!/^application\/x-www-form-urlencoded(?:\s*;|$)/i.test(request.headers.get("content-type") ?? "")) {
    throw new Error("Invalid form.");
  }
  const reader = request.body?.getReader();
  if (!reader) throw new Error("Missing form.");
  const chunks: Uint8Array[] = [];
  let length = 0;
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      length += value.length;
      if (length > 4096) { await reader.cancel(); throw new Error("Form too large."); }
      chunks.push(value);
    }
  } finally { reader.releaseLock(); }
  const data = new URLSearchParams(Buffer.concat(chunks).toString("utf8"));
  const values = data.getAll(key);
  if (values.length !== 1 || values[0].length < 1 || values[0].length > maxLength) throw new Error("Invalid form.");
  return values[0];
}

export async function beginOidc(request: Request, mode: "login" | "link" | "reauth"): Promise<Response> {
  let settings: OidcSettings | undefined;
  let stage: "config" | "input" | "discovery" | "identity" = "config";
  try {
    settings = await configured();
    let userId: string | undefined;
    let sessionHash: string | undefined;
    let purpose: OidcReauthPurpose | undefined;
    stage = "input";
    if (mode !== "login") {
      requireOidcOrigin(request, settings.origin);
      const user = await requestIdentity(request);
      if (!user || user.mustChangePassword || user.mustChangeUsername) throw new Error("Invalid session.");
      userId = user.id;
      if (mode === "link") {
        const password = await readFormValue(request, "password", 128);
        const store = openStore();
        try { sessionHash = await store.reauthenticate(userId, cookieToken(request), password); }
        finally { store.close(); }
      } else {
        const value = await readFormValue(request, "purpose", 32);
        if (!isOidcReauthPurpose(value)) throw new Error("Invalid purpose.");
        purpose = value;
        sessionHash = createHash("sha256").update(cookieToken(request)).digest("hex");
      }
    }
    stage = "discovery";
    const config = await provider(settings);
    stage = "identity";
    const store = openStore();
    try {
      const tx = store.begin(settings.issuer, userId, sessionHash, purpose);
      const url = client.buildAuthorizationUrl(config, {
        redirect_uri: settings.origin + callbackPath,
        scope: "openid",
        state: tx.state,
        nonce: tx.nonce,
        code_challenge: await client.calculatePKCECodeChallenge(tx.verifier),
        code_challenge_method: "S256",
        response_type: "code",
        ...(purpose ? { prompt: "login", max_age: "0" } : {}),
      });
      return new Response(null, { status: 303, headers: { ...headers, Location: url.href,
        "Set-Cookie": cookie(tx.browser, settings.origin, 600) } });
    } finally { store.close(); }
  } catch (error) { logOidcFailure(stage, error); return failure(settings); }
}

export async function finishOidc(request: Request): Promise<Response> {
  let settings: OidcSettings | undefined;
  let stage: "config" | "input" | "discovery" | "exchange" | "identity" = "config";
  try {
    settings = await configured();
    stage = "input";
    const incoming = new URL(request.url);
    for (const key of ["state", "code", "error", "iss"]) {
      if (incoming.searchParams.getAll(key).length > 1) throw new Error("Duplicate parameter.");
    }
    const state = incoming.searchParams.get("state") ?? "";
    const browser = cookieToken(request, cookieName(settings.origin));
    if (!/^[\w-]{43}$/.test(state) || !/^[\w-]{43}$/.test(browser)) throw new Error("Invalid transaction.");
    const store = openStore();
    let tx: ReturnType<typeof store.consume>;
    try { tx = store.consume(state, browser); }
    finally { store.close(); }
    if (tx.issuer !== settings.issuer) throw new Error("Issuer changed.");
    if (tx.userId) {
      const user = await requestIdentity(request);
      const sessionHash = createHash("sha256").update(cookieToken(request)).digest("hex");
      if (user?.id !== tx.userId || sessionHash !== tx.sessionHash) throw new Error("Session changed.");
    }
    stage = "discovery";
    const config = await provider(settings);
    const callback = new URL(settings.origin + callbackPath);
    callback.search = incoming.search;
    stage = "exchange";
    const tokens = await client.authorizationCodeGrant(config, callback, {
      pkceCodeVerifier: tx.verifier, expectedState: tx.state, expectedNonce: tx.nonce, idTokenExpected: true,
    });
    const claims = tokens.claims();
    if (!claims || claims.iss !== settings.issuer || typeof claims.sub !== "string") throw new Error("Invalid claims.");
    stage = "identity";
    const currentStore = openStore();
    let userId: string;
    try {
      if (tx.purpose) {
        const proof = currentStore.issueProof(tx, claims.iss, claims.sub, claims.auth_time);
        const location = new URL("/account", settings.origin);
        location.searchParams.set("oidcReauth", tx.purpose);
        const response = new Response(null, { status: 303, headers: { ...headers, Location: location.href } });
        response.headers.append("Set-Cookie", oidcProofCookie(settings.origin, proof, 120));
        response.headers.append("Set-Cookie", cookie("", settings.origin, 0));
        return response;
      }
      userId = await currentStore.resolve(claims.iss, claims.sub, tx, settings.autoProvision);
    } finally { currentStore.close(); }
    const response = tx.userId
      ? new Response(null, { status: 303, headers: { ...headers, Location: settings.origin + "/account" } })
      : await finishOidcFirstFactor(request, userId);
    response.headers.set("Cache-Control", "no-store");
    response.headers.set("Referrer-Policy", "no-referrer");
    response.headers.append("Set-Cookie", cookie("", settings.origin, 0));
    return response;
  } catch (error) { logOidcFailure(stage, error); return failure(settings); }
}
