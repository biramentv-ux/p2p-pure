import { afterEach, describe, expect, it } from "vitest";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { deriveIdentityKeyPair } from "../../src/identity/keypair";
import { generateMnemonic12, mnemonicToSeed } from "../../src/identity/mnemonic";
import type { Contact } from "../../src/contacts/contacts";
import type { PeerLink } from "../../src/p2p/peer";
import { createEphemeralKeyPair, SecureSession } from "../../src/p2p/secureSession";
import { ChatScreen } from "../../src/ui/screens/ChatScreen";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const alice = deriveIdentityKeyPair(mnemonicToSeed(generateMnemonic12()));
const bob = deriveIdentityKeyPair(mnemonicToSeed(generateMnemonic12()));

function pair() {
  const ephA = createEphemeralKeyPair();
  const ephB = createEphemeralKeyPair();
  const initiator = SecureSession.derive({
    role: "initiator",
    myIdentity: alice,
    myEphemeral: ephA,
    peerIdentityPublicKey: bob.publicKey,
    peerEphemeralPublicKey: ephB.publicKey,
  });
  const responder = SecureSession.derive({
    role: "responder",
    myIdentity: bob,
    myEphemeral: ephB,
    peerIdentityPublicKey: alice.publicKey,
    peerEphemeralPublicKey: ephA.publicKey,
  });
  return { initiator, responder };
}

function fakeLink() {
  const sent: string[] = [];
  const handlers: Array<(text: string) => void> = [];
  const link = {
    native: true,
    isOpen: () => true,
    send: (text: string) => {
      sent.push(text);
    },
    sendBinary: async () => undefined,
    waitForDrain: async () => undefined,
    onMessage: (handler: (text: string) => void) => {
      handlers.push(handler);
      return () => undefined;
    },
    onBinary: () => () => undefined,
    onClose: () => () => undefined,
    close: () => undefined,
  };
  return {
    link: link as unknown as PeerLink,
    sent,
    deliver(text: string) {
      for (const handler of handlers) handler(text);
    },
  };
}

const contact: Contact = {
  did: "did:key:alice",
  publicKey: alice.publicKey,
  name: "Алиса",
  verified: true,
  addedAt: 1,
};

let root: Root | null = null;
let container: HTMLDivElement | null = null;

async function mount(session: SecureSession, link: PeerLink) {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  await act(async () => {
    root!.render(createElement(ChatScreen, { contact, link, session, historyKey: new Uint8Array(32).fill(7), onClose: () => undefined }));
  });
}

async function sendDraft(text: string) {
  const input = container!.querySelector<HTMLInputElement>(".composer input")!;
  await act(async () => {
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
    setter.call(input, text);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await act(async () => {
    container!.querySelector("form.composer")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
  });
}

afterEach(async () => {
  if (root) await act(async () => root!.unmount());
  root = null;
  container?.remove();
  container = null;
});

describe("chat send before the peer's first message", () => {
  it("keeps the responder's text and sends it after the initiator's first message", async () => {
    const { initiator, responder } = pair();
    const peer = fakeLink();
    await mount(responder, peer.link);

    await sendDraft("здравей от отговарящия");

    expect(container!.querySelector<HTMLInputElement>(".composer input")!.value).toBe("");
    expect(container!.textContent).toContain("здравей от отговарящия");
    expect(container!.textContent).toMatch(/Съобщението ще се изпрати|The message will be sent/);
    expect(peer.sent).toEqual([]);

    const first = await initiator.seal("първо от инициатора");
    await act(async () => {
      peer.deliver(first);
      await Promise.resolve();
    });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 30));
    });

    expect(peer.sent.length).toBe(1);
    expect(await initiator.open(peer.sent[0])).toBe("здравей от отговарящия");
    expect(container!.querySelector(".msg.out")?.textContent).toContain("здравей от отговарящия");
    expect(container!.textContent).not.toMatch(/Съобщението ще се изпрати|The message will be sent/);
  });
});
