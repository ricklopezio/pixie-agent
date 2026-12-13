import { NotteClient } from "notte-sdk";

/** Session-scoped CDP credentials never leave the execution service. */
export class NotteBrowser {
  private readonly client: NotteClient;
  constructor(apiKey: string) { this.client = new NotteClient({ apiKey, timeoutMs: 60_000, verbose: false }); }
  async acquire(profileId?: string) {
    const session = this.client.Session({ idle_timeout_minutes: 5, max_duration_minutes: 15,
      solve_captchas: false, ...(profileId ? { profile: { id: profileId, persist: true } } : {}) });
    await session.start();
    try {
      return { cdpUrl: await session.cdpUrl(), stop: async () => { await session.stop(); } };
    } catch {
      await session.stop().catch(() => undefined);
      throw new Error("Notte browser connection unavailable");
    }
  }
}
