/**
 * Hybrid post-quantum handshake (Н4): ML-KEM-768 next to the existing X25519 invitation.
 *
 * The offer carries the encapsulation key and the answer carries the ciphertext, both inside
 * the signed SDP as `a=x-p2p-kem:` lines. A signature failure rejects a stripped or swapped
 * key. WebRTC never sees those lines (`stripNativeLines`).
 *
 * Sound and light answers are too small for the 1088-byte ciphertext, so those paths stay
 * classical. An old client that does not understand the line still connects: if the answer
 * has no ciphertext, both sides derive the classical root.
 *
 * Authentication stays Ed25519. SPQR (a second ratchet after the handshake) is not in this
 * change; see docs/THREAT_MODEL.md.
 */
import { ml_kem768 } from "@noble/post-quantum/ml-kem.js";
import { base64UrlToBytes, bytesToBase64Url } from "./encoding";

export const KEM_PUBLIC_BYTES = 1184;
export const KEM_CIPHERTEXT_BYTES = 1088;
export const KEM_SECRET_BYTES = 32;

const LINE = /^a=x-p2p-kem:1 ([A-Za-z0-9_-]+)\r?$/;

export interface KemKeyPair {
  publicKey: Uint8Array;
  secretKey: Uint8Array;
}

export function createKemKeyPair(): KemKeyPair {
  const keys = ml_kem768.keygen();
  return { publicKey: keys.publicKey, secretKey: keys.secretKey };
}

function appendLine(sdp: string, payload: Uint8Array): string {
  const nl = sdp.includes("\r\n") ? "\r\n" : "\n";
  const trimmed = sdp.endsWith(nl) ? sdp : sdp + nl;
  return `${trimmed}a=x-p2p-kem:1 ${bytesToBase64Url(payload)}${nl}`;
}

function readLine(sdp: string, expected: number): Uint8Array | null {
  for (const line of sdp.split(/\n/)) {
    const match = LINE.exec(line);
    if (!match) continue;
    try {
      const bytes = base64UrlToBytes(match[1]);
      return bytes.length === expected ? bytes : null;
    } catch {
      return null;
    }
  }
  return null;
}

export function withKemOffer(sdp: string, publicKey: Uint8Array): string {
  if (publicKey.length !== KEM_PUBLIC_BYTES) throw new Error("ML-KEM public key must be 1184 bytes.");
  return appendLine(sdp, publicKey);
}

export function withKemAnswer(sdp: string, ciphertext: Uint8Array): string {
  if (ciphertext.length !== KEM_CIPHERTEXT_BYTES) throw new Error("ML-KEM ciphertext must be 1088 bytes.");
  return appendLine(sdp, ciphertext);
}

export function readKemOffer(sdp: string): Uint8Array | null {
  return readLine(sdp, KEM_PUBLIC_BYTES);
}

export function readKemAnswer(sdp: string): Uint8Array | null {
  return readLine(sdp, KEM_CIPHERTEXT_BYTES);
}

export function encapsulateKem(publicKey: Uint8Array): { ciphertext: Uint8Array; secret: Uint8Array } {
  const out = ml_kem768.encapsulate(publicKey);
  return { ciphertext: out.cipherText, secret: out.sharedSecret };
}

export function decapsulateKem(secretKey: Uint8Array, ciphertext: Uint8Array): Uint8Array {
  return ml_kem768.decapsulate(ciphertext, secretKey);
}

/**
 * Shared secret for this offer/answer pair, or null when the answer has no ciphertext
 * (classical fallback). Throws if the answer carries a ciphertext the offer cannot open.
 */
export function kemSecretForAnswer(offerSdp: string, answerSdp: string, offerSecretKey: Uint8Array | null): Uint8Array | null {
  const ciphertext = readKemAnswer(answerSdp);
  if (!ciphertext) return null;
  if (!readKemOffer(offerSdp) || !offerSecretKey) {
    throw new Error("The answer has a post-quantum ciphertext, but this offer has no key.");
  }
  return decapsulateKem(offerSecretKey, ciphertext);
}

/** Responder side: encapsulate to the offer key when the answer can carry the ciphertext. */
export function kemSecretForOffer(offerSdp: string, answerSdp: string): { answerSdp: string; secret: Uint8Array } | null {
  const publicKey = readKemOffer(offerSdp);
  if (!publicKey) return null;
  const { ciphertext, secret } = encapsulateKem(publicKey);
  return { answerSdp: withKemAnswer(answerSdp, ciphertext), secret };
}
