/**
 * NIP-59 gift wrap for a reconnect invitation. Relays store the outer event; they see the
 * recipient key and the time, not the invitation and not the sender. The invitation inside
 * is the same signed `p2p1:` offer or answer the live rendezvous already carries. Chat text
 * is never wrapped.
 */
import { schnorr } from "@noble/curves/secp256k1.js";
import { hkdf } from "@noble/hashes/hkdf.js";
import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex, randomBytes } from "@noble/hashes/utils.js";
import { signEvent, verifyEvent, type NostrEvent } from "./nostr";
import { conversationKey, nip44Decrypt, nip44Encrypt, publicKeyHex } from "./nip44";

export const GIFT_WRAP_KIND = 1059;
export const GIFT_WRAP_TTL_MS = 10 * 60 * 1000;

const INFO = new TextEncoder().encode("p2p-messenger/giftwrap/v1");

export interface WrapPayload {
  k: "offer" | "answer";
  inv: string;
  from: string;
}

/** Stable Nostr key for this identity. Not the Ed25519 identity key. */
export function giftWrapSecret(identitySecret: Uint8Array): Uint8Array {
  for (let counter = 0; counter < 8; counter++) {
    const secret = hkdf(sha256, identitySecret, Uint8Array.of(counter), INFO, 32);
    try {
      schnorr.getPublicKey(secret);
      return secret;
    } catch {
      secret.fill(0);
    }
  }
  throw new Error("Could not derive a gift-wrap key.");
}

export function giftWrapPublic(identitySecret: Uint8Array): string {
  const secret = giftWrapSecret(identitySecret);
  const pub = publicKeyHex(secret);
  secret.fill(0);
  return pub;
}

function rumor(payload: WrapPayload, senderPub: string, createdAt: number): Record<string, unknown> {
  const base = {
    pubkey: senderPub,
    created_at: createdAt,
    kind: 25051,
    tags: [] as string[][],
    content: JSON.stringify(payload),
  };
  const id = bytesToHex(sha256(new TextEncoder().encode(JSON.stringify([0, base.pubkey, base.created_at, base.kind, base.tags, base.content]))));
  return { ...base, id };
}

export function wrapInvitation(senderSecret: Uint8Array, recipientPub: string, payload: WrapPayload, nowMs = Date.now()): NostrEvent {
  if (!/^[0-9a-f]{64}$/.test(recipientPub)) throw new Error("Recipient gift-wrap key is malformed.");
  if ((payload.k !== "offer" && payload.k !== "answer") || !payload.inv.startsWith("p2p1:") || payload.inv.length > 20_000) {
    throw new Error("Only a signed reconnect invitation can be wrapped.");
  }
  const created = Math.floor(nowMs / 1000);
  const senderPub = publicKeyHex(senderSecret);
  const sealed = signEvent(13, [], nip44Encrypt(JSON.stringify(rumor(payload, senderPub, created)), conversationKey(senderSecret, recipientPub)), created, senderSecret.slice());
  const wrapSecret = randomBytes(32);
  return signEvent(GIFT_WRAP_KIND, [["p", recipientPub]], nip44Encrypt(JSON.stringify(sealed), conversationKey(wrapSecret, recipientPub)), created, wrapSecret);
}

export function unwrapInvitation(recipientSecret: Uint8Array, event: NostrEvent, nowMs = Date.now()): { payload: WrapPayload; senderPub: string } {
  if (!verifyEvent(event) || event.kind !== GIFT_WRAP_KIND) throw new Error("Not a gift wrap.");
  if (Math.abs(nowMs / 1000 - event.created_at) * 1000 > GIFT_WRAP_TTL_MS + 60_000) throw new Error("Gift wrap expired.");
  const recipientPub = publicKeyHex(recipientSecret);
  if (!event.tags.some((t) => t[0] === "p" && t[1] === recipientPub)) throw new Error("Gift wrap is for someone else.");
  const seal = JSON.parse(nip44Decrypt(event.content, conversationKey(recipientSecret, event.pubkey))) as NostrEvent;
  if (!verifyEvent(seal) || seal.kind !== 13 || seal.tags.length !== 0) throw new Error("Gift wrap seal is invalid.");
  const opened = JSON.parse(nip44Decrypt(seal.content, conversationKey(recipientSecret, seal.pubkey))) as Record<string, unknown>;
  if (opened.pubkey !== seal.pubkey) throw new Error("Gift wrap sender does not match the seal.");
  const payload = JSON.parse(String(opened.content)) as WrapPayload;
  if ((payload.k !== "offer" && payload.k !== "answer") || typeof payload.inv !== "string" || !payload.inv.startsWith("p2p1:") || typeof payload.from !== "string") {
    throw new Error("Gift wrap does not contain a reconnect invitation.");
  }
  return { payload, senderPub: seal.pubkey };
}

export function isGiftWrapPublic(value: unknown): value is string {
  return typeof value === "string" && /^[0-9a-f]{64}$/.test(value);
}
