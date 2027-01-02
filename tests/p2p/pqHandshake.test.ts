import { describe, expect, it } from "vitest";
import { deriveIdentityKeyPair } from "../../src/identity/keypair";
import { generateMnemonic12, mnemonicToSeed } from "../../src/identity/mnemonic";
import { createInvitation, encodeInvitation } from "../../src/p2p/invitation";
import { stripNativeLines } from "../../src/native/endpoint";
import {
  createKemKeyPair,
  encapsulateKem,
  kemSecretForAnswer,
  kemSecretForOffer,
  readKemAnswer,
  readKemOffer,
  withKemOffer,
} from "../../src/p2p/pqHandshake";
import { createEphemeralKeyPair, SecureSession } from "../../src/p2p/secureSession";

const alice = deriveIdentityKeyPair(mnemonicToSeed(generateMnemonic12()));
const bob = deriveIdentityKeyPair(mnemonicToSeed(generateMnemonic12()));

describe("hybrid ML-KEM handshake", () => {
  it("mixes the same ML-KEM secret into both session roots", async () => {
    const kem = createKemKeyPair();
    const offerSdp = withKemOffer("v=0\r\n", kem.publicKey);
    const hybrid = kemSecretForOffer(offerSdp, "v=0\r\n");
    expect(hybrid).not.toBeNull();
    const opened = kemSecretForAnswer(offerSdp, hybrid!.answerSdp, kem.secretKey);
    expect(opened).toEqual(hybrid!.secret);

    const ephA = createEphemeralKeyPair();
    const ephB = createEphemeralKeyPair();
    const initiator = SecureSession.derive({
      role: "initiator",
      myIdentity: alice,
      myEphemeral: ephA,
      peerIdentityPublicKey: bob.publicKey,
      peerEphemeralPublicKey: ephB.publicKey,
      kemSecret: opened!,
    });
    const responder = SecureSession.derive({
      role: "responder",
      myIdentity: bob,
      myEphemeral: ephB,
      peerIdentityPublicKey: alice.publicKey,
      peerEphemeralPublicKey: ephA.publicKey,
      kemSecret: hybrid!.secret,
    });
    expect(await responder.open(await initiator.seal("квантово"))).toBe("квантово");
  });

  it("stays classical when the answer has no ciphertext", () => {
    const kem = createKemKeyPair();
    const offerSdp = withKemOffer("v=0\r\n", kem.publicKey);
    expect(readKemOffer(offerSdp)).toEqual(kem.publicKey);
    expect(readKemAnswer("v=0\r\n")).toBeNull();
    expect(kemSecretForAnswer(offerSdp, "v=0\r\n", kem.secretKey)).toBeNull();
  });

  it("does not open a ciphertext with the wrong offer key", () => {
    const kem = createKemKeyPair();
    const other = createKemKeyPair();
    const offerSdp = withKemOffer("v=0\r\n", kem.publicKey);
    const { ciphertext } = encapsulateKem(kem.publicKey);
    const answerSdp = `v=0\r\na=x-p2p-kem:1 ${Buffer.from(ciphertext).toString("base64url")}\r\n`;
    const wrong = kemSecretForAnswer(offerSdp, answerSdp, other.secretKey);
    const right = kemSecretForAnswer(offerSdp, answerSdp, kem.secretKey);
    expect(wrong).not.toEqual(right);
  });

  it("keeps the signed invitation readable and hides the KEM line from WebRTC", async () => {
    const kem = createKemKeyPair();
    const eph = createEphemeralKeyPair();
    const sdp = withKemOffer("v=0\r\no=- 1 1 IN IP4 127.0.0.1\r\ns=-\r\nt=0 0\r\n", kem.publicKey);
    const payload = await encodeInvitation(createInvitation("offer", sdp, alice, eph.publicKey));
    expect(payload.startsWith("p2p1:")).toBe(true);
    expect(stripNativeLines(sdp)).not.toContain("x-p2p-kem");
    // QR capacity at error level M is 2331 bytes. A hybrid offer must still fit, or the
    // connect screen would have to drop the post-quantum key.
    expect(payload.length).toBeLessThan(2331);
  });
});
