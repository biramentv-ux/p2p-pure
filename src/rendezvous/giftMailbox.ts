/**
 * Publish and fetch gift-wrapped reconnect invitations. One short subscription per relay.
 * The live rendezvous stays on ephemeral events; this path is the stored copy.
 */
import { configuredRelays } from "./settings";
import { parseRelayMessage, type NostrEvent } from "./nostr";
import { GIFT_WRAP_KIND, GIFT_WRAP_TTL_MS, unwrapInvitation, wrapInvitation, type WrapPayload } from "./giftWrap";

function publishOne(url: string, event: NostrEvent): Promise<void> {
  return new Promise((resolve) => {
    let ws: WebSocket;
    try {
      ws = new WebSocket(url);
    } catch {
      resolve();
      return;
    }
    const done = () => {
      try {
        ws.close();
      } catch {
        /* already closed */
      }
      resolve();
    };
    const timer = setTimeout(done, 4000);
    ws.onopen = () => ws.send(JSON.stringify(["EVENT", event]));
    ws.onmessage = () => {
      clearTimeout(timer);
      done();
    };
    ws.onerror = () => {
      clearTimeout(timer);
      done();
    };
  });
}

export async function publishGiftWrap(senderSecret: Uint8Array, recipientPub: string, payload: WrapPayload): Promise<void> {
  const event = wrapInvitation(senderSecret, recipientPub, payload);
  await Promise.all(configuredRelays().map((url) => publishOne(url, event)));
}

function fetchOne(url: string, recipientPub: string, since: number): Promise<NostrEvent[]> {
  return new Promise((resolve) => {
    const found: NostrEvent[] = [];
    let ws: WebSocket;
    try {
      ws = new WebSocket(url);
    } catch {
      resolve(found);
      return;
    }
    const done = () => {
      try {
        ws.close();
      } catch {
        /* already closed */
      }
      resolve(found);
    };
    const timer = setTimeout(done, 4000);
    ws.onopen = () => ws.send(JSON.stringify(["REQ", "gw", { kinds: [GIFT_WRAP_KIND], "#p": [recipientPub], since }]));
    ws.onmessage = (ev) => {
      const msg = parseRelayMessage(String(ev.data));
      if (!msg) return;
      if (msg.type === "EVENT" && msg.event && typeof msg.event === "object") found.push(msg.event as NostrEvent);
      if (msg.type === "EOSE") {
        clearTimeout(timer);
        done();
      }
    };
    ws.onerror = () => {
      clearTimeout(timer);
      done();
    };
  });
}

export async function fetchGiftWraps(recipientSecret: Uint8Array, recipientPub: string): Promise<Array<{ payload: WrapPayload; senderPub: string }>> {
  const since = Math.floor((Date.now() - GIFT_WRAP_TTL_MS) / 1000);
  const events = (await Promise.all(configuredRelays().map((url) => fetchOne(url, recipientPub, since)))).flat();
  const out: Array<{ payload: WrapPayload; senderPub: string }> = [];
  const seen = new Set<string>();
  for (const event of events) {
    if (seen.has(event.id)) continue;
    seen.add(event.id);
    try {
      out.push(unwrapInvitation(recipientSecret, event));
    } catch {
      /* a wrap we cannot open is ignored */
    }
  }
  return out;
}
