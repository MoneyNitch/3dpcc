import path from "node:path";
import { authEnabled, cookieToken, requestIdentity } from "./server";
import { AuthError, getAuthStore } from "./store";
import { oidcSettings, requireOidcOrigin } from "./oidc-config";
import { logOidcFailure } from "./oidc-logging";
import { createOidcStore, type OidcReauthPurpose } from "./oidc-store";

const proofName = (origin: string) => origin.startsWith("https:") ? "__Host-pcc-oidc-proof" : "pcc-oidc-proof";
export function oidcProofCookie(origin: string, value: string, maxAge: number): string {
  return `${proofName(origin)}=${value}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${maxAge}${origin.startsWith("https:") ? "; Secure" : ""}`;
}

export function clearOidcReauthProof(response: Response): void {
  const settings = oidcSettings();
  if (settings) response.headers.append("Set-Cookie", oidcProofCookie(settings.origin, "", 0));
}

// Call immediately before the protected action, and recheck identity/session in that action.
export async function consumeOidcReauthProof(request: Request, purpose: OidcReauthPurpose): Promise<string> {
  try {
    const settings = oidcSettings();
    if (!settings || !authEnabled()) throw new Error("SSO disabled.");
    requireOidcOrigin(request, settings.origin);
    await getAuthStore().initialize();
    const user = await requestIdentity(request);
    if (!user || user.mustChangePassword || user.mustChangeUsername) throw new Error("Invalid session.");
    const store = createOidcStore(path.join(process.cwd(), "data", "auth.db"));
    try { store.consumeProof(cookieToken(request, proofName(settings.origin)), user.id, cookieToken(request), purpose, settings.issuer); }
    finally { store.close(); }
    return user.id;
  } catch (error) {
    logOidcFailure("adapter", error);
    throw new AuthError(403, "oidcReauthRequired");
  }
}
