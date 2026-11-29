import { z } from "zod";
import { authEnabled, authErrorResponse, checkOrigin, cookieToken, requestIdentity, setSessionCookie } from "@/lib/auth/server";
import { AuthError, getAuthStore, passwordSchema, sessionSeconds, usernameSchema } from "@/lib/auth/store";
import { applyFirstFactorResult, applySessionCookie, clearPendingMfaCookie, firstFactorRedirect, pendingMfaToken } from "@/lib/auth/mfaHttp";
import { consumePasskeyProof, passkeyConfig, passkeyCookie, passkeyProofCookie } from "@/lib/auth/passkeys";
import { clearOidcReauthProof, consumeOidcReauthProof } from "@/lib/auth/oidc-reauth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  try {
    const enabled = authEnabled();
    return Response.json({ enabled, user: enabled ? await requestIdentity(request) : null },
      { headers: { "Cache-Control": "private, no-store" } });
  } catch (error) { return authErrorResponse(error); }
}

const actions = z.discriminatedUnion("action", [
  z.strictObject({
    action: z.literal("login"), username: usernameSchema, password: z.string().min(1).max(128),
    rememberMe: z.boolean().optional(),
  }),
  z.strictObject({ action: z.literal("passkeyLogin"), rememberMe: z.boolean().optional() }),
  z.strictObject({ action: z.literal("mfaVerify"), code: z.string().trim().min(6).max(32) }),
  z.strictObject({ action: z.literal("mfaCancel") }),
  z.strictObject({ action: z.literal("logout") }),
  z.strictObject({ action: z.literal("change"), username: usernameSchema, oldPassword: z.string().min(1).max(128), password: passwordSchema }),
  z.strictObject({ action: z.literal("setPassword"), password: passwordSchema }),
]);

export async function POST(request: Request) {
  try {
    if (!authEnabled()) throw new AuthError(404, "disabled");
    checkOrigin(request);
    const input = actions.parse(await request.json());
    const store = getAuthStore();
    await store.initialize();
    if (input.action === "login") {
      const result = await store.login(input.username, input.password, Date.now(), input.rememberMe ?? false);
      return applyFirstFactorResult(Response.json({ ok: true, mfaRequired: result.status === "mfaRequired", redirect: firstFactorRedirect(result) }), request, result);
    }
    if (input.action === "passkeyLogin") {
      if (!process.env.PASSKEY_ORIGIN) throw new AuthError(404, "disabled");
      const userId = await consumePasskeyProof(request);
      if (!userId) throw new AuthError(401, "passkeyInvalid");
      const result = await store.completeFirstFactor(userId, { method: "passkey", rememberMe: input.rememberMe ?? false });
      const response = applyFirstFactorResult(Response.json({ ok: true, mfaRequired: result.status === "mfaRequired", redirect: firstFactorRedirect(result) }), request, result);
      passkeyCookie(response, passkeyProofCookie, "", passkeyConfig().secure, 0);
      return response;
    }
    if (input.action === "mfaVerify") {
      const result = store.verifyMfaLogin(pendingMfaToken(request), input.code);
      const redirect = result.user.mustChangePassword || result.user.mustChangeUsername ? "/account" : "/";
      return applySessionCookie(Response.json({
        ok: true, redirect, usedRecoveryCode: result.factor === "recovery", recoveryCodesRemaining: result.recoveryCodesRemaining,
      }), request, result.token, result.maxAge);
    }
    if (input.action === "mfaCancel") {
      store.cancelMfaLogin(pendingMfaToken(request));
      return clearPendingMfaCookie(Response.json({ ok: true, redirect: "/login" }), request);
    }
    if (input.action === "logout") {
      store.logout(cookieToken(request));
      store.cancelMfaLogin(pendingMfaToken(request));
      return applySessionCookie(Response.json({ ok: true }), request, "", 0);
    }
    const user = await requestIdentity(request);
    if (!user) throw new AuthError(401, "loginRequired");
    if (input.action === "setPassword") {
      // Passwordless SSO accounts: single-use OIDC proof, re-checked with the session inside the store transaction.
      if (store.hasPassword(user.id)) throw new AuthError(409, "accountChanged");
      const sessionToken = cookieToken(request);
      const proofUserId = await consumeOidcReauthProof(request, "password-set");
      const token = await store.setInitialPassword(user.id, { proofUserId, sessionToken, password: input.password });
      const response = applySessionCookie(Response.json({ ok: true, redirect: "/account" }), request, token, sessionSeconds);
      clearOidcReauthProof(response);
      return response;
    }
    const token = await store.changeCredentials(user.id, input.username, input.oldPassword, input.password);
    const response = Response.json({ ok: true, redirect: "/" });
    setSessionCookie(response, request, token);
    return response;
  } catch (error) { return authErrorResponse(error); }
}
