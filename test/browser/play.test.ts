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
  it("host makes a table, friends join from the link, everyone waits until the host taps Start", async () => {
    const host = await open("/?new", { label: "host" });
    expect(await host.page.locator("#sMinus").count()).toBe(0); // no seat counter any more
    await host.page.fill("#cH", "Nathan");
    await host.page.click('.fpb[data-id="taco"]');
    await host.page.click("#cGo");
    await host.page.waitForURL(/\/g\//);
    const slug = new URL(host.page.url()).pathname.split("/")[2];
    expect(await host.page.inputValue(".share input")).toContain(`/g/${slug}`);
    expect(await host.page.isDisabled("#lStart")).toBe(true); // alone
    expect(await host.page.textContent("#lStart")).toBe("Waiting for friends to join");
    const bg = () => host.page.$eval("#lStart", (b) => getComputedStyle(b).backgroundColor);
    const offBg = await bg();

    const guests: Phone[] = [];
    for (const [name, friend] of [["Sis", "pickle"], ["Kid", "jasper"]] as const) {
      const g = await open(`/g/${slug}`, { label: name });
      guests.push(g);
      await g.page.waitForSelector("#jH");
      expect(await g.page.isDisabled('.fpb[data-id="taco"]')).toBe(true); // taken
      await g.page.fill("#jH", name);
      await g.page.click(`.fpb[data-id="${friend}"]`);
      await g.page.click("#jGo");
      await g.page.waitForFunction(() => /Waiting for Nathan to start/.test(document.querySelector("#lNote")?.textContent || ""));
      expect(await g.page.locator("#lStart").count()).toBe(0); // guests can't start
    }
    // every phone sees all three seated, and the game hasn't started
    for (const p of [host, ...guests]) await p.page.waitForFunction(() => document.querySelectorAll("#onSeats li:not(.empty)").length === 3);
    expect((await api.state(slug)).status).toBe("lobby");
    expect(await host.page.textContent("#lStart")).toContain("Start the game with 3");
    expect(await host.page.isDisabled("#lStart")).toBe(false);
    expect(await bg()).not.toBe(offBg); // looks different once it can be tapped

    await host.page.click("#lStart");
    const s = await api.state(slug);
    expect(s.status).toBe("playing");
    for (const [k, p] of [host, ...guests].entries()) await p.inSync(api, slug, s.players[k].id, 15000);
    expect((await host.screen()).names).toEqual(["Nathan", "Sis", "Kid"]);
  });

  it("a guest whose phone was asleep in the lobby wakes up into the started game", async () => {
    const h = await api.create("Nathan", "marvin");
    const j = await api.join(h.slug, "Sis", "taco");
    const sis = await open(`/g/${h.slug}`, { slug: h.slug, token: j.token, label: "sis" });
    await sis.page.waitForFunction(() => /Waiting for Nathan/.test(document.querySelector("#lNote")?.textContent || ""));
    await sis.freeze();
    sis.zombie = true;
    await api.ok(`/${h.slug}/start`, { body: {}, token: h.token });
    sis.zombie = false;
    await sis.thaw();
    await sis.inSync(api, h.slug, j.playerId, 12000);
  });

  it("a full lobby: the sixth person is told it's full; a spot opens when a guest leaves", async () => {
    const h = await api.create("Nathan", "marvin");
    const tokens: string[] = [];
    for (const [k, c] of ["edgar", "jasper", "barney", "pickle"].entries()) tokens.push((await api.join(h.slug, "P" + k, c)).token);
    const late = await open(`/g/${h.slug}`, { label: "late" });
    await late.page.waitForFunction(() => /full/.test(document.querySelector("#jGo")?.textContent || ""));
    await api.ok(`/${h.slug}/leave`, { body: {}, token: tokens[1] });
    await late.page.waitForFunction(() => !(document.querySelector("#jGo") as HTMLButtonElement)?.disabled, null, { timeout: 15000 });
    await late.page.fill("#jH", "Late");
    await late.page.click('.fpb[data-id="taco"]');
    await late.page.click("#jGo");
    await late.page.waitForFunction(() => /Waiting for Nathan/.test(document.querySelector("#lNote")?.textContent || ""));
    expect((await api.state(h.slug)).players).toHaveLength(5);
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
    const h = await api.create("Nathan", "marvin");
    const host = await open(`/g/${h.slug}`, { slug: h.slug, token: h.token, label: "host" });
    await host.page.waitForSelector("#onSeats");
    await api.join(h.slug, "Sis", "taco");
    await host.page.waitForFunction(() => document.querySelectorAll("#onSeats li:not(.empty)").length === 2);
    await host.page.waitForFunction(() => !(document.querySelector("#lStart") as HTMLButtonElement).disabled);
    await host.page.click("#lStart");
    await host.inSync(api, h.slug, h.playerId);
  });
});

describe("small phones", () => {
  const SE = { width: 375, height: 553 }; // iPhone SE with Safari's bars showing
  const onScreen = (p: Phone, sel: string) =>
    p.page.$eval(sel, (b) => {
      const r = b.getBoundingClientRect();
      return r.top >= 0 && r.bottom <= innerHeight;
    });
  it("the main button is on screen without scrolling; Start stays greyed out until a friend sits, even on a backgrounded phone", async () => {
    const home = await open("/", { label: "home", viewport: SE });
    await home.page.waitForSelector("#hOn");
    expect(await home.page.locator("#onC .fine").count()).toBe(0); // no small print under the buttons
    expect(await onScreen(home, "#hLocal")).toBe(true);
    const host = await open("/?new", { label: "host", viewport: SE });
    await host.page.waitForSelector("#cGo");
    expect(await onScreen(host, "#cGo")).toBe(true);
    await host.page.click("#cLen"); // opening game length keeps the button pinned
    expect(await host.page.isVisible('.mode[data-mode="classic"]')).toBe(true);
    expect(await onScreen(host, "#cGo")).toBe(true);
    await host.page.click('.mode[data-mode="classic"]');
    await host.page.fill("#cH", "Nathan");
    await host.page.click('.fpb[data-id="taco"]');
    expect(await onScreen(host, "#cGo")).toBe(true);
    await host.page.click("#cGo");
    await host.page.waitForURL(/\/g\//);
    const slug = new URL(host.page.url()).pathname.split("/")[2];
    await host.page.waitForSelector("#lStart");
    expect(await onScreen(host, "#lStart")).toBe(true);
    expect(await host.page.isDisabled("#lStart")).toBe(true);
    expect(await host.page.textContent("#lStart")).toBe("Waiting for friends to join");

    const sis = await open(`/g/${slug}`, { label: "sis", viewport: SE });
    await sis.page.waitForSelector("#jGo");
    expect(await onScreen(sis, "#jGo")).toBe(true);
    await host.background();
    await sis.page.fill("#jH", "Sis");
    await sis.page.click('.fpb[data-id="pickle"]');
    await sis.page.click("#jGo");
    await sis.page.waitForSelector("#lNote");
    await host.foreground();
    await host.page.waitForFunction(() => !(document.querySelector("#lStart") as HTMLButtonElement).disabled);
    expect(await host.page.textContent("#lStart")).toBe("Start the game with 2");
    await host.page.click("#lStart");
    const st = await api.state(slug);
    expect(st.status).toBe("playing");
    await allInSync([[host, st.players[0].id], [sis, st.players[1].id]], api, slug);
  });

  it("in a game: the result card sits above the power button and Spin, nothing hangs off screen, and a frozen phone catches up", async () => {
    const t = await api.table(2, ["marvin", "pickle"]);
    const ps: Phone[] = [];
    for (const s of t.seats) ps.push(await open(`/g/${t.slug}`, { slug: t.slug, token: s.token, label: s.handle, viewport: SE }));
    const pairs = ps.map((p, i) => [p, t.seats[i].playerId] as [Phone, string]);
    await allInSync(pairs, api, t.slug);
    const st = await api.state(t.slug);
    const i = t.seats.findIndex((x) => x.playerId === st.turnPlayerId);
    const me = ps[i], other = ps[1 - i];
    await me.page.waitForSelector("#pow:not([hidden])");
    await me.page.waitForFunction(() => !(document.querySelector("#spin") as HTMLButtonElement).disabled);
    await other.freeze();
    await me.page.click("#spin");
    await me.page.waitForSelector("#toast.on", { timeout: 20000 });
    await me.page.waitForTimeout(400); // let the card finish growing in
    const r = await me.page.evaluate(() => {
      const box = (q: string) => document.querySelector(q)!.getBoundingClientRect();
      const app = document.querySelector("#app")!;
      return { toast: box("#toast").bottom, pow: box("#pow").top, msg: box("#msg").top, top: box(".top").bottom, spin: box("#spin").bottom, h: innerHeight, scroll: app.scrollLeft + app.scrollTop };
    });
    expect(r.toast).toBeLessThanOrEqual(Math.min(r.pow, r.msg));
    expect(r.spin).toBeLessThanOrEqual(r.h);
    expect(r.scroll).toBe(0);
    await other.thaw();
    await allInSync(pairs, api, t.slug);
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
    const curId = (await api.state(t.slug)).turnPlayerId;
    const i = t.seats.findIndex((x) => x.playerId === curId);
    const twin = await open(`/g/${t.slug}`, { slug: t.slug, token: t.seats[i].token, label: "twin" });
    await twin.inSync(api, t.slug, curId);
    const tap = () => (document.querySelector("#spin") as HTMLButtonElement).click();
    await Promise.all([ps[i].page.evaluate(tap), twin.page.evaluate(tap)]);
    await allInSync([...pairs, [twin, curId]], api, t.slug, 20000);
    const s = await api.state(t.slug);
    expect(s.log.filter((e: any) => e.kind === "spin")).toHaveLength(1);
    twin.errors = twin.errors.filter((e) => !/409|not your turn/i.test(e));
    ps[i].errors = ps[i].errors.filter((e) => !/409|not your turn/i.test(e));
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

describe("each night's order, the scoreboard and refills", () => {
  it("every phone shows the order screen at the start of a night, in the server's order", async () => {
    const { t, ps, pairs } = await seated(3);
    for (let i = 0; i < 3; i++) await api.spinCurrent(t, false, 0);
    const s = await api.state(t.slug);
    expect(s.night).toBe(2);
    const handles = s.order.map((id: string) => s.players.find((p: any) => p.id === id).handle);
    for (const p of ps) {
      await p.page.waitForFunction(() => /Night 2/.test(document.querySelector("#ordH")?.textContent || ""), null, { timeout: 20000 });
      const shown = await p.page.$$eval("#ordL li", (xs) => xs.map((x) => x.querySelector("span:nth-of-type(2)")?.textContent));
      expect(shown).toEqual(handles);
    }
    await allInSync(pairs, api, t.slug, 20000);
  });

  it("the scoreboard shows names, a YOU marker on my own tile only, and order numbers", async () => {
    const { t, ps, pairs } = await seated(3);
    await allInSync(pairs, api, t.slug);
    const s = await api.state(t.slug);
    for (const [k, p] of ps.entries()) {
      expect((await p.screen()).names).toEqual(t.seats.map((x) => x.handle));
      const visible = await p.page.$$eval("#board .pl .nm", (ns) => ns.map((n) => getComputedStyle(n).display !== "none"));
      expect(visible.every(Boolean)).toBe(true); // names show on a phone-sized screen
      const you = await p.page.$$eval("#board .pl", (pls) => pls.map((x) => !!x.querySelector(".you")));
      expect(you).toEqual(t.seats.map((_, i) => i === k));
      const ord = await p.page.$$eval("#board .pl .ord", (os) => os.map((o) => o.textContent));
      expect(ord).toEqual(s.players.map((x: any) => String(s.order.indexOf(x.id) + 1)));
    }
    const t5 = await api.table(5); // five tiles fit a 390px wide phone
    const p5 = await open(`/g/${t5.slug}`, { slug: t5.slug, token: t5.seats[2].token, label: "five" });
    await p5.inSync(api, t5.slug, t5.seats[2].playerId);
    const right = await p5.page.$$eval("#board .pl", (pls) => Math.max(...pls.map((x) => x.getBoundingClientRect().right)));
    expect(right).toBeLessThanOrEqual(390);
  });

  it("a Gimel empties the pot: every phone shows the refill and the same totals", async () => {
    const { t, ps, pairs } = await seated(3);
    await api.spinCurrent(t, false, 1);
    for (const p of ps) await p.page.waitForFunction(() => /pot ran dry/i.test(document.querySelector("#bnT")?.textContent || ""), null, { timeout: 20000 });
    await allInSync(pairs, api, t.slug, 20000);
    expect((await api.state(t.slug)).pot).toBe(3);
  });
});

describe("powers, bonus nights and nudges on screen", () => {
  it("switching a power on: the button, a star on the scoreboard for everyone, it fires later, banner on the other phone", async () => {
    const { t, ps, pairs } = await seated(2, ["jasper", "pickle"]);
    const [me, sis] = ps;
    const jasperId = t.seats[0].playerId;
    if ((await api.state(t.slug)).turnPlayerId === jasperId) await api.spinCurrent(t, false, 0); // switch it on off-turn
    await allInSync(pairs, api, t.slug);
    await me.page.waitForSelector("#pow:not([hidden])");
    expect(await me.page.textContent("#pow")).toContain("Fetch!");
    await me.page.click("#pow");
    await me.page.waitForFunction(() => document.querySelector("#pow")?.getAttribute("aria-pressed") === "true");
    expect((await api.state(t.slug)).players[0].armed).toBe(true);
    await sis.page.waitForSelector("#pl-jasper .arm:not([hidden])"); // Sis sees Jasper's star
    await me.page.reload(); // it stays on across a reload
    await me.page.waitForFunction(() => document.querySelector("#pow")?.getAttribute("aria-pressed") === "true");
    await api.until(t, jasperId);
    await allInSync(pairs, api, t.slug, 20000);
    await me.page.click("#spin");
    await sis.page.waitForFunction(() => /Fetch!/.test(document.querySelector("#bnT")?.textContent || ""), null, { timeout: 20000 });
    await allInSync(pairs, api, t.slug, 20000);
    const s = await api.state(t.slug);
    expect(s.players[0].powerUsed).toBe(true);
    expect(s.players[0].armed).toBe(false);
    expect(await me.page.isHidden("#pow")).toBe(true);
    expect(await sis.page.isHidden("#pl-jasper .arm")).toBe(true);
  });

  it("switching it off again before it fires keeps it saved", async () => {
    const { t, ps, pairs } = await seated(2, ["jasper", "pickle"]);
    const pow = ps[0].page.locator("#pow");
    await pow.click();
    await ps[0].page.waitForFunction(() => document.querySelector("#pow")?.getAttribute("aria-pressed") === "true");
    await pow.click();
    await ps[0].page.waitForFunction(() => document.querySelector("#pow")?.getAttribute("aria-pressed") === "false");
    await api.until(t, t.seats[0].playerId);
    await api.spinCurrent(t, false, 0);
    await allInSync(pairs, api, t.slug, 20000);
    expect((await api.state(t.slug)).players[0].powerUsed).toBeFalsy();
  });

  it("night 8: the button and the order screen remind players with unused powers", async () => {
    const { t, ps, pairs } = await seated(2, ["marvin", "edgar"]);
    while ((await api.state(t.slug)).night < 8) await api.spinCurrent(t, false, 0);
    await ps[0].page.waitForFunction(() => /Last night for powers/.test(document.querySelector("#ordP")?.textContent || ""), null, { timeout: 20000 });
    await allInSync(pairs, api, t.slug, 20000);
    expect(await ps[0].page.textContent("#pow")).toContain("Last night");
  });

  it("the friend picker shows each friend's power", async () => {
    const h = await api.create("Nathan", "marvin", 3);
    const guest = await open(`/g/${h.slug}`, { label: "guest" });
    await guest.page.waitForSelector('.fpb[data-id="taco"] .pw');
    expect(await guest.page.textContent('.fpb[data-id="taco"] .pw')).toContain("Second helping");
    await guest.page.click('.fpb[data-id="barney"]');
    expect(await guest.page.textContent("#fpDesc")).toContain("Wise old owl");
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
    const curId = (await api.state(t.slug)).turnPlayerId;
    const ci = t.seats.findIndex((x) => x.playerId === curId);
    const other = ps[(ci + 1) % 3];
    await other.page.waitForSelector("#nudge:not([hidden])", { timeout: 70000 });
    const href = await other.page.getAttribute("#nudge", "href");
    expect(href).toMatch(/^sms:/);
    expect(decodeURIComponent(href!)).toContain(`/g/${t.slug}`);
    expect(decodeURIComponent(href!)).toContain(t.seats[ci].handle);
    expect(await ps[ci].page.isHidden("#nudge")).toBe(true);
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

describe("quick game", () => {
  it("picked when making the table: 3 candles to go on every phone, plays to the finish in sync", async () => {
    const host = await open("/?new", { label: "host" });
    await host.page.fill("#cH", "Nathan");
    expect(await host.page.isVisible('.mode[data-mode="quick"]')).toBe(false); // folded into one row
    expect(await host.page.textContent("#cLen")).toContain("Classic, 8 nights");
    await host.page.click("#cLen");
    await host.page.click('.mode[data-mode="quick"]');
    expect(await host.page.getAttribute('.mode[data-mode="quick"]', "aria-checked")).toBe("true");
    expect(await host.page.isVisible("#cModes")).toBe(false); // picking folds it again
    expect(await host.page.textContent("#cLen")).toContain("Quick, 3 nights");
    await host.page.click('.fpb[data-id="taco"]');
    await host.page.click("#cGo");
    await host.page.waitForURL(/\/g\//);
    const slug = new URL(host.page.url()).pathname.split("/")[2];
    expect(await host.page.textContent("#onC")).toContain("Quick game");
    const hostTok = await host.page.evaluate((sl) => localStorage.getItem("dreidel-seat-" + sl), slug);
    const sisSeat = await api.join(slug, "Sis", "pickle");
    const sis = await open(`/g/${slug}`, { slug, token: sisSeat.token, label: "sis" });
    await api.ok(`/${slug}/start`, { body: {}, token: hostTok! });
    const st = await api.state(slug);
    const pairs: [Phone, string][] = [[host, st.players[0].id], [sis, sisSeat.playerId]];
    await allInSync(pairs, api, slug);
    for (const p of [host, sis]) {
      expect(await p.page.textContent("#nightT")).toContain("of 3");
      expect(await p.page.$$eval("#pips i", (xs) => xs.length)).toBe(3);
    }
    const t = { slug, byId: { [st.players[0].id]: { token: hostTok } as any, [sisSeat.playerId]: sisSeat } };
    await sis.freeze(); // Sis's phone sleeps through the last night
    for (let i = 0; i < 4; i++) await api.spinCurrent(t as any, false, 0);
    await allInSync([pairs[0]], api, slug, 20000);
    for (let i = 0; i < 2; i++) await api.spinCurrent(t as any, false, 0);
    await sis.thaw();
    expect((await api.state(slug)).status).toBe("finished");
    for (const p of [host, sis]) await p.page.waitForSelector("#fin.on", { timeout: 30000 });
    const fin = (await api.state(slug)).players as { id: string; handle: string; gelt: number }[];
    const top = Math.max(...fin.map((x) => x.gelt));
    for (const p of [host, sis]) {
      // the winner card sits at the top so the beach party below stays in view
      const r = await p.page.$eval("#fin .card", (c) => [c.getBoundingClientRect().top, c.getBoundingClientRect().bottom, innerHeight]);
      expect(r[0]).toBeLessThan(40);
      expect(r[1]).toBeLessThan(r[2] * 0.75);
      expect(await p.page.textContent("#finP")).toContain("three candles");
      expect(await p.page.textContent("#finP")).not.toContain("eight");
      // every phone shows the server's final gelt
      for (const pl of fin) expect(await p.page.textContent("#standings")).toContain(`${pl.handle}${pl.gelt}`);
    }
    // minimize on one phone: card folds to a pill, the other phone is untouched
    await host.page.click("#finMin");
    expect(await host.page.isVisible("#fin .card")).toBe(false);
    expect(await host.page.isVisible("#finPill")).toBe(true);
    const winners = fin.filter((x) => x.gelt === top).map((x) => x.handle);
    expect(await host.page.textContent("#finPill")).toContain(winners.length > 1 ? "tie" : `${winners[0]} wins`);
    expect(await sis.page.isVisible("#fin .card")).toBe(true);
    // backgrounding and coming back keeps it minimized and still in sync
    await host.background();
    await host.foreground();
    await allInSync(pairs, api, slug);
    expect(await host.page.isVisible("#finPill")).toBe(true);
    await host.page.click("#finPill");
    expect(await host.page.isVisible("#fin .card")).toBe(true);
    expect(await host.page.isVisible("#finPill")).toBe(false);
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
