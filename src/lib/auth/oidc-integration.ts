import { getAuthStore } from "./store";
import { applyFirstFactorResult, firstFactorRedirect } from "./mfaHttp";
import { oidcSettings } from "./oidc-config";

export async function finishOidcFirstFactor(request: Request, userId: string): Promise<Response> {
  const settings = oidcSettings();
  if (!settings) throw new Error("OIDC is not configured.");
  const store = getAuthStore();
  await store.initialize();
  const result = await store.completeFirstFactor(userId, { method: "oidc" });
  const response = new Response(null, {
    status: 303,
    headers: { Location: new URL(firstFactorRedirect(result), settings.origin).toString() },
  });
  return applyFirstFactorResult(response, request, result);
}
