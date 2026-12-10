import { describe, expect, it } from "vitest";
import { IDLE_SKIP_MS, applyIdleSkips, applySpin, end, join, leave, newGame, publicView, start, GameError } from "../../src/game";
import { setOrderPicker } from "../../src/game";
import { afterAll as _afterAll, beforeAll as _beforeAll } from "vitest";
// These tests were written for a fixed order: first spinner moves one seat each night.
_beforeAll(() => setOrderPicker((seats, night) => seats.map((_, k) => seats[(k + night - 1) % seats.length])));
_afterAll(() => setOrderPicker(null));

const H = 3600_000;
const host = { id: "a", token: "ta", handle: "Nathan", character: "marvin" };
function table(n: number, seats = n) {
  const g = newGame({ slug: "taco-moon-42", now: 0, seats, host });
  const chars = ["edgar", "jasper", "barney", "pickle"];
  for (let i = 1; i < n; i++) join(g, { id: "p" + i, token: "t" + i, handle: "P" + i, character: chars[i - 1], now: 0 });
  if (n === seats && n >= 2) start(g, "a", 0); // the host starts once everyone expected is in
  g.bonus = {}; // tests opt in to bonus nights explicitly
  return g;
}

describe("lobby", () => {
  it("tables hold up to 5", () => {
    expect(newGame({ slug: "x", now: 0, host }).seats).toBe(5);
    expect(GameError).toBeTruthy();
  });
  it("keeps one friend and one handle per seat", () => {
    const g = table(1, 3);
    expect(() => join(g, { id: "b", token: "tb", handle: "nathan", character: "edgar", now: 0 })).toThrow(/handle/);
    expect(() => join(g, { id: "b", token: "tb", handle: "Sam", character: "marvin", now: 0 })).toThrow(/friend/);
  });
  it("the host starts a full table, and everyone antes", () => {
    const g = table(5);
    expect(g.status).toBe("playing");
    expect(g.pot).toBe(5);
    expect(g.players.every((p) => p.gelt === 9)).toBe(true);
    expect(() => join(g, { id: "z", token: "tz", handle: "Late", character: "taco", now: 0 })).toThrow();
  });
  it("can start early with 2 of 4 seats and closes the rest", () => {
    const g = table(2, 4);
    start(g, "a", 5);
    g.bonus = {};
    expect(g.status).toBe("playing");
    expect(g.seats).toBe(2);
    expect(publicView(g, 5).players[0]).not.toHaveProperty("token");
  });
});

describe("spinning", () => {
  it("applies gimel, hei, shin, nun and enforces turn order", () => {
    const g = table(2); // pot 2, both 9
    expect(() => applySpin(g, "p1", 0, 1)).toThrow(/turn/);
    applySpin(g, "a", 2, 1); // hei: ceil(2/2)=1
    expect([g.players[0].gelt, g.pot]).toEqual([10, 1]);
    applySpin(g, "p1", 3, 2); // shin: put one in -> night 2, ante
    expect(g.night).toBe(2);
    expect(g.pot).toBe(1 + 1 + 2);
    expect(g.players[g.turn].id).toBe("p1"); // night 2: p1 spins first
    applySpin(g, "p1", 1, 3); // gimel takes all 4, then the empty pot is refilled
    expect(g.pot).toBe(2);
    expect(g.log.at(-1)!.kind).toBe("refill");
    applySpin(g, "a", 0, 4); // nun
    expect(g.night).toBe(3);
  });
  it("ends after night 8 with the most gelt winning", () => {
    const g = table(2);
    for (let i = 0; i < 16; i++) applySpin(g, g.players[g.turn].id, g.turn === 0 ? 1 : 0, i);
    expect(g.status).toBe("finished");
    expect(g.winnerIds).toEqual(["a"]);
    expect(g.players[0].gelt + g.players[1].gelt + g.pot).toBe(20);
  });
});

describe("idle skip", () => {
  it("skips a quiet player after 12 hours and chains for the next one", () => {
    const g = table(3);
    expect(applyIdleSkips(g, 11 * H)).toBe(false);
    expect(applyIdleSkips(g, 12 * H)).toBe(true);
    expect(g.players[g.turn].id).toBe("p1");
    expect(g.turnStartedAt).toBe(12 * H);
    applyIdleSkips(g, 30 * H); // p1 due at 24h, p2 due at 36h
    expect(g.players[g.turn].id).toBe("p2");
    expect(g.log.filter((e) => e.kind === "skip").length).toBe(2);
  });
  it("eventually finishes a fully abandoned game", () => {
    const g = table(2);
    applyIdleSkips(g, 100 * 24 * H);
    expect(g.status).toBe("finished");
    expect(g.log.filter((e) => e.kind === "skip").length).toBe(16);
    expect(g.turnStartedAt).toBe(15 * IDLE_SKIP_MS);
  });
});

describe("leaving and ending", () => {
  it("frees a lobby seat but keeps the host", () => {
    const g = table(2, 4);
    leave(g, "p1", 1);
    expect(g.players.map((p) => p.id)).toEqual(["a"]);
    expect(() => leave(g, "a", 1)).toThrow(/host/);
  });
  it("mid-game a leaver gets no turns or ante, and their turn passes on", () => {
    const g = table(3);
    leave(g, "a", 1); // it was a's turn
    expect(g.players[g.turn].id).toBe("p1");
    applySpin(g, "p1", 0, 2);
    applySpin(g, "p2", 0, 3); // night 2: a doesn't ante
    expect(g.night).toBe(2);
    expect(g.players[0].gelt).toBe(9);
    expect(g.players[g.turn].id).toBe("p2"); // night 2's order is among the two still playing
  });
  it("finishes when only one player is left", () => {
    const g = table(2);
    leave(g, "p1", 1);
    expect(g.status).toBe("finished");
    expect(g.winnerIds).toEqual(["a"]);
  });
  it("only the host can end it for everyone", () => {
    const g = table(3);
    expect(() => end(g, "p1", 1)).toThrow(/host/);
    end(g, "a", 1);
    expect(g.status).toBe("ended");
    expect(publicView(g, 1).turnDeadline).toBeNull();
  });
});

describe("rotation and bonus nights", () => {
  const spinner = (g: ReturnType<typeof table>) => g.players[g.turn].id;
  it("rotates who spins first each night", () => {
    const g = table(3);
    const firsts: string[] = [];
    for (let night = 1; night <= 4; night++) {
      firsts.push(spinner(g));
      for (let k = 0; k < 3; k++) applySpin(g, spinner(g), 0, night * 10 + k);
    }
    expect(firsts).toEqual(["a", "p1", "p2", "a"]);
  });
  it("picks two bonus nights after night 1 at the start", () => {
    const g = newGame({ slug: "x", now: 0, seats: 2, host });
    join(g, { id: "b", token: "tb", handle: "B", character: "taco", now: 0 });
    start(g, "a", 0);
    const keys = Object.keys(g.bonus!);
    expect(keys.length).toBe(2);
    expect(keys.every((k) => +k >= 2 && +k <= 8)).toBe(true);
  });
  it("double night: ante 2 and Shin pays 2", () => {
    const g = table(2);
    g.bonus = { "2": "double" };
    applySpin(g, "a", 0, 1);
    applySpin(g, "p1", 0, 2); // night 2 starts, everyone antes 2
    expect(g.pot).toBe(2 + 4);
    expect(g.players.map((p) => p.gelt)).toEqual([7, 7]);
    applySpin(g, spinner(g), 3, 3);
    expect(g.pot).toBe(8);
  });
  it("wild night: Hei takes the whole pot", () => {
    const g = table(2);
    g.bonus = { "2": "wild" };
    applySpin(g, "a", 0, 1);
    applySpin(g, "p1", 0, 2);
    const who = spinner(g);
    applySpin(g, who, 2, 3);
    expect((g.log.filter((e) => e.kind === "spin").pop() as any).pot).toBe(0); // took it all
    expect(g.pot).toBe(2); // refilled
    expect(g.players.find((p) => p.id === who)!.gelt).toBe(8 + 4 - 1);
  });
});

describe("friend powers", () => {
  // table(): a=marvin, p1=edgar, p2=jasper, p3=barney, p4=pickle
  const five = () => table(5); // pot 5, everyone 9, a spins first
  it("Marvin spins again after a Nun", () => {
    const g = five();
    applySpin(g, "a", 0, 1, { power: true });
    expect(g.players[g.turn].id).toBe("a");
    expect(g.players[0].powerUsed).toBe(true);
    expect(() => applySpin(g, "a", 0, 2, { power: true })).toThrow(/already/);
  });
  it("an armed power that doesn't fire stays unused", () => {
    const g = five();
    applySpin(g, "a", 1, 1, { power: true }); // gimel, not nun
    expect(g.players[0].powerUsed).toBeFalsy();
    expect(g.players[g.turn].id).toBe("p1");
  });
  it("Edgar pays nothing on a Shin", () => {
    const g = five();
    applySpin(g, "a", 0, 1);
    applySpin(g, "p1", 3, 2, { power: true });
    expect(g.players[1].gelt).toBe(9);
    expect(g.pot).toBe(5);
  });
  it("Jasper fetches 2 before spinning", () => {
    const g = five();
    applySpin(g, "a", 0, 1);
    applySpin(g, "p1", 0, 2);
    applySpin(g, "p2", 2, 3, { power: true }); // fetch 2 -> pot 3, hei takes 2
    expect(g.players[2].gelt).toBe(9 + 2 + 2);
    expect(g.pot).toBe(1);
  });
  it("Barney's Shin doesn't count and he spins again", () => {
    const g = five();
    for (const id of ["a", "p1", "p2"]) applySpin(g, id, 0, 1);
    applySpin(g, "p3", 3, 2, { power: true });
    expect(g.players[3].gelt).toBe(9);
    expect(g.players[g.turn].id).toBe("p3");
  });
  it("Pickle takes 1 from the leader", () => {
    const g = five();
    applySpin(g, "a", 1, 1); // a takes pot: 14, then the refill: a 13, everyone else 8
    for (const id of ["p1", "p2", "p3"]) applySpin(g, id, 0, 2);
    applySpin(g, "p4", 0, 3, { power: true });
    // a 13 -> 12 (stolen), pickle 8 -> 9; then night 2's ante takes 1 from each
    expect(g.players[0].gelt).toBe(11);
    expect(g.players[4].gelt).toBe(8);
    const spin = g.log.filter((e) => e.kind === "spin").pop() as any;
    expect(spin.stole).toBeTruthy();
  });
  it("Taco eats the whole pot on a Hei", () => {
    const g = newGame({ slug: "x", now: 0, seats: 2, host: { ...host, character: "taco" } });
    join(g, { id: "b", token: "tb", handle: "B", character: "edgar", now: 0 });
    start(g, "a", 0);
    g.bonus = {};
    applySpin(g, "a", 2, 1, { power: true });
    expect((g.log.filter((e) => e.kind === "spin").pop() as any).pot).toBe(0);
    expect(g.pot).toBe(2); // refilled
    expect(g.players[0].gelt).toBe(10);
  });
});

describe("random full games keep the books straight", () => {
  const FACES = [0, 1, 2, 3] as const;
  for (let seed = 1; seed <= 300; seed++) {
    it(`game ${seed}`, () => {
      let r = seed * 7919;
      const rnd = (n: number) => ((r = (r * 1103515245 + 12345) & 0x7fffffff), r % n);
      const n = 2 + rnd(4);
      const g = table(n, n);
      if (g.status !== "playing") start(g, g.hostId, 1);
      g.bonus = { [2 + rnd(7)]: rnd(2) ? "double" : "wild", [2 + rnd(7)]: rnd(2) ? "double" : "wild" };
      const total = () => g.players.reduce((a, p) => a + p.gelt, 0) + g.pot;
      const T = total();
      let t = 10, guard = 0;
      const spunBy: Record<string, Set<string>> = {};
      while (g.status === "playing" && guard++ < 500) {
        const p = g.players[g.turn];
        expect(p.left).toBeFalsy();
        const before = { night: g.night };
        const roll = rnd(20);
        if (roll === 0 && g.players.filter((x) => !x.left).length > 2) {
          leave(g, g.players[rnd(n)].id, ++t);
        } else if (roll === 1) {
          applyIdleSkips(g, g.turnStartedAt + IDLE_SKIP_MS);
        } else {
          applySpin(g, p.id, FACES[rnd(4)], ++t, { power: !p.powerUsed && rnd(3) === 0 });
          const e = g.log[g.log.length - 1].kind === "spin" ? g.log[g.log.length - 1] : g.log.filter((x) => x.kind === "spin").pop();
          if (e && e.kind === "spin") {
            expect(e.night).toBe(before.night);
            if (!e.again) (spunBy[before.night] ??= new Set()).has(p.id) ? expect.fail(`${p.id} spun twice on night ${before.night}`) : spunBy[before.night].add(p.id);
          }
        }
        expect(total()).toBe(T);
        for (const q of g.players) expect(q.gelt).toBeGreaterThanOrEqual(0);
        expect(g.pot).toBeGreaterThanOrEqual(0);
      }
      expect(g.status).toBe("finished");
      expect(total()).toBe(T);
    });
  }
});

describe("log entries carry exact totals", () => {
  it("spin entries record the spinner's gelt and the night; night entries record the ante", () => {
    const g = table(2, 2);
    g.bonus = { 2: "double" };
    applySpin(g, g.players[g.turn].id, 1, 2);
    const s1 = g.log.filter((e) => e.kind === "spin").pop() as any;
    expect(s1.night).toBe(1);
    expect(s1.gelt).toBe(11);
    applySpin(g, g.players[g.turn].id, 0, 3);
    const nightEntry = g.log.filter((e) => e.kind === "night").pop() as any;
    expect(nightEntry.night).toBe(2);
    expect(nightEntry.ante).toBe(2);
  });
});
