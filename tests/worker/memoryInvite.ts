import { InviteSlot, type InviteStorage } from "../../worker/inviteSlot";

class MemoryStorage implements InviteStorage {
  private data = new Map<string, string>();
  alarmAt: number | null = null;

  async get(key: string): Promise<unknown> {
    return this.data.has(key) ? this.data.get(key) : undefined;
  }

  async put(key: string, value: string): Promise<void> {
    this.data.set(key, value);
  }

  async delete(key: string): Promise<void> {
    this.data.delete(key);
  }

  async setAlarm(scheduledTime: number): Promise<void> {
    this.alarmAt = scheduledTime;
  }
}

/** In-memory Durable Object namespace: one InviteSlot per code name. */
export class MemoryInviteSlots {
  private slots = new Map<string, InviteSlot>();

  clear(): void {
    this.slots.clear();
  }

  idFromName(name: string): string {
    return name;
  }

  get(id: unknown): { fetch(request: Request): Promise<Response> } {
    const name = String(id);
    let slot = this.slots.get(name);
    if (!slot) {
      slot = new InviteSlot({ storage: new MemoryStorage() });
      this.slots.set(name, slot);
    }
    return slot;
  }
}
