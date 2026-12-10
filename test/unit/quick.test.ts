// Quick mode: a three-night game with one bonus night.
import { describe, expect, it } from "vitest";
import { MODES, NIGHTS, applyIdleSkips, applySpin, IDLE_SKIP_MS, join, newGame, publicView, start, type Face, type GameState } from "../../src/game";

function table(mode: unknown, n = 3): GameState {
  const g = newGame({ slug: "taco-moon-42", now: 0, mode, host: { id: "a", token: "ta", handle: "Nathan", character: "marvin" } });
  ["edgar", "jasper", "barney", "pickle"].slice(0, n - 1).forEach((c, i) => join(g, { id: "p" + i, token: "t" + i, handle: "P" + i, character: c, now: 0 }));
  start(g, "a", 0);
  return g;
}
const sum = (g: GameState) => g.players.reduce((a, p) => a + p.gelt, 0) + g.pot;

describe("quick mode", () => {
  it("is three nights; anything other than 'quick' is the classic eight", () => {
    expect(table("quick").nights).toBe(3);
    for (const m of ["classic", undefined, "QUICK", 3, "turbo"]) expect(table(m).nights).toBe(NIGHTS);
    expect(MODES.quick.nights).toBe(3);
  });
  it("finishes after night 3 with everyone spinning once a night, books balanced", () => {
    for (let rep = 0; rep < 100; rep++) {
      const g = table("quick", 2 + (rep % 4));
      const T = sum(g);
      let spins = 0;
      while (g.status === "playing") {
        applySpin(g, g.players[g.turn].id, ((rep + spins) % 4) as Face, ++spins);
        expect(sum(g)).toBe(T);
      }
      expect(g.night).toBe(3);
      expect(g.log.filter((e) => e.kind === "night")).toHaveLength(3);
      expect(g.winnerIds.length).toBeGreaterThan(0);
    }
  });
  it("has exactly one bonus night, on night 2 or 3", () => {
    const seen = new Set<string>();
    for (let i = 0; i < 200; i++) {
      const keys = Object.keys(table("quick").bonus!);
      expect(keys).toHaveLength(1);
      expect(["2", "3"]).toContain(keys[0]);
      seen.add(keys[0]);
    }
    expect(seen.size).toBe(2);
  });
  it("the public view says which mode and how many nights", () => {
    const v = publicView(table("quick"), 0);
    expect(v.mode).toBe("quick");
    expect(v.nights).toBe(3);
    const c = publicView(table(undefined), 0);
    expect(c.mode).toBe("classic");
    expect(c.nights).toBe(8);
  });
  it("games saved before modes existed are eight nights", () => {
    const g = table("quick");
    delete g.nights;
    delete g.mode;
    expect(publicView(g, 0).nights).toBe(8);
  });
  it("an abandoned quick game finishes after its 3 nights of skips", () => {
    const g = table("quick", 2);
    applyIdleSkips(g, 6 * IDLE_SKIP_MS);
    expect(g.status).toBe("finished");
  });
});
