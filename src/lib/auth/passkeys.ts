import { getAuthStore, AuthError } from "./store";
import { cookieToken } from "./server";
import { createPasskeyStore } from "./passkeyStore";

export const passkeyChallengeCookie = "pcc-passkey-challenge";
export const passkeyProofCookie = "pcc-passkey-proof";

export function passkeyConfig(value = process.env.PASSKEY_ORIGIN) {
  if (!value) throw new Error("PASSKEY_ORIGIN must be explicitly configured.");
  let url: URL;
  try { url = new URL(value); } catch { throw new Error("Invalid PASSKEY_ORIGIN."); }
  if (value !== url.origin || url.username || url.password ||
      !(url.protocol === "https:" || (url.protocol === "http:" && url.hostname === "localhost"))) {
    throw new Error("PASSKEY_ORIGIN must be an HTTPS origin or http://localhost, without a path.");
  }
  return { origin: url.origin, rpID: url.hostname, secure: url.protocol === "https:" };
}

export function requirePasskeyOrigin(request: Request) {
  const config = passkeyConfig();
  if (request.headers.get("origin") !== config.origin || request.headers.get("sec-fetch-site") === "cross-site") {
    throw new AuthError(403, "invalidOrigin");
  }
  return config;
}

export function passkeyCookie(response: Response, name: string, value: string, secure: boolean, maxAge: number) {
  response.headers.append("Set-Cookie", `${name}=${value}; Path=/api/auth; HttpOnly; SameSite=Strict; Max-Age=${maxAge}${secure ? "; Secure" : ""}`);
  response.headers.set("Cache-Control", "private, no-store");
}

// Called only by the common MFA login endpoint, never by browser-provided user IDs.
export async function consumePasskeyProof(request: Request): Promise<string | null> {
  requirePasskeyOrigin(request);
  const secret = cookieToken(request, passkeyProofCookie);
  if (!/^[A-Za-z0-9_-]{43}$/.test(secret)) return null;
  await getAuthStore().initialize();
  const store = createPasskeyStore();
  try { return store.consumeProof(secret); } finally { store.close(); }
}
