import { describe, expect, it } from "vitest";
import { IDLE_SKIP_MS, applyIdleSkips, applySpin, end, join, leave, newGame, publicView, start, GameError } from "../src/game";

const H = 3600_000;
const host = { id: "a", token: "ta", handle: "Nathan", character: "marvin" };
function table(n: number, seats = n) {
  const g = newGame({ slug: "taco-moon-42", now: 0, seats, host });
  const chars = ["edgar", "jasper", "barney", "pickle"];
  for (let i = 1; i < n; i++) join(g, { id: "p" + i, token: "t" + i, handle: "P" + i, character: chars[i - 1], now: 0 });
  return g;
}

describe("lobby", () => {
  it("rejects bad seat counts", () => {
    expect(() => newGame({ slug: "x", now: 0, seats: 1, host })).toThrow(GameError);
    expect(() => newGame({ slug: "x", now: 0, seats: 6, host })).toThrow(GameError);
  });
  it("keeps one friend and one handle per seat", () => {
    const g = table(1, 3);
    expect(() => join(g, { id: "b", token: "tb", handle: "nathan", character: "edgar", now: 0 })).toThrow(/handle/);
    expect(() => join(g, { id: "b", token: "tb", handle: "Sam", character: "marvin", now: 0 })).toThrow(/friend/);
  });
  it("starts by itself when the table fills, and everyone antes", () => {
    const g = table(5);
    expect(g.status).toBe("playing");
    expect(g.pot).toBe(5);
    expect(g.players.every((p) => p.gelt === 9)).toBe(true);
    expect(() => join(g, { id: "z", token: "tz", handle: "Late", character: "taco", now: 0 })).toThrow();
  });
  it("can start early with 2 of 4 seats and closes the rest", () => {
    const g = table(2, 4);
    start(g, "a", 5);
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
    applySpin(g, "a", 1, 3); // gimel takes all 4
    expect(g.pot).toBe(0);
    applySpin(g, "p1", 0, 4); // nun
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
    expect(g.players[g.turn].id).toBe("p1");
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
