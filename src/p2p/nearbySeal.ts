/**
 * CPace-sealed nearby pairing. The short code never leaves the two devices. The signed
 * invitation is encrypted with the CPace key, so a Bluetooth listener sees only the PAKE
 * messages and ciphertext. Plain signed invitations stay the fallback for an older client.
 *
 * Sound and light answers are too small for this exchange, so those paths stay on the
 * plain compact answer.
 */
import { xchacha20poly1305 } from "@noble/ciphers/chacha.js";
import { hkdf } from "@noble/hashes/hkdf.js";
import { sha256 } from "@noble/hashes/sha2.js";
import { cpaceFinish, cpaceStart, type CpaceState } from "./cpace";
import { base64UrlToBytes, bytesToBase64Url } from "./encoding";

const CI = new TextEncoder().encode("p2p-messenger/nearby/v1");
const INFO = new TextEncoder().encode("invite");

export interface NearbySeal {
  role: "initiator" | "responder";
  msg: Uint8Array;
  state: CpaceState;
}

export function startNearbySeal(code: string, role: "initiator" | "responder", sid: Uint8Array): NearbySeal {
  const prs = new TextEncoder().encode(code.trim().toLowerCase());
  if (prs.length < 4) throw new Error("The nearby code is too short.");
  const started = cpaceStart({ prs, ci: CI, sid });
  return { role, msg: started.msg, state: started.state };
}

export function finishNearbySeal(seal: NearbySeal, peerMsg: Uint8Array): Uint8Array {
  return cpaceFinish(seal.state, peerMsg, seal.role);
}

function inviteKey(isk: Uint8Array): Uint8Array {
  return hkdf(sha256, isk, CI, INFO, 32);
}

export function sealInvitation(isk: Uint8Array, invitation: string): string {
  const nonce = crypto.getRandomValues(new Uint8Array(24));
  const ct = xchacha20poly1305(inviteKey(isk), nonce).encrypt(new TextEncoder().encode(invitation));
  const out = new Uint8Array(nonce.length + ct.length);
  out.set(nonce, 0);
  out.set(ct, nonce.length);
  return `p2pseal1:${bytesToBase64Url(out)}`;
}

export function openInvitation(isk: Uint8Array, sealed: string): string {
  if (!sealed.startsWith("p2pseal1:")) throw new Error("Not a sealed nearby invitation.");
  const raw = base64UrlToBytes(sealed.slice("p2pseal1:".length));
  if (raw.length < 24 + 16) throw new Error("Sealed invitation is truncated.");
  const plain = xchacha20poly1305(inviteKey(isk), raw.slice(0, 24)).decrypt(raw.slice(24));
  const text = new TextDecoder().decode(plain);
  if (!text.startsWith("p2p1:")) throw new Error("Sealed invitation is malformed.");
  return text;
}

export function encodeNearbyFrame(bytes: Uint8Array): string {
  return `p2pcpace1:${bytesToBase64Url(bytes)}`;
}

export function decodeNearbyFrame(text: string): Uint8Array | null {
  if (!text.startsWith("p2pcpace1:")) return null;
  try {
    return base64UrlToBytes(text.slice("p2pcpace1:".length));
  } catch {
    return null;
  }
}
