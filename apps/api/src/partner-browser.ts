import { NotteClient } from "notte-sdk";

/** Session-scoped CDP credentials never leave the execution service. */
export class NotteBrowser {
  private readonly client: NotteClient;
  constructor(apiKey: string) { this.client = new NotteClient({ apiKey, timeoutMs: 60_000, verbose: false }); }
  async acquire(profileId?: string): Promise<{cdpUrl:string;viewerUrl?:string;stop:()=>Promise<void>}> {
    const session = this.client.Session({ idle_timeout_minutes: 5, max_duration_minutes: 15,
      solve_captchas: false, ...(profileId ? { profile: { id: profileId, persist: true } } : {}) });
    await session.start();
    try {
      const status=await session.status();
      const viewer=status.viewer_url?new URL(status.viewer_url):null;
      const viewerUrl=viewer?.protocol==='https:'&&viewer.hostname==='console.notte.cc'?viewer.toString():undefined;
      return { cdpUrl: await session.cdpUrl(),viewerUrl, stop: async () => { await session.stop(); } };
    } catch {
      await session.stop().catch(() => undefined);
      throw new Error("Notte browser connection unavailable");
    }
  }

  /** Explicit owner-driven real sign-in. No credential values or payment actions pass through Pixie. */
  async manualPge(profileId?:string) {
    const session=this.client.Session({idle_timeout_minutes:5,max_duration_minutes:10,solve_captchas:false,...(profileId?{profile:{id:profileId,persist:true}}:{})});
    await session.start();
    try {
      await session.execute({type:'goto',url:'https://myaccount.pge.com/myaccount/s/login/'});
      const status=await session.status();
      const viewer=status.viewer_url?new URL(status.viewer_url):null;
      if(!viewer||viewer.protocol!=='https:'||viewer.hostname!=='console.notte.cc')throw new Error('Viewer unavailable');
      return {viewerUrl:viewer.toString(),saveProfile:async()=>(await session.saveProfile(profileId?{profile_id:profileId}:{name:'pixie-pge-manual'})).profile_id,stop:async()=>{await session.stop();}};
    }catch{await session.stop().catch(()=>undefined);throw new Error('Manual PG&E browser unavailable');}
  }

  /** Owner-driven simulator login. Never accepts a merchant URL or real credentials. */
  async handoff(url: string, profileId?: string) {
    const target = new URL(url);
    if (!/^\/demo\/pge-login\/[a-f0-9-]+$/.test(target.pathname)) throw new Error("Unsupported login target");
    const session = this.client.Session({ idle_timeout_minutes: 5, max_duration_minutes: 10,
      solve_captchas: false, ...(profileId ? { profile: { id: profileId, persist: true } } : {}) });
    await session.start();
    try {
      await session.execute({ type: "goto", url });
      const status = await session.status();
      if (!status.viewer_url || new URL(status.viewer_url).protocol !== "https:" || new URL(status.viewer_url).hostname !== "console.notte.cc") throw new Error("Viewer unavailable");
      return {
        viewerUrl: status.viewer_url,
        signIn: async () => {
          await session.execute({ type: "fill", selector: "#username", value: "demo@pixie.test" });
          await session.execute({ type: "fill", selector: "#password", value: "pixie-demo-only" });
          await session.execute({ type: "click", selector: "#login" });
        },
        // The hosted evaluator currently serializes Python booleans as "True"/"False".
        verify: async () => (await session.evaluateJs("document.querySelector('[data-pixie-authenticated=\"true\"]')?.getAttribute('data-pixie-authenticated') === 'true'")).trim().toLowerCase() === "true",
        saveProfile: async () => (await session.saveProfile(profileId ? { profile_id: profileId } : { name: `pixie-demo-${target.pathname.split('/').at(-1)}` })).profile_id,
        stop: async () => { await session.stop(); }
      };
    } catch {
      await session.stop().catch(() => undefined);
      throw new Error("Notte login browser unavailable");
    }
  }
}
