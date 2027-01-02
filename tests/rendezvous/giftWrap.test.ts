import { describe, expect, it } from "vitest";
import { hexToBytes } from "@noble/hashes/utils.js";
import { conversationKey, nip44Decrypt, nip44Encrypt } from "../../src/rendezvous/nip44";
import { giftWrapPublic, giftWrapSecret, unwrapInvitation, wrapInvitation } from "../../src/rendezvous/giftWrap";

describe("NIP-44", () => {
  it("matches the published conversation-key and payload vectors", () => {
    const sec = hexToBytes("315e59ff51cb9209768cf7da80791ddcaae56ac9775eb25b6dee1234bc5d2268");
    expect(Buffer.from(conversationKey(sec, "c2f9d9948dc8c7c38321e4b85c8558872eafa0641cd269db76848a6073e69133")).toString("hex")).toBe(
      "3dfef0ce2a4d80a25e7a328accf73448ef67096f65f79588e358d9a0eb9013f1",
    );
    const key = hexToBytes("c41c775356fd92eadc63ff5a0dc1da211b268cbea22316767095b2871ea1412d");
    const nonce = hexToBytes("0000000000000000000000000000000000000000000000000000000000000001");
    const payload = nip44Encrypt("a", key, nonce);
    expect(payload).toBe("AgAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAABee0G5VSK0/9YypIObAtDKfYEAjD35uVkHyB0F4DwrcNaCXlCWZKaArsGrY6M9wnuTMxWfp1RTN9Xga8no+kF5Vsb");
    expect(nip44Decrypt(payload, key)).toBe("a");
  });
});

describe("gift wrap reconnect invitation", () => {
  it("opens only for the recipient and carries no chat text", () => {
    const alice = giftWrapSecret(new Uint8Array(32).fill(3));
    const bob = giftWrapSecret(new Uint8Array(32).fill(9));
    const bobPub = giftWrapPublic(new Uint8Array(32).fill(9));
    const inv = "p2p1:abc";
    const wrap = wrapInvitation(alice, bobPub, { k: "offer", inv, from: "did:key:alice" });
    expect(wrap.kind).toBe(1059);
    expect(wrap.content).not.toContain("p2p1:");
    expect(wrap.content).not.toContain("did:key:alice");
    const opened = unwrapInvitation(bob, wrap);
    expect(opened.payload).toEqual({ k: "offer", inv, from: "did:key:alice" });
    expect(opened.senderPub).toBe(giftWrapPublic(new Uint8Array(32).fill(3)));
    expect(() => unwrapInvitation(alice, wrap)).toThrow();
  });

  it("refuses to wrap chat plaintext", () => {
    const alice = giftWrapSecret(new Uint8Array(32).fill(3));
    const bobPub = giftWrapPublic(new Uint8Array(32).fill(9));
    expect(() => wrapInvitation(alice, bobPub, { k: "offer", inv: "здравей", from: "did:key:alice" })).toThrow(/invitation/);
  });
});
