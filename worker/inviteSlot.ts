/**
 * One short-code invitation, held in a Durable Object so "fetch once" is atomic.
 *
 * Workers KV is eventually consistent and has no compare-and-delete, so two fetches of the
 * same code can both succeed and a delete can stay invisible at another location. A Durable
 * Object serializes requests for one code: the first GET returns the invitation and deletes
 * it; every later GET is empty. The object deletes itself when the 10-minute alarm fires.
 */

export const INVITE_SLOT_TTL_MS = 10 * 60 * 1000;

export interface InviteStorage {
  get(key: string): Promise<unknown>;
  put(key: string, value: string): Promise<void>;
  delete(key: string): Promise<void>;
  setAlarm(scheduledTime: number): Promise<void>;
}

interface SlotState {
  storage: InviteStorage;
}

function json(body: unknown, status: number): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", "cache-control": "no-store" },
  });
}

export class InviteSlot {
  /** Serializes handlers so two GETs cannot both observe the invitation. */
  private chain: Promise<unknown> = Promise.resolve();

  constructor(private readonly state: SlotState) {}

  fetch(request: Request): Promise<Response> {
    const run = this.chain.then(() => this.handle(request));
    this.chain = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  async alarm(): Promise<void> {
    await this.state.storage.delete("invitation");
    await this.state.storage.delete("expiresAt");
  }

  private async handle(request: Request): Promise<Response> {
    if (request.method === "PUT") return this.store(request);
    if (request.method === "GET") return this.take();
    return json({ error: "method" }, 405);
  }

  private async store(request: Request): Promise<Response> {
    const existing = await this.liveInvitation();
    if (existing !== null) return json({ error: "taken" }, 409);
    let invitation: unknown;
    try {
      invitation = ((await request.json()) as { invitation?: unknown }).invitation;
    } catch {
      return json({ error: "bad_request" }, 400);
    }
    if (typeof invitation !== "string" || invitation.length === 0 || invitation.length > 4096) {
      return json({ error: "bad_request" }, 400);
    }
    const expiresAt = Date.now() + INVITE_SLOT_TTL_MS;
    await this.state.storage.put("invitation", invitation);
    await this.state.storage.put("expiresAt", String(expiresAt));
    await this.state.storage.setAlarm(expiresAt);
    return json({ ok: true }, 201);
  }

  private async take(): Promise<Response> {
    const invitation = await this.liveInvitation();
    if (invitation === null) return json({ error: "not_found" }, 404);
    await this.state.storage.delete("invitation");
    await this.state.storage.delete("expiresAt");
    return json({ invitation }, 200);
  }

  private async liveInvitation(): Promise<string | null> {
    const invitation = await this.state.storage.get("invitation");
    const expiresAt = Number(await this.state.storage.get("expiresAt"));
    if (typeof invitation !== "string" || !Number.isFinite(expiresAt) || expiresAt <= Date.now()) {
      if (invitation !== undefined && invitation !== null) {
        await this.state.storage.delete("invitation");
        await this.state.storage.delete("expiresAt");
      }
      return null;
    }
    return invitation;
  }
}
