import assert from "node:assert/strict";
import { createHash, generateKeyPairSync, randomBytes, randomUUID, sign } from "node:crypto";
import { mkdirSync, rmSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import Database from "better-sqlite3";
import type { AuthenticationResponseJSON, RegistrationResponseJSON } from "@simplewebauthn/server";
import { createPasskeyStore, type PasskeyRecord } from "./passkeyStore";
import { passkeyConfig, requirePasskeyOrigin } from "./passkeys";
import { verifyPasskeyAssertion, verifyPasskeyRegistration } from "./passkeyVerification";

test("passkey origin is explicit, exact and secure", () => {
  for (const origin of ["", "http://example.com", "http://127.0.0.1:3000", "https://example.com/",
    "https://user@example.com", "https://example.com/path", "https://example.com?x=1"]) {
    assert.throws(() => passkeyConfig(origin));
  }
  assert.deepEqual(passkeyConfig("http://localhost:3000"), { origin: "http://localhost:3000", rpID: "localhost", secure: false });
  assert.deepEqual(passkeyConfig("https://example.com"), { origin: "https://example.com", rpID: "example.com", secure: true });
  const previous = process.env.PASSKEY_ORIGIN;
  process.env.PASSKEY_ORIGIN = "https://example.com";
  try {
    assert.throws(() => requirePasskeyOrigin(new Request("http://internal", { method: "POST" })));
    assert.throws(() => requirePasskeyOrigin(new Request("http://internal", { method: "POST", headers: { origin: "https://evil.com" } })));
    assert.throws(() => requirePasskeyOrigin(new Request("http://internal", { method: "POST", headers: { origin: "https://example.com", "sec-fetch-site": "cross-site" } })));
    assert.equal(requirePasskeyOrigin(new Request("http://internal", { method: "POST", headers: { origin: "https://example.com" } })).rpID, "example.com");
  } finally {
    if (previous === undefined) delete process.env.PASSKEY_ORIGIN; else process.env.PASSKEY_ORIGIN = previous;
  }
});

test("persistent credentials, session-bound one-use challenges and atomic proofs", () => {
  mkdirSync("data", { recursive: true });
  const file = path.resolve("data", `passkey-test-${randomUUID()}.db`);
  const base = new Database(file);
  base.exec(`PRAGMA foreign_keys=ON;
    CREATE TABLE auth_users (id TEXT PRIMARY KEY, active INTEGER, must_change_password INTEGER, must_change_username INTEGER);
    CREATE TABLE auth_sessions (hash TEXT PRIMARY KEY, user_id TEXT, scope TEXT, expires_at INTEGER);
    CREATE TABLE auth_attempts (bucket TEXT PRIMARY KEY, count INTEGER, expires_at INTEGER);
    INSERT INTO auth_users VALUES ('user', 1, 0, 0), ('other', 1, 0, 0);`);
  const session = "test-session";
  base.prepare("INSERT INTO auth_sessions VALUES (?, 'user', 'app', ?)").run(createHash("sha256").update(session).digest("hex"), Date.now() + 60_000);
  let db = createPasskeyStore(file);
  const key: PasskeyRecord = { id: "credential", userId: "user", publicKey: Buffer.from([1, 2]), counter: 1,
    transports: ["internal"], name: "Laptop", createdAt: 1, deviceType: "singleDevice", backedUp: false };
  try {
    const handle = db.userHandle("user");
    assert.equal(db.userHandle("user"), handle);
    assert.equal(db.add(key, "wrong-session"), false);
    assert.equal(db.add(key, session), true);
    assert.equal(db.add(key, session), false);
    db.close();
    db = createPasskeyStore(file);
    assert.deepEqual(db.find(key.id), key);
    const wrong = db.issueChallenge("register", "a", "user", session, 1000);
    assert.equal(db.consumeChallenge(wrong, "register", "other", session, 1001), null);
    assert.equal(db.consumeChallenge(wrong, "register", "user", session, 1001), null);
    const expired = db.issueChallenge("login", "b", undefined, undefined, 1000);
    assert.equal(db.consumeChallenge(expired, "login", undefined, undefined, 121000), null);
    const challenge = db.issueChallenge("register", "c", "user", session, 1000);
    assert.equal(db.consumeChallenge(challenge, "register", "user", session, 1001), "c");
    assert.equal(db.consumeChallenge(challenge, "register", "user", session, 1002), null);
    const proof = db.finishAuthentication(key, 2, false, 1000)!;
    assert.equal(db.finishAuthentication(key, 2, false, 1001), null);
    assert.equal(db.consumeProof(proof, 1002), "user");
    assert.equal(db.consumeProof(proof, 1003), null);
    const next = db.find(key.id)!;
    const stale = db.finishAuthentication(next, 3, false, 1000)!;
    assert.equal(db.consumeProof(stale, 121000), null);
    const disabled = db.finishAuthentication(db.find(key.id)!, 4, false, 1000)!;
    base.prepare("UPDATE auth_users SET active = 0 WHERE id = 'user'").run();
    assert.equal(db.consumeProof(disabled, 1001), null);
    assert.equal(db.finishAuthentication(db.find(key.id)!, 5, false, 1001), null);
    base.prepare("UPDATE auth_users SET active = 1 WHERE id = 'user'").run();
    const revoked = db.finishAuthentication(db.find(key.id)!, 5, false, 1000)!;
    assert.equal(db.remove("other", key.id, session), false);
    assert.equal(db.remove("user", key.id, session), true);
    assert.equal(db.consumeProof(revoked, 1001), null);
  } finally {
    db.close(); base.close();
    for (const suffix of ["", "-wal", "-shm"]) rmSync(file + suffix, { force: true });
  }
});

test("real signed assertions require matching origin, challenge, user handle and UV", async () => {
  const { privateKey, publicKey } = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
  const jwk = publicKey.export({ format: "jwk" });
  const cose = Buffer.concat([Buffer.from("a5010203262001215820", "hex"), Buffer.from(jwk.x!, "base64url"),
    Buffer.from("225820", "hex"), Buffer.from(jwk.y!, "base64url")]);
  const id = randomBytes(32).toString("base64url");
  const handle = randomBytes(32).toString("base64url");
  const challenge = randomBytes(32).toString("base64url");
  const key: PasskeyRecord = { id, userId: "user", publicKey: cose, counter: 1, transports: [],
    name: "key", createdAt: 1, deviceType: "singleDevice", backedUp: false };
  function assertion(origin: string, flags: number, counter: number, crossOrigin = false): AuthenticationResponseJSON {
    const client = Buffer.from(JSON.stringify({ type: "webauthn.get", challenge, origin, crossOrigin }));
    const auth = Buffer.alloc(37);
    createHash("sha256").update("example.com").digest().copy(auth);
    auth[32] = flags;
    auth.writeUInt32BE(counter, 33);
    const signature = sign("sha256", Buffer.concat([auth, createHash("sha256").update(client).digest()]), privateKey);
    return { id, rawId: id, type: "public-key", clientExtensionResults: {}, response: {
      clientDataJSON: client.toString("base64url"), authenticatorData: auth.toString("base64url"),
      signature: signature.toString("base64url"), userHandle: handle,
    } };
  }
  const valid = assertion("https://example.com", 0x05, 2);
  assert.equal((await verifyPasskeyAssertion(valid, key, handle, challenge, "https://example.com", "example.com"))?.newCounter, 2);
  assert.equal(await verifyPasskeyAssertion(valid, key, "wrong", challenge, "https://example.com", "example.com"), null);
  assert.equal(await verifyPasskeyAssertion(valid, key, handle, "wrong", "https://example.com", "example.com"), null);
  assert.equal(await verifyPasskeyAssertion(assertion("https://evil.com", 0x05, 2), key, handle, challenge, "https://example.com", "example.com"), null);
  assert.equal(await verifyPasskeyAssertion(assertion("https://example.com", 0x01, 2), key, handle, challenge, "https://example.com", "example.com"), null);
  assert.equal(await verifyPasskeyAssertion(assertion("https://example.com", 0x05, 1), key, handle, challenge, "https://example.com", "example.com"), null);
  assert.equal(await verifyPasskeyAssertion(assertion("https://example.com", 0x05, 2, true), key, handle, challenge, "https://example.com", "example.com"), null);
  assert.equal(await verifyPasskeyAssertion({ ...valid, response: { ...valid.response, signature: Buffer.alloc(64).toString("base64url") } },
    key, handle, challenge, "https://example.com", "example.com"), null);
});

test("registration validates authenticator data, origin, challenge and user verification", async () => {
  const { publicKey } = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
  const jwk = publicKey.export({ format: "jwk" });
  const cose = Buffer.concat([Buffer.from("a5010203262001215820", "hex"), Buffer.from(jwk.x!, "base64url"),
    Buffer.from("225820", "hex"), Buffer.from(jwk.y!, "base64url")]);
  const id = randomBytes(32);
  const challenge = randomBytes(32).toString("base64url");
  function registration(origin: string, flags: number, crossOrigin = false): RegistrationResponseJSON {
    const client = Buffer.from(JSON.stringify({ type: "webauthn.create", challenge, origin, crossOrigin }));
    const auth = Buffer.concat([createHash("sha256").update("example.com").digest(), Buffer.from([flags]),
      Buffer.alloc(4), Buffer.alloc(16), Buffer.from([0, id.length]), id, cose]);
    const attestation = Buffer.concat([Buffer.from("a363666d74646e6f6e656761747453746d74a068617574684461746158", "hex"),
      Buffer.from([auth.length]), auth]);
    return { id: id.toString("base64url"), rawId: id.toString("base64url"), type: "public-key", clientExtensionResults: {},
      response: { clientDataJSON: client.toString("base64url"), attestationObject: attestation.toString("base64url") } };
  }
  const valid = registration("https://example.com", 0x45);
  assert.equal((await verifyPasskeyRegistration(valid, challenge, "https://example.com", "example.com"))?.credential.id, valid.id);
  assert.equal(await verifyPasskeyRegistration(valid, "wrong", "https://example.com", "example.com"), null);
  assert.equal(await verifyPasskeyRegistration(registration("https://evil.com", 0x45), challenge, "https://example.com", "example.com"), null);
  assert.equal(await verifyPasskeyRegistration(registration("https://example.com", 0x41), challenge, "https://example.com", "example.com"), null);
  assert.equal(await verifyPasskeyRegistration(registration("https://example.com", 0x45, true), challenge, "https://example.com", "example.com"), null);
});
