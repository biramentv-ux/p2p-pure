import { describe, expect, it } from "vitest";
import { deriveIdentityKeyPair } from "../../src/identity/keypair";
import { isIceCandidateFrame, signIceCandidate, verifyIceCandidate } from "../../src/p2p/iceTrickle";

const keys = deriveIdentityKeyPair(new Uint8Array(64).fill(3));
const other = deriveIdentityKeyPair(new Uint8Array(64).fill(9));
const nonce = new Uint8Array(16).fill(4);

describe("signed trickle candidates", () => {
  it("accepts a candidate signed by the invitation identity for that nonce", () => {
    const frame = signIceCandidate(keys, nonce, {
      candidate: "candidate:1 1 UDP 2122252543 192.0.2.1 5000 typ host",
      sdpMid: "0",
      sdpMLineIndex: 0,
    });
    expect(isIceCandidateFrame(frame)).toBe(true);
    expect(verifyIceCandidate(frame, keys.publicKey, nonce)).toBe(true);
  });

  it("rejects a candidate signed by another key, or bound to another invitation", () => {
    const frame = signIceCandidate(keys, nonce, { candidate: "candidate:1 1 UDP 1 192.0.2.1 9 typ host", sdpMid: "0", sdpMLineIndex: 0 });
    expect(verifyIceCandidate(frame, other.publicKey, nonce)).toBe(false);
    expect(verifyIceCandidate(frame, keys.publicKey, new Uint8Array(16).fill(5))).toBe(false);
    expect(verifyIceCandidate({ ...frame, candidate: frame.candidate + " " }, keys.publicKey, nonce)).toBe(false);
  });
});
