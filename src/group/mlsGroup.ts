/**
 * MLS (RFC 9420) for a group, carried on the existing pairwise links.
 *
 * New groups use this for message encryption and for membership changes. A group saved
 * before this change has no MLS state and keeps the epoch-key protocol.
 *
 * The implementation is ts-mls. The pairwise Double Ratchet remains the delivery path:
 * there is no MLS delivery server.
 */
import {
  acceptAll,
  clientStateDecoder,
  clientStateEncoder,
  createApplicationMessage,
  createCommit,
  createGroup,
  encode,
  generateKeyPackage,
  getCiphersuiteImpl,
  joinGroup,
  keyPackageDecoder,
  keyPackageEncoder,
  mlsMessageDecoder,
  mlsMessageEncoder,
  nobleCryptoProvider,
  processKeyPackage,
  processMessage,
  unsafeTestingAuthenticationService,
  type ClientState,
  type KeyPackage,
  type MlsContext,
  type PrivateKeyPackage,
} from "ts-mls";
import { base64UrlToBytes, bytesToBase64Url } from "../p2p/encoding";

const SUITE = "MLS_128_DHKEMX25519_AES128GCM_SHA256_Ed25519";

export interface MlsMemberKeys {
  keyPackage: string;
  privatePackage: PrivateKeyPackage;
}

export class MlsGroup {
  readonly context: MlsContext;
  state: ClientState;

  private constructor(context: MlsContext, state: ClientState) {
    this.context = context;
    this.state = state;
  }

  static async context(): Promise<MlsContext> {
    const cipherSuite = await getCiphersuiteImpl(SUITE, nobleCryptoProvider);
    // Membership is already checked by the signed group snapshot and the pairwise identity.
    return { cipherSuite, authService: unsafeTestingAuthenticationService };
  }

  static async create(groupId: string, identity: string): Promise<{ group: MlsGroup; keys: MlsMemberKeys }> {
    const context = await MlsGroup.context();
    const keys = await MlsGroup.keyPackage(context, identity);
    const state = await createGroup({
      context,
      groupId: new TextEncoder().encode(groupId),
      keyPackage: decodePackage(keys.keyPackage),
      privateKeyPackage: keys.privatePackage,
    });
    return { group: new MlsGroup(context, state), keys };
  }

  static async keyPackage(context: MlsContext, identity: string): Promise<MlsMemberKeys> {
    const made = await generateKeyPackage({
      credential: { credentialType: 1, identity: new TextEncoder().encode(identity) },
      cipherSuite: context.cipherSuite,
    });
    return {
      keyPackage: bytesToBase64Url(encodePackage(made.publicPackage)),
      privatePackage: made.privatePackage,
    };
  }

  static async restore(saved: string): Promise<MlsGroup> {
    const context = await MlsGroup.context();
    const decoded = clientStateDecoder(base64UrlToBytes(saved), 0);
    if (!decoded) throw new Error("MLS state is malformed.");
    return new MlsGroup(context, decoded[0]);
  }

  exportState(): string {
    return bytesToBase64Url(encode(clientStateEncoder, this.state));
  }

  async add(keyPackage: string): Promise<{ welcome: string; commit: string; tree: string }> {
    const proposal = await processKeyPackage({
      context: this.context,
      state: this.state,
      keyPackage: decodePackage(keyPackage),
    });
    const commit = await createCommit({
      context: this.context,
      state: this.state,
      extraProposals: [proposal],
      ratchetTreeExtension: true,
    });
    this.state = commit.newState;
    if (!commit.welcome) throw new Error("MLS add produced no welcome.");
    return {
      welcome: bytesToBase64Url(encode(mlsMessageEncoder, commit.welcome)),
      commit: bytesToBase64Url(encode(mlsMessageEncoder, commit.commit)),
      tree: bytesToBase64Url(encode(clientStateEncoder, this.state)),
    };
  }

  static async join(welcome: string, keys: MlsMemberKeys, treeState: string): Promise<MlsGroup> {
    const context = await MlsGroup.context();
    const welcomeMsg = mlsMessageDecoder(base64UrlToBytes(welcome), 0);
    if (!welcomeMsg || welcomeMsg[0].wireformat !== 3) throw new Error("MLS welcome is malformed.");
    const tree = clientStateDecoder(base64UrlToBytes(treeState), 0);
    if (!tree) throw new Error("MLS tree is malformed.");
    const state = await joinGroup({
      context,
      welcome: welcomeMsg[0].welcome,
      keyPackage: decodePackage(keys.keyPackage),
      privateKeys: keys.privatePackage,
      ratchetTree: tree[0].ratchetTree,
    });
    return new MlsGroup(context, state);
  }

  async remove(leafIndex: number): Promise<string> {
    const commit = await createCommit({
      context: this.context,
      state: this.state,
      extraProposals: [{ proposalType: 3, remove: { removed: leafIndex } }],
    });
    this.state = commit.newState;
    return bytesToBase64Url(encode(mlsMessageEncoder, commit.commit));
  }

  async seal(text: string): Promise<string> {
    const made = await createApplicationMessage({
      context: this.context,
      state: this.state,
      message: new TextEncoder().encode(text),
    });
    this.state = made.newState;
    return bytesToBase64Url(encode(mlsMessageEncoder, made.message));
  }

  async open(wire: string): Promise<string | null> {
    const decoded = mlsMessageDecoder(base64UrlToBytes(wire), 0);
    if (!decoded) throw new Error("MLS message is malformed.");
    const message = decoded[0];
    if (message.wireformat !== 1 && message.wireformat !== 2) throw new Error("Not an MLS group message.");
    const processed = await processMessage({
      context: this.context,
      state: this.state,
      message,
      callback: acceptAll,
    });
    this.state = processed.newState;
    if (processed.kind !== "applicationMessage") return null;
    return new TextDecoder().decode(processed.message);
  }

  leafOf(identity: string): number {
    const want = new TextEncoder().encode(identity);
    const tree = this.state.ratchetTree;
    for (let i = 0; i < tree.length; i++) {
      const node = tree[i];
      if (!node || !("leaf" in node)) continue;
      const cred = node.leaf.credential;
      if (cred.credentialType === 1 && "identity" in cred && cred.identity.length === want.length && cred.identity.every((b: number, n: number) => b === want[n])) {
        return i >> 1;
      }
    }
    throw new Error("MLS member is not in the tree.");
  }
}

function encodePackage(pkg: KeyPackage): Uint8Array {
  return encode(keyPackageEncoder, pkg);
}

function decodePackage(text: string): KeyPackage {
  const decoded = keyPackageDecoder(base64UrlToBytes(text), 0);
  if (!decoded) throw new Error("MLS key package is malformed.");
  return decoded[0];
}
