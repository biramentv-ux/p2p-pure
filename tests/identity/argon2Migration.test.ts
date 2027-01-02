import { beforeEach, describe, expect, it, vi } from "vitest";
import "fake-indexeddb/auto";
import { IDBFactory } from "fake-indexeddb";

vi.mock("../../src/identity/webauthn", async () => {
  const actual = await vi.importActual<typeof import("../../src/identity/webauthn")>("../../src/identity/webauthn");
  return { ...actual, isWebAuthnSupported: vi.fn(() => false) };
});

import { aesKeyFromPassword } from "../../src/identity/atRestCrypto";
import { createIdentity, unlockIdentity } from "../../src/identity/identityService";
import { loadIdentityRecord, saveIdentityRecord } from "../../src/identity/storage";
import { encryptSeed } from "../../src/identity/atRestCrypto";
import { deriveIdentityKeyPair } from "../../src/identity/keypair";
import { mnemonicToSeed } from "../../src/identity/mnemonic";
import { publicKeyToDidKey } from "../../src/identity/didKey";

beforeEach(() => {
  // @ts-expect-error fresh factory
  globalThis.indexedDB = new IDBFactory();
});

describe("Argon2id password unlock", () => {
  it("stores a new password identity with Argon2id and unlocks it", async () => {
    const created = await createIdentity("correct horse battery staple", { skipPasskey: true });
    const record = await loadIdentityRecord();
    expect(record?.kdf).toBe("argon2id");
    const unlocked = await unlockIdentity("correct horse battery staple");
    expect(unlocked.did).toBe(created.identity.did);
  });

  it("opens a PBKDF2 record and rewraps it with Argon2id", async () => {
    const mnemonic = (await createIdentity("correct horse battery staple", { skipPasskey: true })).mnemonic;
    const seed = mnemonicToSeed(mnemonic);
    const keyPair = deriveIdentityKeyPair(seed);
    const salt = new Uint8Array(16).fill(7);
    const wrapped = await encryptSeed(seed, await aesKeyFromPassword("correct horse battery staple", salt, "pbkdf2-sha256"));
    await saveIdentityRecord({
      did: publicKeyToDidKey(keyPair.publicKey),
      publicKey: keyPair.publicKey,
      encryptedSeed: wrapped.ciphertext,
      nonce: wrapped.nonce,
      unlockMethod: "password",
      kdfSalt: salt,
      createdAt: Date.now(),
    });

    const unlocked = await unlockIdentity("correct horse battery staple");
    expect(unlocked.did).toBe(publicKeyToDidKey(keyPair.publicKey));
    const after = await loadIdentityRecord();
    expect(after?.kdf).toBe("argon2id");
    const again = await unlockIdentity("correct horse battery staple");
    expect(again.did).toBe(unlocked.did);
  });
});
