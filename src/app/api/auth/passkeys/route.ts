import { z } from "zod";
import {
  generateAuthenticationOptions, generateRegistrationOptions,
  type AuthenticationResponseJSON, type RegistrationResponseJSON,
} from "@simplewebauthn/server";
import { authEnabled, authErrorResponse, cookieToken, requestIdentity } from "@/lib/auth/server";
import { AuthError, getAuthStore } from "@/lib/auth/store";
import { createPasskeyStore } from "@/lib/auth/passkeyStore";
import { authorizePasskeyChange } from "@/lib/auth/passkeyReauth";
import { verifyPasskeyAssertion, verifyPasskeyRegistration } from "@/lib/auth/passkeyVerification";
import { clearOidcReauthProof, consumeOidcReauthProof } from "@/lib/auth/oidc-reauth";
import { passkeyChallengeCookie, passkeyCookie, passkeyProofCookie, requirePasskeyOrigin } from "@/lib/auth/passkeys";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
const noCache = { "Cache-Control": "private, no-store" };
const secretPattern = /^[A-Za-z0-9_-]{43}$/;
const actions = z.discriminatedUnion("action", [
  z.strictObject({ action: z.literal("registerOptions"), password: z.string().max(128).optional() }),
  z.strictObject({ action: z.literal("registerVerify"), response: z.unknown(), name: z.string().trim().min(1).max(64) }),
  z.strictObject({ action: z.literal("remove"), id: z.string().min(1).max(2048), password: z.string().max(128).optional() }),
  z.strictObject({ action: z.literal("loginOptions") }),
  z.strictObject({ action: z.literal("loginVerify"), response: z.unknown() }),
]);
const responseShape = z.object({
  id: z.string().regex(/^[A-Za-z0-9_-]+$/).max(2048),
  rawId: z.string().max(2048), type: z.literal("public-key"), response: z.record(z.string(), z.unknown()),
  clientExtensionResults: z.record(z.string(), z.unknown()),
}).passthrough();
const encoded = z.string().regex(/^[A-Za-z0-9_-]+$/).max(32768);
const registrationShape = responseShape.extend({
  response: z.object({
    clientDataJSON: encoded, attestationObject: encoded,
    transports: z.array(z.string().regex(/^[a-z-]+$/).max(32)).max(16).optional(),
  }).passthrough(),
});
const authenticationShape = responseShape.extend({
  response: z.object({ clientDataJSON: encoded, authenticatorData: encoded, signature: encoded, userHandle: encoded }).passthrough(),
});

async function readBody(request: Request) {
  const reader = request.body?.getReader();
  if (!reader) throw new AuthError(400, "invalidInput");
  const decoder = new TextDecoder();
  let text = "";
  let size = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > 65536) {
      await reader.cancel();
      throw new AuthError(413, "invalidInput");
    }
    text += decoder.decode(value, { stream: true });
  }
  return text + decoder.decode();
}

async function userForRequest(request: Request) {
  const user = await requestIdentity(request);
  if (!user) throw new AuthError(401, "loginRequired");
  if (user.mustChangePassword || user.mustChangeUsername) throw new AuthError(403, "changeRequired");
  return user;
}

export async function GET(request: Request) {
  try {
    if (!authEnabled()) throw new AuthError(404, "disabled");
    const user = await userForRequest(request);
    const db = createPasskeyStore();
    try {
      return Response.json({ hasPassword: getAuthStore().hasPassword(user.id), passkeys: db.list(user.id).map(({ id, name, createdAt, deviceType, backedUp }) =>
        ({ id, name, createdAt, deviceType, backedUp })) }, { headers: noCache });
    } finally { db.close(); }
  } catch (error) { return authErrorResponse(error); }
}

export async function POST(request: Request) {
  try {
    if (!authEnabled()) throw new AuthError(404, "disabled");
    const config = requirePasskeyOrigin(request);
    const input = actions.parse(JSON.parse(await readBody(request)));
    const auth = getAuthStore();
    await auth.initialize();
    const db = createPasskeyStore();
    try {
      if (!db.throttle()) throw new AuthError(429, "rateLimited");
      if (input.action === "registerOptions" || input.action === "registerVerify" || input.action === "remove") {
        const user = await userForRequest(request);
        const session = cookieToken(request);
        let usedOidc = false;
        if (input.action === "registerOptions" || input.action === "remove") {
          usedOidc = await authorizePasskeyChange(user.id, input.password,
            input.action === "registerOptions" ? "passkey-register" : "passkey-delete", {
              hasPassword: auth.hasPassword,
              verifyPassword: auth.verifyUserPassword,
              consumeOidcProof: (purpose) => consumeOidcReauthProof(request, purpose),
              currentUserId: async () => (await requestIdentity(request))?.id,
            }) === "oidc";
        }
        if (input.action === "remove") {
          if (!db.remove(user.id, input.id, session)) throw new AuthError(404, "passkeyMissing");
          const response = Response.json({ ok: true }, { headers: noCache });
          if (usedOidc) clearOidcReauthProof(response);
          return response;
        }
        if (input.action === "registerOptions") {
          const options = await generateRegistrationOptions({
            rpName: "3D-PCC", rpID: config.rpID, userName: user.username,
            userID: Buffer.from(db.userHandle(user.id), "base64url"), timeout: 120_000,
            attestationType: "none", authenticatorSelection: { residentKey: "required", userVerification: "required" },
            excludeCredentials: db.list(user.id).map(({ id, transports }) => ({ id, transports })),
          });
          const secret = db.issueChallenge("register", options.challenge, user.id, session);
          const response = Response.json({ options }, { headers: noCache });
          if (usedOidc) clearOidcReauthProof(response);
          passkeyCookie(response, passkeyChallengeCookie, secret, config.secure, 120);
          return response;
        }
        const challengeToken = cookieToken(request, passkeyChallengeCookie);
        const challenge = secretPattern.test(challengeToken) ? db.consumeChallenge(challengeToken, "register", user.id, session) : null;
        if (!challenge) throw new AuthError(400, "passkeyChallengeInvalid");
        const parsed = registrationShape.parse(input.response);
        const info = await verifyPasskeyRegistration(parsed as RegistrationResponseJSON, challenge, config.origin, config.rpID);
        if (!info) throw new AuthError(400, "passkeyVerificationFailed");
        if (!db.add({
          id: info.credential.id, userId: user.id, publicKey: Buffer.from(info.credential.publicKey),
          counter: info.credential.counter, transports: info.credential.transports ?? [], name: input.name,
          createdAt: Date.now(), deviceType: info.credentialDeviceType, backedUp: info.credentialBackedUp,
        }, session)) throw new AuthError(409, "passkeyRegistrationFailed");
        const response = Response.json({ ok: true }, { headers: noCache });
        passkeyCookie(response, passkeyChallengeCookie, "", config.secure, 0);
        return response;
      }
      if (input.action === "loginOptions") {
        const options = await generateAuthenticationOptions({ rpID: config.rpID, userVerification: "required", timeout: 120_000 });
        const secret = db.issueChallenge("login", options.challenge);
        const response = Response.json({ options }, { headers: noCache });
        passkeyCookie(response, passkeyChallengeCookie, secret, config.secure, 120);
        passkeyCookie(response, passkeyProofCookie, "", config.secure, 0);
        return response;
      }
      const challengeToken = cookieToken(request, passkeyChallengeCookie);
      const challenge = secretPattern.test(challengeToken) ? db.consumeChallenge(challengeToken, "login") : null;
      if (!challenge) throw new AuthError(400, "passkeyChallengeInvalid");
      const parsed = authenticationShape.parse(input.response);
      const credential = db.find(parsed.id);
      if (!credential) throw new AuthError(401, "invalidLogin");
      const verified = await verifyPasskeyAssertion(parsed as AuthenticationResponseJSON, credential,
        db.existingUserHandle(credential.userId), challenge, config.origin, config.rpID);
      if (!verified) throw new AuthError(401, "invalidLogin");
      const proof = db.finishAuthentication(credential, verified.newCounter, verified.credentialBackedUp);
      if (!proof) throw new AuthError(401, "invalidLogin");
      const response = Response.json({ ok: true }, { headers: noCache });
      passkeyCookie(response, passkeyChallengeCookie, "", config.secure, 0);
      passkeyCookie(response, passkeyProofCookie, proof, config.secure, 120);
      return response;
    } finally { db.close(); }
  } catch (error) { return authErrorResponse(error); }
}
