import QRCode from "qrcode";
import { z } from "zod";
import { authEnabled, authErrorResponse, authorize, checkOrigin, cookieToken, requestIdentity } from "@/lib/auth/server";
import { AuthError, getAuthStore } from "@/lib/auth/store";
import { applySessionCookie } from "@/lib/auth/mfaHttp";
import { consumeOidcReauthProof } from "@/lib/auth/oidc-reauth";
import type { OidcReauthPurpose } from "@/lib/auth/oidc-store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
const noStore = { "Cache-Control": "private, no-store" };

// Only full browser sessions may manage 2FA; API keys and pending 2FA logins are rejected.
async function accountUser(request: Request) {
  if (!authEnabled()) throw new AuthError(404, "disabled");
  checkOrigin(request);
  const user = await requestIdentity(request);
  if (!user) throw new AuthError(401, "loginRequired");
  if (user.mustChangePassword || user.mustChangeUsername) throw new AuthError(403, "changeRequired");
  return user;
}

export async function GET(request: Request) {
  try {
    const user = await accountUser(request);
    return Response.json(getAuthStore().mfaStatus(user.id), { headers: noStore });
  } catch (error) { return authErrorResponse(error); }
}

const password = z.string().min(1).max(128).optional();
const code = z.string().trim().min(6).max(32);
const actions = z.discriminatedUnion("action", [
  z.strictObject({ action: z.literal("setup"), password }),
  z.strictObject({ action: z.literal("confirm"), code }),
  z.strictObject({ action: z.literal("disable"), password, code }),
  z.strictObject({ action: z.literal("regenerate"), password, code }),
  z.strictObject({ action: z.literal("adminReset"), userId: z.uuid() }),
]);

export async function POST(request: Request) {
  try {
    if (!authEnabled()) throw new AuthError(404, "disabled");
    const input = actions.parse(await request.clone().json());
    const store = getAuthStore();
    await store.initialize();
    if (input.action === "adminReset") {
      const denied = await authorize(request, "users.manage", false);
      if (denied) return denied;
      const actor = await requestIdentity(request);
      if (!actor) throw new AuthError(401, "loginRequired");
      store.resetMfa(actor.id, input.userId);
      return Response.json({ ok: true }, { headers: noStore });
    }
    const user = await accountUser(request);
    // Passwordless (SSO-provisioned) accounts re-authenticate with a single-use, purpose-bound OIDC proof.
    // The store re-checks the bound session and password state inside the mutating transaction.
    const sessionToken = cookieToken(request);
    const reauth = async (purpose: OidcReauthPurpose, password?: string) => store.hasPassword(user.id)
      ? { password, sessionToken }
      : { proofUserId: await consumeOidcReauthProof(request, purpose), sessionToken };
    switch (input.action) {
      case "setup": {
        const { secret, uri } = await store.beginMfaSetup(user.id, await reauth("mfa-enroll", input.password));
        const qr = await QRCode.toDataURL(uri, { errorCorrectionLevel: "M", margin: 1, width: 220 });
        return Response.json({ secret, uri, qr }, { headers: noStore });
      }
      case "confirm": {
        const { recoveryCodes, token, maxAge } = store.confirmMfaSetup(user.id, input.code);
        return applySessionCookie(Response.json({ ok: true, recoveryCodes }), request, token, maxAge);
      }
      case "disable":
        await store.disableMfa(user.id, { ...await reauth("mfa-disable", input.password), code: input.code });
        return Response.json({ ok: true }, { headers: noStore });
      case "regenerate": {
        const recoveryCodes = await store.regenerateRecoveryCodes(user.id, { ...await reauth("mfa-recovery", input.password), code: input.code });
        return Response.json({ ok: true, recoveryCodes }, { headers: noStore });
      }
    }
  } catch (error) { return authErrorResponse(error); }
}
