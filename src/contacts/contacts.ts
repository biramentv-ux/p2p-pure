/**
 * Local contact book, encrypted at rest. A contact is `verified` only after both sides
 * compared the safety code and the user confirmed. The only unverified contacts stored are
 * the ones made through an introduction (src/intro): they carry `introducedBy` and stay
 * unverified until the safety code is compared.
 *
 * Storage (DB v5, store `contactsSealed`): one row per contact, `{ id, iv, ct }`.
 *   - `id`  = hex HMAC-SHA-256(macKey, did). The DID itself is not visible; only someone with
 *             the key can test whether a given DID is in the book. Every lookup in the app
 *             starts from a DID it already has, so the HMAC is enough for get/put/delete.
 *   - `ct`  = AES-256-GCM over the whole JSON record (DID, public key, name, verified flag,
 *             timestamps), 12-byte random IV, AAD = "p2p-contacts/v1|contactsSealed|<id>",
 *             so a row cannot be moved under another id.
 * Both keys are derived with HKDF (WebCrypto) from the history key, which itself only exists
 * in memory after unlock. While locked every call throws ContactsLockedError.
 *
 * The pre-v5 plaintext store `contacts` is migrated by `unlockContacts` on the first unlock:
 * rows are encrypted, then written to the sealed store and deleted from the plaintext store
 * in one transaction, so a crash leaves either the old or the new copy, never neither.
 */
import { asBufferSource } from "../identity/bufferUtils";
import { STORE_CONTACTS, STORE_CONTACTS_SEALED, openDatabase, withStore } from "../db/database";
import { base64UrlToBytes, bytesToBase64Url } from "../p2p/encoding";
import { validDisappearMs } from "../history/disappearing";
import { parseVouch, type Vouch } from "../trust/vouch";

export interface Contact {
  did: string;
  publicKey: Uint8Array;
  name: string;
  verified: boolean;
  verifiedAt?: number;
  addedAt: number;
  /** Set when a mutual contact introduced this person (M8): who vouched for the key. */
  introducedBy?: IntroducedBy;
  /** Disappearing messages for this chat, in ms (history/disappearing.ts). Absent = off. */
  disappearMs?: number;
  /** When that timer was last set (by either person): the later setting wins on both sides. */
  disappearAt?: number;
  /** П7: this is the new key of an earlier contact (docs/KEY-CONTINUITY.md). */
  succeeds?: KeyChange;
  /** П7: this contact has a new key now; `did` is the new contact. */
  replacedBy?: KeyChange;
  /** П7: signed statements this contact gave me ("you are the new key of <old>"), to show others. */
  vouchesForMe?: Vouch[];
  /** Nostr public key this contact uses for gift-wrapped reconnect invitations. */
  nostrPub?: string;
}

/** One side of a key change: the other contact, and who confirmed it (names, as I saw them). */
export interface KeyChange {
  did: string;
  name: string;
  at: number;
  by: string[];
}

/** At most this many statements kept per contact. */
const MAX_VOUCHES_PER_CONTACT = 5;

export interface IntroducedBy {
  did: string;
  name: string;
}

/** At most this many contacts in the book. Updating a saved contact is always allowed. */
export const MAX_CONTACTS = 99;

/** Bulgarian source text; the UI translates it with t(err.message). */
export const CONTACT_LIMIT_MESSAGE = "Списъкът с контакти е пълен: най-много 99. Изтрий контакт, за да добавиш нов.";

export class ContactLimitError extends Error {
  constructor() {
    super(CONTACT_LIMIT_MESSAGE);
    this.name = "ContactLimitError";
  }
}

export class ContactsLockedError extends Error {
  constructor() {
    super("Contacts are locked: unlock the identity first.");
    this.name = "ContactsLockedError";
  }
}

interface SealedRow {
  id: string;
  iv: string;
  ct: string;
}

interface Keys {
  aes: CryptoKey;
  mac: CryptoKey;
}

const enc = new TextEncoder();
const dec = new TextDecoder();
const AES_INFO = enc.encode("p2p-messenger/contacts/aes/v1");
const MAC_INFO = enc.encode("p2p-messenger/contacts/id-mac/v1");

let keys: Keys | null = null;

export async function deriveContactKeys(historyKey: Uint8Array): Promise<Keys> {
  const base = await crypto.subtle.importKey("raw", asBufferSource(historyKey), "HKDF", false, ["deriveKey"]);
  const params = (info: Uint8Array): HkdfParams => ({
    name: "HKDF",
    hash: "SHA-256",
    salt: new Uint8Array(32),
    info: asBufferSource(info),
  });
  const aes = await crypto.subtle.deriveKey(params(AES_INFO), base, { name: "AES-GCM", length: 256 }, false, [
    "encrypt",
    "decrypt",
  ]);
  const mac = await crypto.subtle.deriveKey(params(MAC_INFO), base, { name: "HMAC", hash: "SHA-256", length: 256 }, false, [
    "sign",
  ]);
  return { aes, mac };
}

function need(): Keys {
  if (!keys) throw new ContactsLockedError();
  return keys;
}

async function rowId(k: Keys, did: string): Promise<string> {
  const sig = new Uint8Array(await crypto.subtle.sign("HMAC", k.mac, asBufferSource(enc.encode(did))));
  return Array.from(sig, (b) => b.toString(16).padStart(2, "0")).join("");
}

function aad(id: string): Uint8Array {
  return enc.encode(`p2p-contacts/v1|${STORE_CONTACTS_SEALED}|${id}`);
}

function toJson(c: Contact): string {
  return JSON.stringify({
    did: c.did,
    pk: bytesToBase64Url(c.publicKey),
    name: c.name,
    verified: c.verified,
    verifiedAt: c.verifiedAt,
    addedAt: c.addedAt,
    ...(c.introducedBy ? { ib: { did: c.introducedBy.did, name: c.introducedBy.name } } : {}),
    ...(c.disappearMs ? { dm: c.disappearMs } : {}),
    ...(c.disappearAt ? { dmAt: c.disappearAt } : {}),
    ...(c.succeeds ? { su: c.succeeds } : {}),
    ...(c.replacedBy ? { rb: c.replacedBy } : {}),
    ...(c.vouchesForMe?.length ? { vfm: c.vouchesForMe.slice(-MAX_VOUCHES_PER_CONTACT) } : {}),
    ...(c.nostrPub ? { np: c.nostrPub } : {}),
  });
}

function fromJson(text: string): Contact | null {
  try {
    const o = JSON.parse(text) as Record<string, unknown>;
    if (typeof o.did !== "string" || typeof o.pk !== "string" || typeof o.name !== "string") return null;
    if (typeof o.verified !== "boolean" || typeof o.addedAt !== "number") return null;
    const c: Contact = {
      did: o.did,
      publicKey: base64UrlToBytes(o.pk),
      name: o.name,
      verified: o.verified,
      addedAt: o.addedAt,
    };
    if (typeof o.verifiedAt === "number") c.verifiedAt = o.verifiedAt;
    const dm = validDisappearMs(o.dm);
    if (dm) c.disappearMs = dm;
    if (typeof o.dmAt === "number" && Number.isSafeInteger(o.dmAt) && o.dmAt > 0) c.disappearAt = o.dmAt;
    const ib = o.ib as Record<string, unknown> | undefined;
    if (ib && typeof ib === "object" && typeof ib.did === "string" && typeof ib.name === "string") {
      c.introducedBy = { did: ib.did, name: ib.name };
    }
    const su = keyChange(o.su);
    if (su) c.succeeds = su;
    const rb = keyChange(o.rb);
    if (rb) c.replacedBy = rb;
    if (Array.isArray(o.vfm)) {
      const vs = o.vfm.map(parseVouch).filter((v): v is Vouch => v !== null);
      if (vs.length) c.vouchesForMe = vs.slice(-MAX_VOUCHES_PER_CONTACT);
    }
    if (typeof o.np === "string" && /^[0-9a-f]{64}$/.test(o.np)) c.nostrPub = o.np;
    return c;
  } catch {
    return null;
  }
}

function keyChange(raw: unknown): KeyChange | null {
  if (typeof raw !== "object" || raw === null) return null;
  const o = raw as Record<string, unknown>;
  if (typeof o.did !== "string" || typeof o.name !== "string" || typeof o.at !== "number") return null;
  if (!Array.isArray(o.by) || !o.by.every((n) => typeof n === "string")) return null;
  return { did: o.did, name: o.name, at: o.at, by: o.by as string[] };
}

async function seal(k: Keys, c: Contact): Promise<SealedRow> {
  const id = await rowId(k, c.did);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv: asBufferSource(iv), additionalData: asBufferSource(aad(id)) },
    k.aes,
    asBufferSource(enc.encode(toJson(c))),
  );
  return { id, iv: bytesToBase64Url(iv), ct: bytesToBase64Url(new Uint8Array(ct)) };
}

/** Null when the row does not authenticate under this key or does not match its id. */
async function unseal(k: Keys, row: SealedRow): Promise<Contact | null> {
  try {
    const pt = await crypto.subtle.decrypt(
      { name: "AES-GCM", iv: asBufferSource(base64UrlToBytes(row.iv)), additionalData: asBufferSource(aad(row.id)) },
      k.aes,
      asBufferSource(base64UrlToBytes(row.ct)),
    );
    const c = fromJson(dec.decode(pt));
    if (!c || (await rowId(k, c.did)) !== row.id) return null;
    return c;
  } catch {
    return null;
  }
}

function isLegacy(v: unknown): v is Contact {
  const o = v as Partial<Contact> | null;
  // Every field fromJson() needs after decryption, or the sealed copy could never be read back.
  return (
    !!o &&
    typeof o.did === "string" &&
    ArrayBuffer.isView(o.publicKey) &&
    typeof o.name === "string" &&
    typeof o.verified === "boolean" &&
    typeof o.addedAt === "number" &&
    (o.verifiedAt === undefined || typeof o.verifiedAt === "number")
  );
}

/**
 * Moves every plaintext contact into the sealed store. Encryption happens before the write
 * transaction (WebCrypto is async and would let an IndexedDB transaction auto-commit), then
 * one readwrite transaction over both stores puts the sealed rows and deletes the plaintext
 * ones. Returns how many contacts were migrated.
 */
async function migrateLegacy(k: Keys): Promise<number> {
  const legacy = (await withStore<unknown[]>(STORE_CONTACTS, "readonly", (s) => s.getAll())) ?? [];
  if (legacy.length === 0) return 0;
  const moves: { did: string; row: SealedRow }[] = [];
  for (const v of legacy) {
    if (!isLegacy(v)) continue; // left in place: never delete what we could not move
    moves.push({ did: v.did, row: await seal(k, { ...v, publicKey: Uint8Array.from(v.publicKey) }) });
  }
  if (moves.length === 0) return 0;
  let moved = 0;
  const db = await openDatabase();
  try {
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction([STORE_CONTACTS, STORE_CONTACTS_SEALED], "readwrite");
      const out = tx.objectStore(STORE_CONTACTS_SEALED);
      const old = tx.objectStore(STORE_CONTACTS);
      // Another tab may have migrated (and the user since deleted or edited) a contact after
      // our snapshot was read: only a plaintext row that is still there is moved, so a stale
      // snapshot can never bring back or overwrite a contact.
      for (const m of moves) {
        const req = old.get(m.did);
        req.onsuccess = () => {
          if (!isLegacy(req.result)) return;
          out.put(m.row);
          old.delete(m.did);
          moved++;
        };
      }
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error);
    });
  } finally {
    db.close();
  }
  return moved;
}

/** Call after unlock (before any contact screen). Derives the keys and migrates old rows. */
export async function unlockContacts(historyKey: Uint8Array): Promise<number> {
  const k = await deriveContactKeys(historyKey);
  keys = k;
  return migrateLegacy(k);
}

/** Call on lock: drops the in-memory keys. */
export function lockContacts(): void {
  keys = null;
}

export function contactsUnlocked(): boolean {
  return keys !== null;
}

/**
 * Saves a contact. A new one is refused with ContactLimitError when the book already holds
 * MAX_CONTACTS; changing a contact that is already there always works.
 * `allowOverLimit`: only for moving a whole book to a new device (src/transfer), where the book
 * was made on the old device and nothing new is added.
 */
export async function saveContact(contact: Contact, options: { allowOverLimit?: boolean } = {}): Promise<void> {
  const k = need();
  if (!options.allowOverLimit && !(await getContact(contact.did)) && (await countContacts()) >= MAX_CONTACTS) {
    throw new ContactLimitError();
  }
  const row = await seal(k, contact);
  await withStore(STORE_CONTACTS_SEALED, "readwrite", (s) => {
    s.put(row);
  });
}

/** How many contacts this identity has (rows of another identity on the device are not counted). */
export async function countContacts(): Promise<number> {
  return (await listContacts()).length;
}

/** False when the book is full, so a screen can say so before a connection is even started. */
export async function canAddContact(): Promise<boolean> {
  return (await countContacts()) < MAX_CONTACTS;
}

export async function getContact(did: string): Promise<Contact | null> {
  const k = need();
  const id = await rowId(k, did);
  const row = await withStore<SealedRow | undefined>(STORE_CONTACTS_SEALED, "readonly", (s) => s.get(id));
  return row ? unseal(k, row) : null;
}

/** Every contact this key can open, newest first. Rows of another identity are skipped. */
export async function listContacts(): Promise<Contact[]> {
  const k = need();
  const rows = (await withStore<SealedRow[]>(STORE_CONTACTS_SEALED, "readonly", (s) => s.getAll())) ?? [];
  const out: Contact[] = [];
  for (const row of rows) {
    const c = await unseal(k, row);
    if (c) out.push(c);
  }
  return out.sort((a, b) => b.addedAt - a.addedAt);
}

export async function deleteContact(did: string): Promise<void> {
  const id = await rowId(need(), did);
  await withStore(STORE_CONTACTS_SEALED, "readwrite", (s) => {
    s.delete(id);
  });
}

export async function renameContact(did: string, name: string): Promise<void> {
  const c = await getContact(did);
  if (!c) return;
  await saveContact({ ...c, name: name.trim() || c.name });
}

/**
 * П7: records that `newDid` is the new key of `oldDid` (both already in the book). `by` = the names
 * of the people who confirmed it (empty when the user decided on their own safety-word check).
 */
export async function linkKeyChange(oldDid: string, newDid: string, by: string[], at = Date.now()): Promise<void> {
  const [oldC, newC] = await Promise.all([getContact(oldDid), getContact(newDid)]);
  if (!oldC || !newC || oldDid === newDid) return;
  await saveContact({ ...newC, succeeds: { did: oldDid, name: oldC.name, at, by } });
  await saveContact({ ...oldC, replacedBy: { did: newDid, name: newC.name, at, by } });
}

/** П7: keeps a statement a contact gave me (newest last, at most a few per contact). */
export async function keepVouchFrom(did: string, v: Vouch): Promise<void> {
  const c = await getContact(did);
  if (!c) return;
  const others = (c.vouchesForMe ?? []).filter((x) => x.old !== v.old);
  await saveContact({ ...c, vouchesForMe: [...others, v].slice(-MAX_VOUCHES_PER_CONTACT) });
}

/** The user compared the safety code with this contact and it matched. */
export async function markContactVerified(did: string): Promise<void> {
  const c = await getContact(did);
  if (!c || c.verified) return;
  await saveContact({ ...c, verified: true, verifiedAt: Date.now() });
}
