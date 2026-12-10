// Shuffled spin order each night, powers that stay switched on, and pot refills, with the real shuffle.
import { describe, expect, it } from "vitest";
import { IDLE_SKIP_MS, NIGHTS, applyIdleSkips, applySpin, arm, end, join, leave, newGame, publicView, start, GameError, type GameState, type Face } from "../../src/game";

function table(chars: string[]): GameState {
  const g = newGame({ slug: "taco-moon-42", now: 0, seats: chars.length, host: { id: "a", token: "ta", handle: "Nathan", character: chars[0] } });
  chars.slice(1).forEach((c, i) => join(g, { id: "p" + (i + 1), token: "t" + (i + 1), handle: "P" + (i + 1), character: c, now: 0 }));
  start(g, "a", 0);
  g.bonus = {};
  return g;
}
const cur = (g: GameState) => g.players[g.turn];
const nights = (g: GameState) => g.log.filter((e) => e.kind === "night") as any[];
const lastSpin = (g: GameState) => g.log.filter((e) => e.kind === "spin").pop() as any;
const sum = (g: GameState) => g.players.reduce((a, p) => a + p.gelt, 0) + g.pot;

describe("shuffled spin order", () => {
  it("each night's order is a permutation of the players still playing, and it's followed exactly", () => {
    for (let rep = 0; rep < 30; rep++) {
      const g = table(["marvin", "edgar", "jasper", "barney", "pickle"]);
      while (g.status === "playing") {
        const n = nights(g).at(-1);
        expect([...n.order].sort()).toEqual(g.players.filter((p) => !p.left).map((p) => p.id).sort());
        expect(n.first).toBe(n.order[0]);
        const spunBy: string[] = [];
        const night = g.night;
        while (g.status === "playing" && g.night === night) {
          spunBy.push(cur(g).id);
          applySpin(g, cur(g).id, 0, 1);
        }
        expect(spunBy).toEqual(n.order);
      }
    }
  });
  it("orders actually vary (not always seat order)", () => {
    const firsts = new Set<string>();
    const orders = new Set<string>();
    for (let i = 0; i < 60; i++) {
      const g = table(["marvin", "edgar", "jasper", "barney"]);
      firsts.add(nights(g)[0].first);
      orders.add(nights(g)[0].order.join());
    }
    expect(firsts.size).toBe(4);
    expect(orders.size).toBeGreaterThan(8);
  });
  it("every seat goes first about equally often", () => {
    const n: Record<string, number> = {};
    for (let i = 0; i < 2000; i++) {
      const g = table(["marvin", "edgar", "jasper"]);
      const f = nights(g)[0].first;
      n[f] = (n[f] ?? 0) + 1;
    }
    for (const k of ["a", "p1", "p2"]) expect(n[k]).toBeGreaterThan(560);
  });
  it("public view shows tonight's order and progress", () => {
    const g = table(["marvin", "edgar", "jasper"]);
    const v = publicView(g, 0);
    expect(v.order).toEqual(nights(g)[0].order);
    expect(v.spunTonight).toBe(0);
    applySpin(g, cur(g).id, 0, 1);
    expect(publicView(g, 0).spunTonight).toBe(1);
    expect(publicView(g, 0).turnPlayerId).toBe(v.order[1]);
  });
  it("a player who leaves drops out of tonight's remaining order and next night's", () => {
    const g = table(["marvin", "edgar", "jasper"]);
    const order = nights(g)[0].order as string[];
    const leaver = order[2];
    leave(g, leaver, 1);
    applySpin(g, cur(g).id, 0, 2);
    applySpin(g, cur(g).id, 0, 3);
    expect(g.night).toBe(2);
    expect(nights(g)[1].order).not.toContain(leaver);
    expect(nights(g)[1].order).toHaveLength(2);
  });
  it("the current spinner leaving passes to the next in tonight's order", () => {
    const g = table(["marvin", "edgar", "jasper"]);
    const order = nights(g)[0].order as string[];
    leave(g, order[0], 1);
    expect(cur(g).id).toBe(order[1]);
  });
  it("idle skips follow tonight's order", () => {
    const g = table(["marvin", "edgar", "jasper"]);
    const order = nights(g)[0].order as string[];
    applyIdleSkips(g, 2 * IDLE_SKIP_MS);
    expect(g.log.filter((e) => e.kind === "skip").map((e: any) => e.playerId)).toEqual(order.slice(0, 2));
    expect(cur(g).id).toBe(order[2]);
  });
  it("games saved before shuffling existed carry on with the old one-seat rotation", () => {
    const g = table(["marvin", "edgar", "jasper"]);
    // what an old saved game looked like: no order, night 2, first spinner seat 1, one spin done
    delete g.order;
    g.night = 2;
    g.turn = 2;
    g.spunTonight = 1;
    applySpin(g, "p2", 0, 1);
    expect(cur(g).id).toBe("a");
    applySpin(g, "a", 0, 2);
    expect(g.night).toBe(3);
    expect(g.order).toHaveLength(3);
  });
});

describe("powers stay switched on until they fire", () => {
  it("arming carries over turns until its moment comes, then it's used up", () => {
    const g = table(["marvin", "edgar"]);
    arm(g, "a", true);
    let guard = 0;
    while (!g.players[0].powerUsed && guard++ < 40 && g.status === "playing") {
      const f: Face = cur(g).id === "a" ? (guard < 3 ? 1 : 0) : 1; // Marvin lands Gimel twice (no fire), then a Nun
      applySpin(g, cur(g).id, f, guard);
      if (lastSpin(g).playerId === "a" && f === 1) expect(g.players[0].armed).toBe(true);
    }
    expect(g.players[0].powerUsed).toBe(true);
    expect(g.players[0].armed).toBe(false);
  });
  it("arm and disarm any time during the game, even off-turn; not after using it, leaving, or outside play", () => {
    const g = table(["marvin", "edgar", "jasper"]);
    const notMe = g.players.find((p) => p !== cur(g))!;
    arm(g, notMe.id, true);
    expect(notMe.armed).toBe(true);
    arm(g, notMe.id, false);
    expect(notMe.armed).toBe(false);
    arm(g, notMe.id, "yes"); // only true switches it on
    expect(notMe.armed).toBe(false);
    expect(() => arm(g, "nobody", true)).toThrow(GameError);
    const jasper = g.players[2];
    while (cur(g) !== jasper) applySpin(g, cur(g).id, 0, 1);
    arm(g, jasper.id, true);
    applySpin(g, jasper.id, 0, 2); // Fetch! always fires
    expect(() => arm(g, jasper.id, true)).toThrow(/already used/);
    leave(g, "p1", 3);
    expect(() => arm(g, "p1", true)).toThrow(/left/);
    end(g, "a", 4);
    expect(() => arm(g, "a", true)).toThrow(/in progress/);
  });
  it("Jasper armed off-turn fetches on his next spin", () => {
    const g = table(["jasper", "edgar"]);
    arm(g, "a", true);
    while (cur(g).id !== "a") applySpin(g, cur(g).id, 0, 1);
    applySpin(g, "a", 0, 2);
    expect(lastSpin(g).power).toBe("jasper");
  });
  it("arming state is public so the table can see it, and powers never break the books", () => {
    for (let rep = 0; rep < 200; rep++) {
      const g = table(["marvin", "edgar", "jasper", "barney", "pickle"].slice(0, 2 + (rep % 4)));
      g.bonus = { [2 + (rep % 7)]: rep % 2 ? "double" : "wild" };
      const T = sum(g);
      for (const p of g.players) arm(g, p.id, true);
      expect(publicView(g, 0).players.every((p) => p.armed)).toBe(true);
      let t = 0;
      while (g.status === "playing") {
        applySpin(g, cur(g).id, ((rep + t) % 4) as Face, ++t);
        expect(sum(g)).toBe(T);
        expect(g.pot).toBeGreaterThanOrEqual(0);
      }
    }
  });
});

describe("refills with the real shuffle", () => {
  it("whenever a mid-night spin empties the pot, the next state has a refill (if anyone can pay)", () => {
    for (let rep = 0; rep < 100; rep++) {
      const g = table(["marvin", "edgar", "jasper"]);
      let t = 0;
      while (g.status === "playing") {
        const night = g.night;
        applySpin(g, cur(g).id, ((rep * 7 + t) % 4) as Face, ++t);
        const s = lastSpin(g);
        if (s.pot === 0 && g.status === "playing" && g.night === night && g.players.some((p) => p.gelt > 0)) {
          expect(g.log.at(-1)!.kind).toBe("refill");
          expect(g.pot).toBeGreaterThan(0);
        }
      }
      expect(nights(g)).toHaveLength(NIGHTS);
    }
  });
});
