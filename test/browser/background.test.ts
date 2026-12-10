// Phones going to the background, freezing, losing their socket silently, or dropping off the network,
// while other players keep spinning. Each phone must end up showing exactly what the server has.
import { afterAll, afterEach, beforeAll, describe, expect, inject, it } from "vitest";
import type { Browser } from "playwright";
import { Api, H, sleep } from "../support/api";
import { FAST, Phone, allInSync, launch, noErrors } from "../support/phone";

let browser: Browser;
let api: Api;
let phones: Phone[] = [];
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

/** A started 3-player table with Sis watching on a phone. */
async function setup(n = 3) {
  const t = await api.table(n);
  const sis = await Phone.open(browser, api.base, `/g/${t.slug}`, { slug: t.slug, token: t.seats[1].token, label: "Sis" });
  phones.push(sis);
  await sis.inSync(api, t.slug, t.seats[1].playerId);
  return { t, sis, sisId: t.seats[1].playerId };
}

describe("phones going to the background", () => {
  it("hidden with a silently dead socket: catches up the moment it comes back", async () => {
    const { t, sis, sisId } = await setup();
    await sis.background();
    sis.zombie = true; // socket looks open but nothing arrives
    await api.spinCurrent(t); // Nathan
    await sleep(FAST.wake + 200);
    sis.zombie = false;
    await sis.foreground();
    await sis.inSync(api, t.slug, sisId, 8000);
  });

  it("socket closed while hidden: no reconnect storm in the background, reconnects on return", async () => {
    const { t, sis, sisId } = await setup();
    await sis.background();
    const before = sis.sockets.length;
    await sis.dropSocket();
    await api.spinCurrent(t);
    await api.spinCurrent(t, false).catch(() => {}); // Sis's turn: spin from "another device"? no: only the current player can
    await sleep(7000); // the reconnect timer runs out while hidden
    expect(sis.sockets.length).toBe(before); // stayed quiet in the background
    await sis.foreground();
    await sis.inSync(api, t.slug, sisId, 8000);
    expect(sis.sockets.length).toBe(before + 1);
  });

  it("frozen by the browser (timers and frames stopped) through a whole night", async () => {
    const { t, sis, sisId } = await setup();
    await sis.freeze();
    for (let i = 0; i < 3; i++) await api.spinCurrent(t); // includes Sis's own turn, spun elsewhere
    await sleep(500);
    await sis.thaw();
    await sis.inSync(api, t.slug, sisId, 10000);
    expect((await sis.screen()).night).toBe(2);
  });

  it("frozen with a dead socket, many spins later: one jump to the right state, nothing stuck", async () => {
    const { t, sis, sisId } = await setup(4);
    await sis.freeze();
    sis.zombie = true;
    for (let i = 0; i < 9; i++) await api.spinCurrent(t, i % 3 === 0);
    sis.zombie = false;
    await sis.thaw();
    await sis.inSync(api, t.slug, sisId, 12000);
  });

  it("it becomes my turn while my phone is in the background: the tab title says so when I'm back", async () => {
    const { t, sis, sisId } = await setup();
    if ((await api.state(t.slug)).turnPlayerId === sisId) await api.spinCurrent(t);
    await sis.inSync(api, t.slug, sisId);
    await sis.background();
    await api.until(t, sisId); // now Sis's turn
    await sis.foreground();
    await sis.inSync(api, t.slug, sisId);
    expect((await sis.screen()).title).toContain("Your turn");
  });

  it("12 hours pass while backgrounded: the skip shows when I'm back", async () => {
    const { t, sis, sisId } = await setup();
    await sis.freeze();
    await api.clock(t.slug, 12 * H + 1000); // whoever was up is skipped
    await sis.thaw();
    await sis.inSync(api, t.slug, sisId);
    expect((await sis.screen()).msg).toMatch(/skipped/);
  });
});

describe("new nights and refills while a phone is away", () => {
  it("frozen across a new night: the order badges show the new night's order when it's back", async () => {
    const { t, sis, sisId } = await setup();
    await sis.freeze();
    for (let i = 0; i < 3; i++) await api.spinCurrent(t, false, 0);
    await sis.thaw();
    const s = await sis.inSync(api, t.slug, sisId, 10000);
    expect(s.night).toBe(2);
    const badges = await sis.page.$$eval("#board .pl .ord", (os) => os.map((o) => (o as HTMLElement).hidden ? "" : o.textContent));
    const want = s.players.map((p: any) => String(s.order.indexOf(p.id) + 1));
    expect(badges).toEqual(want);
  });
  it("a refill that happens while the socket is dead shows up in the totals", async () => {
    const { t, sis, sisId } = await setup();
    sis.zombie = true;
    await sis.background();
    await api.spinCurrent(t, false, 1); // Gimel empties the pot, everyone puts one back
    sis.zombie = false;
    await sis.foreground();
    const s = await sis.inSync(api, t.slug, sisId, 8000);
    expect(s.pot).toBe(3);
  });
  it("switching a power on while the socket is dead still reaches the server, and the screen agrees", async () => {
    const { t, sis, sisId } = await setup();
    sis.zombie = true;
    await sis.page.click("#pow");
    await sis.page.waitForFunction(() => document.querySelector("#pow")?.getAttribute("aria-pressed") === "true");
    sis.zombie = false;
    expect((await api.state(t.slug)).players.find((p: any) => p.id === sisId).armed).toBe(true);
    await sis.inSync(api, t.slug, sisId);
  });
});

describe("network trouble while the app is open", () => {
  it("socket dies silently with the screen on: the watchdog notices and reconnects", async () => {
    const { t, sis, sisId } = await setup();
    const before = sis.sockets.length;
    sis.zombie = true;
    await api.spinCurrent(t);
    await sleep(FAST.stale + FAST.ping + 500);
    sis.zombie = false;
    await sis.inSync(api, t.slug, sisId, 8000);
    expect(sis.sockets.length).toBeGreaterThan(before);
  });

  it("even if the socket never recovers, the slow poll keeps the screen right", async () => {
    const { t, sis, sisId } = await setup();
    sis.zombie = true; // stays dead for the whole test, every new socket too
    await api.spinCurrent(t);
    await sis.inSync(api, t.slug, sisId, FAST.poll * 4 + 4000);
    sis.zombie = false;
  });

  it("offline (Wi-Fi to cellular) and back online", async () => {
    const { t, sis, sisId } = await setup();
    await sis.offline(true);
    await api.spinCurrent(t);
    await sleep(1500);
    await sis.offline(false);
    await sis.inSync(api, t.slug, sisId, 10000);
  });

  it("server closes the socket while visible: reconnects by itself", async () => {
    const { t, sis, sisId } = await setup();
    const before = sis.sockets.length;
    await sis.dropSocket();
    await api.spinCurrent(t);
    await sis.inSync(api, t.slug, sisId, 12000);
    await sleep(7000);
    expect(sis.sockets.length).toBeGreaterThan(before);
  });

  it("returning from the back/forward cache revives the connection", async () => {
    const { t, sis, sisId } = await setup();
    sis.zombie = true;
    await api.spinCurrent(t);
    sis.zombie = false;
    await sis.page.evaluate(() => window.dispatchEvent(new PageTransitionEvent("pageshow", { persisted: true })));
    await sis.inSync(api, t.slug, sisId, 5000);
  });

  it("my spin request fails mid-air: the screen recovers and lets me try again", async () => {
    const { t, sis, sisId } = await setup();
    await api.until(t, sisId);
    await sis.inSync(api, t.slug, sisId);
    await sis.page.route("**/spin", (r) => r.abort("internetdisconnected"));
    await sis.page.click("#spin");
    await sleep(3000);
    await sis.page.unroute("**/spin");
    await sis.inSync(api, t.slug, sisId, 10000);
    expect((await sis.screen()).spinEnabled).toBe(true);
    // ignore the expected network error in the console for this test
    sis.errors = sis.errors.filter((e) => !/spin|Network|fetch/i.test(e));
  });
});
