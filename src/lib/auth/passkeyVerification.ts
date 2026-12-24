import {
  verifyAuthenticationResponse, verifyRegistrationResponse,
  type AuthenticationResponseJSON, type RegistrationResponseJSON,
} from "@simplewebauthn/server";
import type { PasskeyRecord } from "./passkeyStore";

function sameOriginClientData(value: string) {
  try {
    const data = JSON.parse(Buffer.from(value, "base64url").toString("utf8"));
    return (data.crossOrigin === undefined || data.crossOrigin === false) && data.topOrigin === undefined;
  } catch { return false; }
}

export async function verifyPasskeyRegistration(response: RegistrationResponseJSON, challenge: string, origin: string, rpID: string) {
  if (!sameOriginClientData(response.response.clientDataJSON)) return null;
  try {
    const result = await verifyRegistrationResponse({
      response, expectedChallenge: challenge, expectedOrigin: origin, expectedRPID: rpID, requireUserVerification: true,
    });
    return result.verified ? result.registrationInfo : null;
  } catch { return null; }
}

export async function verifyPasskeyAssertion(
  response: AuthenticationResponseJSON, credential: PasskeyRecord, userHandle: string | undefined,
  challenge: string, origin: string, rpID: string,
) {
  if (!userHandle || response.response.userHandle !== userHandle || !sameOriginClientData(response.response.clientDataJSON)) return null;
  try {
    const result = await verifyAuthenticationResponse({
      response, expectedChallenge: challenge, expectedOrigin: origin, expectedRPID: rpID,
      requireUserVerification: true,
      credential: { id: credential.id, publicKey: new Uint8Array(credential.publicKey),
        counter: credential.counter, transports: credential.transports },
    });
    return result.verified ? result.authenticationInfo : null;
  } catch { return null; }
}
