/**
 * NIP-44 v2 payload encryption, used only to wrap reconnect invitations (NIP-59).
 * Chat messages stay on the Double Ratchet. This has no forward secrecy.
 */
import { secp256k1 } from "@noble/curves/secp256k1.js";
import { hmac } from "@noble/hashes/hmac.js";
import { sha256 } from "@noble/hashes/sha2.js";
import { chacha20 } from "@noble/ciphers/chacha.js";
import { bytesToHex, hexToBytes } from "@noble/hashes/utils.js";

const SALT = new TextEncoder().encode("nip44-v2");
const MIN_PLAINTEXT = 1;
const MAX_PLAINTEXT = 0xffffffff;

export class Nip44Error extends Error {
  constructor(message: string) {
    super(message);
    this.name = "Nip44Error";
  }
}

function concat(...parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let off = 0;
  for (const part of parts) {
    out.set(part, off);
    off += part.length;
  }
  return out;
}

function equal(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a[i] ^ b[i];
  return diff === 0;
}

/** Unhashed 32-byte x coordinate of the ECDH point, then HKDF-extract with salt nip44-v2. */
export function conversationKey(secretKey: Uint8Array, publicKeyHex: string): Uint8Array {
  if (secretKey.length !== 32) throw new Nip44Error("invalid secret key");
  const pub = hexToBytes(publicKeyHex.length === 64 ? `02${publicKeyHex}` : publicKeyHex);
  const shared = secp256k1.getSharedSecret(secretKey, pub, true);
  const x = shared.length === 33 ? shared.slice(1) : shared;
  if (x.length !== 32) throw new Nip44Error("invalid shared secret");
  return hmac(sha256, SALT, x);
}

export function calcPaddedLen(unpadded: number): number {
  if (unpadded <= 32) return 32;
  const nextPower = 1 << (Math.floor(Math.log2(unpadded - 1)) + 1);
  const chunk = nextPower <= 256 ? 32 : nextPower / 8;
  return chunk * (Math.floor((unpadded - 1) / chunk) + 1);
}

function pad(plaintext: string): Uint8Array {
  const bytes = new TextEncoder().encode(plaintext);
  if (bytes.length < MIN_PLAINTEXT || bytes.length > MAX_PLAINTEXT) throw new Nip44Error("invalid plaintext length");
  const prefix = bytes.length >= 65536 ? 6 : 2;
  const out = new Uint8Array(prefix + calcPaddedLen(bytes.length));
  if (prefix === 6) {
    new DataView(out.buffer).setUint32(2, bytes.length);
  } else {
    new DataView(out.buffer).setUint16(0, bytes.length);
  }
  out.set(bytes, prefix);
  return out;
}

function unpad(padded: Uint8Array): string {
  if (padded.length < 2) throw new Nip44Error("invalid padding");
  const view = new DataView(padded.buffer, padded.byteOffset, padded.byteLength);
  const first = view.getUint16(0);
  const prefix = first === 0 ? 6 : 2;
  if (padded.length < prefix) throw new Nip44Error("invalid padding");
  const len = first === 0 ? view.getUint32(2) : first;
  if (first === 0 && len < 65536) throw new Nip44Error("invalid padding");
  if (len === 0 || padded.length !== prefix + calcPaddedLen(len)) throw new Nip44Error("invalid padding");
  const text = padded.slice(prefix, prefix + len);
  if (text.length !== len) throw new Nip44Error("invalid padding");
  for (let i = prefix + len; i < padded.length; i++) {
    if (padded[i] !== 0) throw new Nip44Error("invalid padding");
  }
  return new TextDecoder().decode(text);
}

function messageKeys(conversation: Uint8Array, nonce: Uint8Array): { chachaKey: Uint8Array; chachaNonce: Uint8Array; hmacKey: Uint8Array } {
  if (conversation.length !== 32 || nonce.length !== 32) throw new Nip44Error("invalid key length");
  const expanded = hkdfExpand(conversation, nonce, 76);
  return { chachaKey: expanded.slice(0, 32), chachaNonce: expanded.slice(32, 44), hmacKey: expanded.slice(44, 76) };
}

/** HKDF-expand only. conversation_key is already the PRK. */
function hkdfExpand(prk: Uint8Array, info: Uint8Array, length: number): Uint8Array {
  const out = new Uint8Array(length);
  let prev = new Uint8Array(0);
  let offset = 0;
  for (let i = 1; offset < length; i++) {
    prev = hmac(sha256, prk, concat(prev, info, Uint8Array.of(i)));
    out.set(prev.subarray(0, Math.min(prev.length, length - offset)), offset);
    offset += prev.length;
  }
  return out;
}

export function nip44Encrypt(plaintext: string, conversation: Uint8Array, nonce: Uint8Array = crypto.getRandomValues(new Uint8Array(32))): string {
  const { chachaKey, chachaNonce, hmacKey } = messageKeys(conversation, nonce);
  const ciphertext = chacha20(chachaKey, chachaNonce, pad(plaintext));
  const mac = hmac(sha256, hmacKey, concat(nonce, ciphertext));
  const raw = concat(Uint8Array.of(2), nonce, ciphertext, mac);
  let bin = "";
  for (const b of raw) bin += String.fromCharCode(b);
  return btoa(bin);
}

export function nip44Decrypt(payload: string, conversation: Uint8Array): string {
  if (!payload || payload[0] === "#") throw new Nip44Error("unknown version");
  if (payload.length < 132) throw new Nip44Error("invalid payload size");
  let raw: Uint8Array;
  try {
    const bin = atob(payload);
    raw = Uint8Array.from(bin, (c) => c.charCodeAt(0));
  } catch {
    throw new Nip44Error("invalid base64");
  }
  if (raw.length < 99 || raw[0] !== 2) throw new Nip44Error("unknown version");
  const nonce = raw.slice(1, 33);
  const mac = raw.slice(raw.length - 32);
  const ciphertext = raw.slice(33, raw.length - 32);
  const { chachaKey, chachaNonce, hmacKey } = messageKeys(conversation, nonce);
  const calculated = hmac(sha256, hmacKey, concat(nonce, ciphertext));
  if (!equal(calculated, mac)) throw new Nip44Error("invalid MAC");
  return unpad(chacha20(chachaKey, chachaNonce, ciphertext));
}

export function publicKeyHex(secretKey: Uint8Array): string {
  return bytesToHex(secp256k1.getPublicKey(secretKey, true)).slice(2);
}
