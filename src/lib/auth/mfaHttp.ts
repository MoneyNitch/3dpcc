import { cookieToken } from "./server";
import type { FirstFactorResult } from "./store";

export const mfaCookieName = "pcc-mfa";
export const mfaChallengePath = "/login/mfa";

function cookie(request: Request, name: string, value: string, maxAge: number): string {
  const secure = new URL(request.url).protocol === "https:" || process.env.AUTH_COOKIE_SECURE === "true";
  // Lax keeps the pending cookie available after top-level OIDC redirects; it is never accepted as an app session.
  return `${name}=${value}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${secure ? "; Secure" : ""}`;
}

export function pendingMfaToken(request: Request): string {
  return cookieToken(request, mfaCookieName);
}

/** Sets a full session cookie (pcc-session) and clears the pending 2FA cookie. */
export function applySessionCookie(response: Response, request: Request, token: string, maxAge: number): Response {
  response.headers.append("Set-Cookie", cookie(request, "pcc-session", token, maxAge));
  response.headers.append("Set-Cookie", cookie(request, mfaCookieName, "", 0));
  response.headers.set("Cache-Control", "private, no-store");
  return response;
}

/**
 * Applies the result of store.completeFirstFactor() to a mutable response.
 * - authenticated: sets the app session cookie and clears any pending 2FA cookie.
 * - mfaRequired: sets only the short-lived pending cookie and clears any app session cookie.
 * For redirects use `new Response(null, { status: 303, headers: { Location } })`; Response.redirect() headers are immutable.
 */
export function applyFirstFactorResult(response: Response, request: Request, result: FirstFactorResult): Response {
  if (result.status === "authenticated") return applySessionCookie(response, request, result.token, result.maxAge);
  response.headers.append("Set-Cookie", cookie(request, "pcc-session", "", 0));
  response.headers.append("Set-Cookie", cookie(request, mfaCookieName, result.pendingToken, result.maxAge));
  response.headers.set("Cache-Control", "private, no-store");
  return response;
}

/** Same-origin path to continue with after a verified first factor. */
export function firstFactorRedirect(result: FirstFactorResult): string {
  if (result.status === "mfaRequired") return mfaChallengePath;
  return result.user.mustChangePassword || result.user.mustChangeUsername ? "/account" : "/";
}

/** Clears both the pending 2FA cookie and nothing else. */
export function clearPendingMfaCookie(response: Response, request: Request): Response {
  response.headers.append("Set-Cookie", cookie(request, mfaCookieName, "", 0));
  response.headers.set("Cache-Control", "private, no-store");
  return response;
}
