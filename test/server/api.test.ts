// The real Worker + Durable Object under wrangler dev, over HTTP and websockets.
import { beforeAll, describe, expect, inject, it } from "vitest";
import { Api, H, sleep, total } from "../support/api";

let api: Api;
beforeAll(() => {
  api = new Api(inject("base"));
});

/** Collects websocket state messages for a game. */
async function listen(slug: string) {
  const ws = new WebSocket(api.base.replace("http", "ws") + `/api/games/${slug}/ws`);
  const states: any[] = [];
  const other: string[] = [];
  ws.onmessage = (e) => {
    const d = String(e.data);
    if (d === "pong") other.push(d);
    else states.push(JSON.parse(d).state);
  };
  await new Promise<void>((res, rej) => {
    ws.onopen = () => res();
    ws.onerror = () => rej(new Error("ws failed"));
  });
  const until = async (pred: (s: any) => boolean, ms = 5000) => {
    const end = Date.now() + ms;
    while (Date.now() < end) {
      const s = states.find(pred);
      if (s) return s;
      await sleep(30);
    }
    throw new Error("no matching websocket state; got seqs " + states.map((s) => s.seq).join(","));
  };
  return { ws, states, other, until, close: () => ws.close() };
}

describe("creating tables", () => {
  it("returns a friendly address, a secret seat token and a lobby", async () => {
    const r = await api.create("Nathan", "marvin", 3);
    expect(r.slug).toMatch(/^[a-z]+-[a-z]+-\d{2,3}$/);
    expect(r.token.length).toBeGreaterThanOrEqual(20);
    expect(r.state.status).toBe("lobby");
    expect(JSON.stringify(r.state)).not.toContain(r.token);
  });
  it("validates input", async () => {
    expect((await api.raw("", { body: { handle: "", character: "marvin", seats: 3 } })).status).toBe(400);
    expect((await api.raw("", { body: { handle: "A", character: "wolf", seats: 3 } })).status).toBe(400);
    expect((await api.raw("", { body: { handle: "A", character: "marvin", seats: 9 } })).status).toBe(200); // seat counts are ignored now
    expect((await api.raw("", { rawBody: "{nope" })).status).toBe(400);
    expect((await api.raw("", { rawBody: JSON.stringify({ handle: "x".repeat(5000) }) })).status).toBe(413);
    const arr = await api.raw("", { rawBody: "[1,2]" });
    expect(arr.status).toBe(400);
  });
  it("every response is JSON and uncached", async () => {
    const r = await fetch(api.base + "/api/games/no-such-12");
    expect(r.status).toBe(404);
    expect(r.headers.get("content-type")).toContain("application/json");
    expect(r.headers.get("cache-control")).toBe("no-store");
  });
});

describe("routing", () => {
  it("404s unknown tables, bad addresses and unknown actions", async () => {
    expect((await api.raw("/taco-moon-99")).status).toBe(404);
    expect((await api.raw("/NOT_A_SLUG")).status).toBe(404);
    expect((await api.raw("/taco-moon-99/spin/extra")).status).toBe(404);
    const t = await api.create("N", "marvin", 2);
    expect((await api.raw(`/${t.slug}/frobnicate`, { body: {} })).status).toBe(404);
    expect((await api.raw(`/${t.slug}/spin`, { method: "GET" })).status).toBe(404); // spin is POST only
  });
  it("serves the app for game links (single page app) and the API under /api only", async () => {
    const r = await fetch(api.base + "/g/taco-moon-42");
    expect(r.status).toBe(200);
    expect(await r.text()).toContain("<!DOCTYPE html>");
    const v = await fetch(api.base + "/vendor/three-r128.min.js");
    expect(v.status).toBe(200);
  });
  it("the test clock is refused for a table that doesn't exist", async () => {
    expect((await api.raw("/taco-moon-98/__clock", { body: { advance: 1 } })).status).toBe(404);
  });
});

describe("seats and tokens", () => {
  it("GET state tells you which seat your token holds, and nothing for a wrong one", async () => {
    const t = await api.table(2);
    const mine = await api.ok(`/${t.slug}`, { token: t.seats[1].token });
    expect(mine.playerId).toBe(t.seats[1].playerId);
    const wrong = await api.ok(`/${t.slug}`, { token: "bogus" });
    expect(wrong.playerId).toBeNull();
  });
  it("tokens from one table don't work at another", async () => {
    const a = await api.table(2);
    const b = await api.table(2);
    const r = await api.raw(`/${b.slug}/spin`, { body: {}, token: a.seats[0].token });
    expect(r.status).toBe(401);
  });
  it("no token, no spin/start/leave/end", async () => {
    const t = await api.create("N", "marvin", 3);
    for (const a of ["spin", "start", "leave", "end"]) expect((await api.raw(`/${t.slug}/${a}`, { body: {} })).status).toBe(401);
  });
  it("tokens never appear in any state, websocket message or log", async () => {
    const t = await api.table(3);
    const l = await listen(t.slug);
    await api.spinCurrent(t);
    await l.until((s) => s.seq > 0);
    const blobs = [JSON.stringify(await api.state(t.slug)), ...l.states.map((s) => JSON.stringify(s))];
    for (const seat of t.seats) for (const b of blobs) expect(b).not.toContain(seat.token);
    l.close();
  });
});

describe("joining", () => {
  it("an open lobby: people keep joining, the table waits for the host even when full", async () => {
    const h = await api.create("N", "marvin", 2);
    for (const [k, c] of ["edgar", "jasper", "barney", "pickle"].entries()) {
      const j = await api.join(h.slug, "P" + k, c);
      expect(j.state.status).toBe("lobby");
    }
    const full = await api.raw(`/${h.slug}/join`, { body: { handle: "Late", character: "taco" } });
    expect(full.status).toBe(409);
    expect(full.json.error).toMatch(/full/);
    const r = await api.ok(`/${h.slug}/start`, { body: {}, token: h.token });
    expect(r.state.status).toBe("playing");
    expect((await api.raw(`/${h.slug}/join`, { body: { handle: "Later", character: "taco" } })).status).toBe(409);
  });
  it("two people grabbing the same friend at once: exactly one gets it", async () => {
    const h = await api.create("N", "marvin", 4);
    const rs = await Promise.all(
      ["A", "B", "C", "D"].map((n) => api.raw(`/${h.slug}/join`, { body: { handle: n, character: "taco" } })),
    );
    expect(rs.filter((r) => r.status === 200)).toHaveLength(1);
    expect(rs.filter((r) => r.status === 409)).toHaveLength(3);
  });
  it("more people than spots at once: the lobby fills to exactly 5", async () => {
    const h = await api.create("N", "marvin", 3);
    const rs = await Promise.all(
      ["edgar", "jasper", "barney", "pickle", "taco"].map((c, i) => api.raw(`/${h.slug}/join`, { body: { handle: "P" + i, character: c } })),
    );
    expect(rs.filter((r) => r.status === 200)).toHaveLength(4);
    const s = await api.state(h.slug);
    expect(s.players).toHaveLength(5);
    expect(s.status).toBe("lobby");
  });
  it("joining while the host presses start: nobody ends up half-seated", async () => {
    const h = await api.create("N", "marvin", 3);
    await api.join(h.slug, "S", "taco");
    const [a, b] = await Promise.all([
      api.raw(`/${h.slug}/join`, { body: { handle: "Late", character: "edgar" } }),
      api.raw(`/${h.slug}/start`, { body: {}, token: h.token }),
    ]);
    expect(b.status).toBe(200);
    const s = await api.state(h.slug);
    expect(s.status).toBe("playing");
    expect(s.players).toHaveLength(a.status === 200 ? 3 : 2);
    expect(s.order).toHaveLength(s.players.length);
  });
  it("only the host can start, with at least 2; the start closes the table", async () => {
    const h = await api.create("N", "marvin", 5);
    expect((await api.raw(`/${h.slug}/start`, { body: {}, token: h.token })).status).toBe(409); // alone
    const j = await api.join(h.slug, "S", "taco");
    expect((await api.raw(`/${h.slug}/start`, { body: {}, token: j.token })).status).toBe(403);
    const r = await api.ok(`/${h.slug}/start`, { body: {}, token: h.token });
    expect(r.state.seats).toBe(2);
    expect(r.state.status).toBe("playing");
  });
});

describe("spinning", () => {
  it("the server rolls, the face is 0-3, and the turn passes", async () => {
    const t = await api.table(3);
    const order = (await api.state(t.slug)).order;
    const r = await api.spinCurrent(t);
    expect([0, 1, 2, 3]).toContain(r.face);
    expect(r.state.turnPlayerId).toBe(order[1]);
  });
  it("out-of-turn spins are refused", async () => {
    const t = await api.table(3);
    const s = await api.state(t.slug);
    for (const seat of t.seats.filter((x) => x.playerId !== s.turnPlayerId))
      expect((await api.raw(`/${t.slug}/spin`, { body: {}, token: seat.token })).status).toBe(409);
  });
  it("a double tap (two spins at once) only spins once", async () => {
    const t = await api.table(3);
    const tok = t.byId[(await api.state(t.slug)).turnPlayerId].token;
    const rs = await Promise.all([1, 2, 3].map(() => api.raw(`/${t.slug}/spin`, { body: {}, token: tok })));
    expect(rs.filter((r) => r.status === 200)).toHaveLength(1);
    const s = await api.state(t.slug);
    expect(s.log.filter((e: any) => e.kind === "spin")).toHaveLength(1);
  });
  it("everyone hammering spin at once never breaks turn order or totals", async () => {
    const t = await api.table(4);
    const before = total(await api.state(t.slug));
    for (let round = 0; round < 8; round++) {
      await Promise.all(t.seats.map((s) => api.raw(`/${t.slug}/spin`, { body: { power: round === 0 }, token: s.token })));
    }
    const s = await api.state(t.slug);
    expect(total(s)).toBe(before);
    // replay the log: within a night nobody spins twice unless a power gave them another go
    let night = 0;
    let seen = new Set<string>();
    for (const e of s.log) {
      if (e.kind === "night") {
        night = e.night;
        seen = new Set();
      }
      if (e.kind === "spin") {
        expect(seen.has(e.playerId), `${e.playerId} twice on night ${night}`).toBe(false);
        if (!e.again) seen.add(e.playerId);
      }
    }
  });
  it("using a power twice is refused", async () => {
    const t = await api.table(2, ["jasper", "pickle"]);
    const jasper = t.seats[0];
    const toJasper = async () => {
      while ((await api.state(t.slug)).turnPlayerId !== jasper.playerId) await api.spinCurrent(t);
    };
    await toJasper();
    await api.ok(`/${t.slug}/spin`, { body: { power: true }, token: jasper.token }); // Fetch! fires
    await toJasper();
    const r = await api.raw(`/${t.slug}/spin`, { body: { power: true }, token: jasper.token });
    expect(r.status).toBe(409);
  });
  it("a whole game to the end keeps every gelt, and names winners", async () => {
    const t = await api.table(3, ["jasper", "pickle", "taco"]);
    const first = await api.state(t.slug);
    const T = total(first);
    for (let i = 0; i < 40; i++) {
      const s = await api.state(t.slug);
      if (s.status !== "playing") break;
      await api.spinCurrent(t, i % 4 === 0);
      expect(total(await api.state(t.slug))).toBe(T);
    }
    const s = await api.state(t.slug);
    expect(s.status).toBe("finished");
    expect(s.winnerIds.length).toBeGreaterThan(0);
    const mx = Math.max(...s.players.map((p: any) => p.gelt));
    for (const id of s.winnerIds) expect(s.players.find((p: any) => p.id === id).gelt).toBe(mx);
    expect((await api.raw(`/${t.slug}/spin`, { body: {}, token: t.seats[0].token })).status).toBe(409);
  });
});

describe("playtest rules over the API", () => {
  it("each night has a new order everyone can see; spins follow it", async () => {
    const t = await api.table(4);
    for (let night = 1; night <= 2; night++) {
      const s = await api.state(t.slug);
      expect([...s.order].sort()).toEqual(t.seats.map((x) => x.playerId).sort());
      for (const id of s.order) {
        expect((await api.state(t.slug)).turnPlayerId).toBe(id);
        await api.spinCurrent(t);
      }
    }
  });
  it("arming over the API: off-turn, persists across spins, refused after use", async () => {
    const t = await api.table(2, ["jasper", "pickle"]);
    const jasper = t.seats[0];
    const r = await api.ok(`/${t.slug}/arm`, { body: { on: true }, token: jasper.token });
    expect(r.state.players[0].armed).toBe(true);
    while ((await api.state(t.slug)).turnPlayerId !== jasper.playerId) await api.spinCurrent(t);
    const sp = await api.spinCurrent(t);
    const e = sp.state.log.filter((x: any) => x.kind === "spin").pop();
    expect(e.power).toBe("jasper");
    expect((await api.raw(`/${t.slug}/arm`, { body: { on: true }, token: jasper.token })).status).toBe(409);
    expect((await api.raw(`/${t.slug}/arm`, { body: { on: true } })).status).toBe(401);
  });
  it("an emptied pot is refilled in the same update watchers receive", async () => {
    const t = await api.table(3);
    const l = await listen(t.slug);
    for (let i = 0; i < 24; i++) {
      const s = await api.state(t.slug);
      if (s.status !== "playing") break;
      await api.spinCurrent(t);
    }
    const final = await api.state(t.slug);
    await l.until((x) => x.seq === final.seq, 8000);
    for (const st of l.states) if (st.status === "playing" && st.log.at(-1)?.kind === "spin") {
      const e = st.log.at(-1);
      if (e.pot === 0 && st.players.some((p: any) => p.gelt > 0)) throw new Error("a state was broadcast with an empty pot and no refill");
    }
    l.close();
  });
});

describe("websockets", () => {
  it("sends the current state on connect, and every change after", async () => {
    const t = await api.table(2);
    const l = await listen(t.slug);
    const first = await l.until(() => true);
    expect(first.slug).toBe(t.slug);
    await api.spinCurrent(t);
    const after = await l.until((s) => s.seq > first.seq);
    expect(after.log.at(-1).kind === "spin" || after.log.some((e: any) => e.kind === "spin")).toBe(true);
    l.close();
  });
  it("answers ping with pong", async () => {
    const t = await api.create("N", "marvin", 2);
    const l = await listen(t.slug);
    l.ws.send("ping");
    const end = Date.now() + 3000;
    while (!l.other.includes("pong") && Date.now() < end) await sleep(30);
    expect(l.other).toContain("pong");
    l.close();
  });
  it("every watcher gets every update, in order", async () => {
    const t = await api.table(3);
    const ls = await Promise.all([1, 2, 3, 4].map(() => listen(t.slug)));
    for (let i = 0; i < 5; i++) await api.spinCurrent(t);
    const final = await api.state(t.slug);
    for (const l of ls) {
      await l.until((s) => s.seq === final.seq);
      const seqs = l.states.map((s) => s.seq);
      expect([...seqs].sort((a, b) => a - b)).toEqual(seqs);
      l.close();
    }
  });
  it("a closed socket doesn't break broadcasts to the others", async () => {
    const t = await api.table(2);
    const a = await listen(t.slug);
    const b = await listen(t.slug);
    a.close();
    await sleep(100);
    await api.spinCurrent(t);
    const s = await api.state(t.slug);
    await b.until((x) => x.seq === s.seq);
    b.close();
  });
  it("refuses a plain GET on the socket route and unknown tables", async () => {
    const t = await api.create("N", "marvin", 2);
    expect((await api.raw(`/${t.slug}/ws`)).status).toBe(426);
    const ws = new WebSocket(api.base.replace("http", "ws") + "/api/games/taco-moon-97/ws");
    const ok = await new Promise((res) => {
      ws.onopen = () => res(true);
      ws.onerror = () => res(false);
    });
    expect(ok).toBe(false);
    ws.close();
  });
});

describe("12 hour skips (test clock)", () => {
  it("a quiet player is skipped after 12 hours and watchers hear about it", async () => {
    const t = await api.table(3);
    const order = (await api.state(t.slug)).order;
    const l = await listen(t.slug);
    await api.clock(t.slug, 11 * H);
    expect((await api.state(t.slug)).turnPlayerId).toBe(order[0]);
    await api.clock(t.slug, 1 * H + 1000);
    const s = await l.until((x) => x.log.some((e: any) => e.kind === "skip"));
    expect(s.turnPlayerId).toBe(order[1]);
    l.close();
  });
  it("skips chain: 25 quiet hours skip two players", async () => {
    const t = await api.table(3);
    const order = (await api.state(t.slug)).order;
    const s = await api.clock(t.slug, 25 * H);
    expect(s.log.filter((e: any) => e.kind === "skip").map((e: any) => e.playerId)).toEqual(order.slice(0, 2));
    expect(s.turnPlayerId).toBe(order[2]);
  });
  it("reading the state repeatedly never double-skips", async () => {
    const t = await api.table(2);
    await api.clock(t.slug, 13 * H);
    const a = await api.state(t.slug);
    const b = await api.state(t.slug);
    expect(b.seq).toBe(a.seq);
  });
  it("an abandoned game eventually finishes on its own", async () => {
    const t = await api.table(2);
    const s = await api.clock(t.slug, 17 * 12 * H);
    expect(s.status).toBe("finished");
    expect(s.turnDeadline).toBeNull();
  });
  it("the deadline moves when someone spins", async () => {
    const t = await api.table(2);
    const a = await api.state(t.slug);
    await api.clock(t.slug, 6 * H);
    await api.spinCurrent(t);
    const b = await api.state(t.slug);
    expect(b.turnDeadline - a.turnDeadline).toBeGreaterThanOrEqual(6 * H);
  });
  it("the state includes the server's time so phones with wrong clocks can correct", async () => {
    const t = await api.table(2);
    const s = await api.clock(t.slug, 2 * H);
    expect(Math.abs(s.now - (Date.now() + 2 * H))).toBeLessThan(60_000);
  });
});

describe("leaving and ending", () => {
  it("guest leaves mid-game on their turn: the turn passes and they're dimmed", async () => {
    const t = await api.table(3);
    const order = (await api.state(t.slug)).order;
    await api.spinCurrent(t);
    const leaver = t.byId[order[1]];
    await api.ok(`/${t.slug}/leave`, { body: {}, token: leaver.token });
    const s = await api.state(t.slug);
    expect(s.players.find((p: any) => p.id === leaver.playerId).left).toBe(true);
    expect(s.turnPlayerId).toBe(order[2]);
    expect((await api.raw(`/${t.slug}/spin`, { body: {}, token: leaver.token })).status).toBe(409);
  });
  it("down to one player finishes the game", async () => {
    const t = await api.table(2);
    const r = await api.ok(`/${t.slug}/leave`, { body: {}, token: t.seats[1].token });
    expect(r.state.status).toBe("finished");
    expect(r.state.winnerIds).toEqual([t.seats[0].playerId]);
  });
  it("the host can't leave a lobby but can end it; guests can't end", async () => {
    const h = await api.create("N", "marvin", 3);
    const g = await api.join(h.slug, "S", "taco");
    expect((await api.raw(`/${h.slug}/leave`, { body: {}, token: h.token })).status).toBe(409);
    expect((await api.raw(`/${h.slug}/end`, { body: {}, token: g.token })).status).toBe(403);
    const r = await api.ok(`/${h.slug}/end`, { body: {}, token: h.token });
    expect(r.state.status).toBe("ended");
    expect((await api.raw(`/${h.slug}/join`, { body: { handle: "L", character: "edgar" } })).status).toBe(409);
  });
  it("watchers see the end", async () => {
    const t = await api.table(2);
    const l = await listen(t.slug);
    await api.ok(`/${t.slug}/end`, { body: {}, token: t.seats[0].token });
    await l.until((s) => s.status === "ended");
    l.close();
  });
});

describe("persistence", () => {
  it("a table survives being idle (state is stored, not just in memory)", async () => {
    const t = await api.table(2);
    await api.spinCurrent(t);
    const a = await api.state(t.slug);
    await sleep(500);
    const b = await api.state(t.slug);
    expect(b.seq).toBe(a.seq);
    expect(b.players).toEqual(a.players);
  });
});

describe("test-only forced faces", () => {
  it("the local test server honours testFace; the refill follows a Gimel", async () => {
    const t = await api.table(3);
    const r = await api.spinCurrent(t, false, 1);
    expect(r.face).toBe(1);
    expect(r.state.log.at(-1).kind).toBe("refill");
    expect(r.state.pot).toBe(3);
  });
});

describe("quick mode over the API", () => {
  it("a quick table plays 3 nights and finishes", async () => {
    const h = await api.ok("", { body: { handle: "N", character: "marvin", mode: "quick" } });
    expect(h.state.nights).toBe(3);
    expect(h.state.mode).toBe("quick");
    const g = await api.join(h.slug, "S", "taco");
    await api.ok(`/${h.slug}/start`, { body: {}, token: h.token });
    const t = { slug: h.slug, byId: { [h.playerId]: { token: h.token } as any, [g.playerId]: g } };
    for (let i = 0; i < 6; i++) await api.spinCurrent(t as any, false, 0);
    const s = await api.state(h.slug);
    expect(s.status).toBe("finished");
    expect(Object.keys(s.bonus)).toHaveLength(1);
  });
  it("unknown modes make a classic table", async () => {
    const h = await api.ok("", { body: { handle: "N", character: "marvin", mode: "lightning" } });
    expect(h.state.nights).toBe(8);
  });
});
