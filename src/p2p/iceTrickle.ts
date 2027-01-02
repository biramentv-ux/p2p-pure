/**
 * Signed trickle ICE candidates for channels that stay open during the handshake
 * (demo room, Nostr rendezvous, and the encrypted call session).
 *
 * QR, sound, light, Bluetooth and the one-shot short code still carry every candidate
 * inside the signed invitation: those channels cannot deliver later candidates.
 * A candidate frame is bound to the invitation nonce and signed by the same identity
 * key, so a relay cannot inject a candidate the peer did not send.
 */
import { sign, verify } from "../identity/keypair";
import type { Ed25519KeyPair } from "../identity/types";
import { base64UrlToBytes, bytesToBase64Url } from "./encoding";

export const ICE_FRAME_TYPE = "ice";
const DOMAIN = new TextEncoder().encode("p2p-messenger/ice-candidate/v1\n");
const MAX_CANDIDATE_CHARS = 512;

export interface IceCandidateFrame {
  t: typeof ICE_FRAME_TYPE;
  /** Invitation nonce this candidate belongs to, base64url. */
  nonce: string;
  candidate: string;
  sdpMid: string | null;
  sdpMLineIndex: number | null;
  sig: string;
}

function payloadBytes(nonce: string, candidate: string, sdpMid: string | null, sdpMLineIndex: number | null): Uint8Array {
  const text = `${nonce}\n${candidate}\n${sdpMid ?? ""}\n${sdpMLineIndex ?? ""}`;
  const body = new TextEncoder().encode(text);
  const out = new Uint8Array(DOMAIN.length + body.length);
  out.set(DOMAIN, 0);
  out.set(body, DOMAIN.length);
  return out;
}

export function signIceCandidate(
  keys: Ed25519KeyPair,
  nonce: Uint8Array,
  candidate: { candidate: string; sdpMid: string | null; sdpMLineIndex: number | null },
): IceCandidateFrame {
  const nonceText = bytesToBase64Url(nonce);
  const signature = sign(payloadBytes(nonceText, candidate.candidate, candidate.sdpMid, candidate.sdpMLineIndex), keys);
  return {
    t: ICE_FRAME_TYPE,
    nonce: nonceText,
    candidate: candidate.candidate,
    sdpMid: candidate.sdpMid,
    sdpMLineIndex: candidate.sdpMLineIndex,
    sig: bytesToBase64Url(signature),
  };
}

export function isIceCandidateFrame(value: unknown): value is IceCandidateFrame {
  if (typeof value !== "object" || value === null) return false;
  const v = value as Record<string, unknown>;
  return (
    v.t === ICE_FRAME_TYPE &&
    typeof v.nonce === "string" &&
    typeof v.candidate === "string" &&
    v.candidate.length > 0 &&
    v.candidate.length <= MAX_CANDIDATE_CHARS &&
    (v.sdpMid === null || typeof v.sdpMid === "string") &&
    (v.sdpMLineIndex === null || (typeof v.sdpMLineIndex === "number" && Number.isInteger(v.sdpMLineIndex))) &&
    typeof v.sig === "string"
  );
}

/** True only when the signature matches this identity and this invitation nonce. */
export function verifyIceCandidate(frame: IceCandidateFrame, publicKey: Uint8Array, expectedNonce: Uint8Array): boolean {
  let nonce: Uint8Array;
  let signature: Uint8Array;
  try {
    nonce = base64UrlToBytes(frame.nonce);
    signature = base64UrlToBytes(frame.sig);
  } catch {
    return false;
  }
  if (nonce.length !== expectedNonce.length) return false;
  for (let i = 0; i < nonce.length; i++) if (nonce[i] !== expectedNonce[i]) return false;
  try {
    return verify(signature, payloadBytes(frame.nonce, frame.candidate, frame.sdpMid, frame.sdpMLineIndex), publicKey);
  } catch {
    return false;
  }
}
