// A simulated phone for the browser tests: its own browser context (own localStorage), a page on the game,
// and switches to background it, freeze it, drop its socket silently, or take it offline.
import { chromium, type Browser, type BrowserContext, type CDPSession, type Page, type WebSocketRoute } from "playwright";
import { expect } from "vitest";
import type { Api } from "./api";

/** Shrunk timings so watchdogs and polls happen in seconds, and spins animate 4x faster. */
export const FAST = { stale: 2500, wake: 800, ping: 700, poll: 1500, hold: 400, speed: 4, order: 600 };

export function launch(): Promise<Browser> {
  return chromium.launch({ args: ["--use-gl=swiftshader", "--enable-unsafe-swiftshader", "--autoplay-policy=no-user-gesture-required"] });
}

export class Phone {
  ctx!: BrowserContext;
  page!: Page;
  cdp!: CDPSession;
  errors: string[] = [];
  /** when true the socket stays "open" but nothing gets through either way, like a phone that lost Wi-Fi silently */
  zombie = false;
  sockets: WebSocketRoute[] = [];
  label: string;

  constructor(label: string) {
    this.label = label;
  }

  static async open(browser: Browser, base: string, path: string, opts: { slug?: string; token?: string; label?: string; timing?: object; viewport?: { width: number; height: number } } = {}) {
    const p = new Phone(opts.label ?? "phone");
    p.ctx = await browser.newContext({ viewport: opts.viewport ?? { width: 390, height: 780 }, baseURL: base, hasTouch: true, isMobile: true });
    await p.ctx.addInitScript(
      ([timing, slug, token]) => {
        (window as any).__DREIDEL_TEST = timing;
        if (slug && token) localStorage.setItem("dreidel-seat-" + slug, token);
        // control what the page thinks about being in the background
        let hidden = false;
        Object.defineProperty(Document.prototype, "hidden", { configurable: true, get: () => hidden });
        Object.defineProperty(Document.prototype, "visibilityState", { configurable: true, get: () => (hidden ? "hidden" : "visible") });
        (window as any).__setHidden = (h: boolean) => {
          hidden = h;
          document.dispatchEvent(new Event("visibilitychange"));
        };
      },
      [opts.timing ?? FAST, opts.slug ?? "", opts.token ?? ""] as const,
    );
    p.page = await p.ctx.newPage();
    p.page.on("pageerror", (e) => p.errors.push(`${p.label}: ${e.message}`));
    p.page.on("console", (m) => {
      if (m.type() === "error" && !/WebGL|GPU|favicon|net::ERR_INTERNET_DISCONNECTED|Failed to load resource/.test(m.text())) p.errors.push(`${p.label} console: ${m.text()}`);
    });
    await p.page.routeWebSocket(/\/api\/games\/[^/]+\/ws$/, (ws) => {
      p.sockets.push(ws);
      const server = ws.connectToServer();
      ws.onMessage((m) => {
        if (!p.zombie) server.send(m);
      });
      server.onMessage((m) => {
        if (!p.zombie) ws.send(m);
      });
      ws.onClose((code, reason) => server.close({ code, reason }));
      server.onClose((code, reason) => ws.close({ code, reason }));
    });
    p.cdp = await p.ctx.newCDPSession(p.page);
    await p.page.goto(path);
    return p;
  }

  /** The phone goes to the background (screen lock, app switch). */
  async background() {
    await this.page.evaluate(() => (window as any).__setHidden(true));
  }
  async foreground() {
    await this.page.evaluate(() => (window as any).__setHidden(false));
  }
  /** Chrome's real page freezing: no timers, no animation frames, no events until thawed. */
  async freeze() {
    await this.background();
    await this.cdp.send("Page.setWebLifecycleState", { state: "frozen" });
  }
  async thaw() {
    await this.cdp.send("Page.setWebLifecycleState", { state: "active" });
    await this.foreground();
  }
  /** The server end of the current socket goes away (the phone's socket closes). */
  async dropSocket() {
    const ws = this.sockets.at(-1);
    await ws?.close({ code: 1006, reason: "gone" }).catch(() => {});
  }
  async offline(on: boolean) {
    await this.ctx.setOffline(on);
    await this.page.evaluate((o) => window.dispatchEvent(new Event(o ? "offline" : "online")), on);
  }

  async busy() {
    return this.page.evaluate(() => (window as any).__dreidel?.busy() ?? false);
  }

  /** What the screen shows. */
  async screen() {
    return this.page.evaluate(() => {
      const q = (s: string) => document.querySelector(s) as HTMLElement | null;
      return {
        gelt: [...document.querySelectorAll("#board .pl b")].map((b) => Number(b.textContent)),
        names: [...document.querySelectorAll("#board .pl .nm")].map((b) => b.textContent),
        night: Number((q("#nightT")?.textContent || "").match(/Night (\d+)/)?.[1]),
        pot: Number(q("#potN")?.textContent),
        spin: q("#spin")?.textContent || "",
        spinEnabled: !(q("#spin") as HTMLButtonElement | null)?.disabled,
        msg: q("#msg")?.textContent || "",
        title: document.title,
        seq: (window as any).__dreidel?.state()?.seq ?? -1,
      };
    });
  }

  /** Wait until this screen matches the server exactly (gelt, pot, night, whose turn), and nothing is animating. */
  async inSync(api: Api, slug: string, myId: string | null, timeout = 15000) {
    const end = Date.now() + timeout;
    let last: unknown;
    for (;;) {
      const s = await api.state(slug);
      const sc = await this.screen();
      const busy = await this.busy();
      const turn = s.players.find((p: any) => p.id === s.turnPlayerId);
      const want = {
        gelt: s.players.map((p: any) => p.gelt),
        night: s.night,
        pot: s.pot,
        seq: s.seq,
        spinEnabled: s.status === "playing" && myId === s.turnPlayerId,
        turnText: s.status === "finished" || s.status === "ended" ? "Game over" : s.status !== "playing" ? null : myId === s.turnPlayerId ? "Spin for" : `${turn.handle}'s turn`,
      };
      const got = { gelt: sc.gelt, night: sc.night, pot: sc.pot, seq: sc.seq, spinEnabled: sc.spinEnabled, turnText: want.turnText && sc.spin.startsWith(want.turnText) ? want.turnText : sc.spin };
      if (!busy && JSON.stringify(got) === JSON.stringify(want)) return s;
      last = { want, got, busy };
      if (Date.now() > end) expect(got, `${this.label} out of sync: ${JSON.stringify(last)}`).toEqual(want);
      await this.page.waitForTimeout(250);
    }
  }

  async close() {
    await this.ctx.close().catch(() => {});
  }
}

export async function allInSync(phones: [Phone, string | null][], api: Api, slug: string, timeout?: number) {
  for (const [p, id] of phones) await p.inSync(api, slug, id, timeout);
}

export function noErrors(phones: Phone[]) {
  const errs = phones.flatMap((p) => p.errors);
  expect(errs, errs.join("\n")).toEqual([]);
}
