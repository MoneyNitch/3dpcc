import { AuthError } from "./authError";

type PasskeyPurpose = "passkey-register" | "passkey-delete";

export async function authorizePasskeyChange(
  userId: string,
  password: string | undefined,
  purpose: PasskeyPurpose,
  checks: {
    hasPassword: (userId: string) => boolean;
    verifyPassword: (userId: string, password: string) => Promise<boolean>;
    consumeOidcProof: (purpose: PasskeyPurpose) => Promise<string>;
    currentUserId: () => Promise<string | undefined>;
  },
) {
  const hasPassword = checks.hasPassword(userId);
  if (hasPassword) {
    if (!password || !await checks.verifyPassword(userId, password)) throw new AuthError(401, "invalidLogin");
  } else {
    let verifiedUserId: string;
    try { verifiedUserId = await checks.consumeOidcProof(purpose); }
    catch { throw new AuthError(401, "reauthRequired"); }
    if (verifiedUserId !== userId) throw new AuthError(401, "reauthRequired");
  }
  if ((await checks.currentUserId()) !== userId || checks.hasPassword(userId) !== hasPassword) {
    throw new AuthError(401, "loginRequired");
  }
  return hasPassword ? "password" : "oidc";
}
