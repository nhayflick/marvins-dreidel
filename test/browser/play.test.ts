// Several players on their own phones: joining, spinning, powers, leaving, ending, finishing.
// After every step each phone must match the server exactly.
import { afterAll, afterEach, beforeAll, describe, expect, inject, it } from "vitest";
import type { Browser } from "playwright";
import { Api, H, sleep } from "../support/api";
import { Phone, allInSync, launch, noErrors } from "../support/phone";

let browser: Browser;
let api: Api;
let phones: Phone[] = [];
const open = async (path: string, o: Parameters<typeof Phone.open>[3] = {}) => {
  const p = await Phone.open(browser, api.base, path, o);
  phones.push(p);
  return p;
};
beforeAll(async () => {
  api = new Api(inject("base"));
  browser = await launch();
});
afterAll(() => browser?.close());
afterEach(async () => {
  const ps = phones;
  phones = [];
  try {
    noErrors(ps);
  } finally {
    await Promise.all(ps.map((p) => p.close()));
  }
});

async function seated(n: number, chars?: string[]) {
  const t = await api.table(n, chars);
  const ps: Phone[] = [];
  for (const s of t.seats) ps.push(await open(`/g/${t.slug}`, { slug: t.slug, token: s.token, label: s.handle }));
  const pairs = ps.map((p, i) => [p, t.seats[i].playerId] as [Phone, string]);
  await allInSync(pairs, api, t.slug);
  return { t, ps, pairs };
}
const whoseTurn = async (t: { slug: string }, ps: Phone[], ids: string[]) => ps[ids.indexOf((await api.state(t.slug)).turnPlayerId)];

describe("getting to the table", () => {
  it("host makes a table in the app, a friend joins from the link, the full table starts on every phone", async () => {
    const host = await open("/?new", { label: "host" });
    await host.page.fill("#cH", "Nathan");
    await host.page.click("#sMinus");
    await host.page.click("#sMinus"); // 4 -> 2 seats
    expect(await host.page.textContent("#sN")).toBe("2");
    await host.page.click('.fpb[data-id="taco"]');
    await host.page.click("#cGo");
    await host.page.waitForURL(/\/g\//);
    const slug = new URL(host.page.url()).pathname.split("/")[2];
    const link = await host.page.inputValue(".share input");
    expect(link).toContain(`/g/${slug}`);

    const sis = await open(`/g/${slug}`, { label: "sis" });
    await sis.page.waitForSelector("#jH");
    expect(await sis.page.isDisabled('.fpb[data-id="taco"]')).toBe(true); // taken
    await sis.page.fill("#jH", "Sis");
    await sis.page.click('.fpb[data-id="pickle"]');
    await sis.page.click("#jGo");

    const s = await api.state(slug);
    expect(s.status).toBe("playing");
    await host.inSync(api, slug, s.players[0].id);
    await sis.inSync(api, slug, s.players[1].id);
    expect((await host.screen()).names).toEqual(["Nathan", "Sis"]);
  });

  it("a stranger with the link can watch but not spin", async () => {
    const t = await api.table(2);
    const guest = await open(`/g/${t.slug}`, { label: "watcher" });
    await guest.inSync(api, t.slug, null);
    expect((await guest.screen()).msg).toContain("watching");
    await api.spinCurrent(t);
    await guest.inSync(api, t.slug, null);
  });

  it("a lobby updates live as people sit down", async () => {
    const h = await api.create("Nathan", "marvin", 3);
    const host = await open(`/g/${h.slug}`, { slug: h.slug, token: h.token, label: "host" });
    await host.page.waitForSelector("#onSeats");
    await api.join(h.slug, "Sis", "taco");
    await host.page.waitForFunction(() => document.querySelectorAll("#onSeats li:not(.empty)").length === 2);
    expect(await host.page.isVisible("#lStart")).toBe(true);
    await host.page.click("#lStart");
    await host.inSync(api, h.slug, h.playerId);
  });
});

describe("spinning together", () => {
  it("three phones through two full nights, spinning from the app, always agree", async () => {
    const { t, ps, pairs } = await seated(3);
    const ids = t.seats.map((s) => s.playerId);
    for (let i = 0; i < 6; i++) {
      const p = await whoseTurn(t, ps, ids);
      await p.page.click("#spin");
      await allInSync(pairs, api, t.slug, 20000);
    }
    expect((await ps[0].screen()).night).toBe(3);
  });

  it("someone spins while I'm watching someone else's spin animate: nothing gets lost", async () => {
    const { t, ps, pairs } = await seated(3);
    await api.spinCurrent(t);
    await sleep(150); // Sis's phone is mid-animation
    await api.spinCurrent(t);
    await api.spinCurrent(t);
    await allInSync(pairs, api, t.slug, 25000);
  });

  it("reloading in the middle of a spin animation", async () => {
    const { t, ps, pairs } = await seated(2);
    await api.spinCurrent(t);
    await sleep(300);
    await ps[1].page.reload();
    await allInSync(pairs, api, t.slug, 20000);
  });

  it("the same player on two devices: both stay right, only one spin counts", async () => {
    const { t, ps, pairs } = await seated(2);
    const twin = await open(`/g/${t.slug}`, { slug: t.slug, token: t.seats[0].token, label: "twin" });
    await twin.inSync(api, t.slug, t.seats[0].playerId);
    const tap = () => (document.querySelector("#spin") as HTMLButtonElement).click();
    await Promise.all([ps[0].page.evaluate(tap), twin.page.evaluate(tap)]);
    await allInSync([...pairs, [twin, t.seats[0].playerId]], api, t.slug, 20000);
    const s = await api.state(t.slug);
    expect(s.log.filter((e: any) => e.kind === "spin")).toHaveLength(1);
    twin.errors = twin.errors.filter((e) => !/409|not your turn/i.test(e));
    ps[0].errors = ps[0].errors.filter((e) => !/409|not your turn/i.test(e));
  });

  it("a whole game to the finish: every phone shows the same winner, by player name", async () => {
    const { t, ps, pairs } = await seated(2, ["taco", "pickle"]);
    for (let i = 0; i < 16; i++) await api.spinCurrent(t);
    const s = await api.state(t.slug);
    expect(s.status).toBe("finished");
    const winners = s.players.filter((p: any) => s.winnerIds.includes(p.id)).map((p: any) => p.handle);
    for (const p of ps) {
      await p.page.waitForSelector("#fin.on", { timeout: 30000 });
      const h = await p.page.textContent("#finH");
      for (const w of winners) expect(h).toContain(w);
      const standings = await p.page.$$eval("#standings li b", (bs) => bs.map((b) => Number(b.textContent)));
      expect(standings).toEqual([...s.players.map((x: any) => x.gelt)].sort((a, b) => b - a));
    }
  });
});

describe("powers, bonus nights and nudges on screen", () => {
  it("arming and firing a power: button, banner on the other phone, and totals", async () => {
    const { t, ps, pairs } = await seated(2, ["jasper", "pickle"]);
    const [me, sis] = ps;
    await me.page.waitForSelector("#pow:not([hidden])");
    expect(await me.page.textContent("#pow")).toContain("Fetch!");
    expect(await sis.page.isHidden("#pow")).toBe(true); // not her turn
    await me.page.click("#pow");
    expect(await me.page.getAttribute("#pow", "aria-pressed")).toBe("true");
    await me.page.click("#spin");
    await sis.page.waitForFunction(() => /Fetch!/.test(document.querySelector("#bnT")?.textContent || ""), null, { timeout: 20000 });
    await allInSync(pairs, api, t.slug, 20000);
    const s = await api.state(t.slug);
    expect(s.players[0].powerUsed).toBe(true);
    // Jasper's next turn: no power button
    await api.spinCurrent(t);
    await api.spinCurrent(t); // night 2: Sis first, then Jasper
    await allInSync(pairs, api, t.slug, 20000);
    expect(await me.page.isHidden("#pow")).toBe(true);
  });

  it("toggling the power off before spinning doesn't use it", async () => {
    const { t, ps, pairs } = await seated(2, ["jasper", "pickle"]);
    await ps[0].page.click("#pow");
    await ps[0].page.click("#pow");
    await ps[0].page.click("#spin");
    await allInSync(pairs, api, t.slug, 20000);
    expect((await api.state(t.slug)).players[0].powerUsed).toBeFalsy();
  });

  it("a bonus night shows its banner and the star in the night label on every phone", async () => {
    const { t, ps, pairs } = await seated(2);
    const s0 = await api.state(t.slug);
    const first = Math.min(...Object.keys(s0.bonus).map(Number));
    while ((await api.state(t.slug)).night < first) await api.spinCurrent(t);
    await allInSync(pairs, api, t.slug, 20000);
    for (const p of ps) expect(await p.page.textContent("#nightT")).toContain("★");
  });

  it("the nudge link shows for others after 30 quiet minutes, never for the player whose turn it is", async () => {
    const { t, ps } = await seated(3);
    for (const p of ps) expect(await p.page.isHidden("#nudge")).toBe(true);
    await api.clock(t.slug, 31 * 60_000);
    for (const p of ps) await p.page.reload();
    await ps[1].page.waitForSelector("#nudge:not([hidden])", { timeout: 70000 });
    const href = await ps[1].page.getAttribute("#nudge", "href");
    expect(href).toMatch(/^sms:/);
    expect(decodeURIComponent(href!)).toContain(`/g/${t.slug}`);
    expect(await ps[0].page.isHidden("#nudge")).toBe(true);
  });

  it("the skip warning appears only in the last 4 hours", async () => {
    const { t, ps } = await seated(2);
    expect((await ps[0].screen()).msg).not.toMatch(/skipped/);
    await api.clock(t.slug, 9 * H);
    await ps[0].page.reload();
    await ps[0].page.waitForFunction(() => /skipped/.test(document.querySelector("#msg")?.textContent || ""), null, { timeout: 70000 });
  });
});

describe("leaving and ending", () => {
  it("a guest leaves from the menu: their phone goes home, others see them dimmed and the turn passes", async () => {
    const { t, ps } = await seated(3);
    await api.spinCurrent(t); // Sis's turn
    const sis = ps[1];
    await sis.page.click("#menuBtn");
    await sis.page.click("#mLeave");
    await sis.page.click("#mLeave"); // confirm
    await sis.page.waitForURL((u) => u.pathname === "/");
    const s = await api.state(t.slug);
    expect(s.players[1].left).toBe(true);
    await ps[0].inSync(api, t.slug, t.seats[0].playerId, 20000);
    expect(await ps[0].page.getAttribute(`#board .pl:nth-child(2)`, "class")).toContain("gone");
  });

  it("the host ends the game: every phone shows it ended", async () => {
    const { t, ps } = await seated(3);
    await ps[0].page.click("#menuBtn");
    await ps[0].page.click("#mEnd");
    await ps[0].page.click("#mEnd");
    for (const p of ps.slice(1)) await p.page.waitForFunction(() => /ended/.test(document.querySelector("#onC")?.textContent || ""), null, { timeout: 15000 });
  });

  it("the host can step away to the home screen and come back to the same seat", async () => {
    const { t, ps } = await seated(2);
    await ps[0].page.click("#menuBtn");
    await ps[0].page.click("#mBack");
    await ps[0].page.waitForURL((u) => u.pathname === "/");
    expect(await ps[0].page.textContent("#onC")).toContain(t.slug);
    await ps[0].page.click(`a[href="/g/${t.slug}"]`);
    await ps[0].inSync(api, t.slug, t.seats[0].playerId);
  });
});

describe("pass the phone", () => {
  it("still works offline-style on one phone", async () => {
    const p = await open("/", { label: "local" });
    await p.page.click("#hLocal");
    await p.page.waitForSelector("#grid button");
    const cards = await p.page.$$("#grid button");
    await cards[0].click();
    await cards[1].click();
    await p.page.click("#startBtn");
    await p.page.waitForFunction(() => !(document.querySelector("#spin") as HTMLButtonElement).disabled, null, { timeout: 10000 });
    const before = (await p.screen()).spin;
    await p.page.click("#spin");
    await p.page.waitForFunction((b) => {
      const s = document.querySelector("#spin") as HTMLButtonElement;
      return !s.disabled && s.textContent !== b;
    }, before, { timeout: 30000 });
  });
});
