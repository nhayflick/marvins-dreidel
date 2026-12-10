// Edge cases of the rules, one behaviour per test.
import { describe, expect, it } from "vitest";
import {
  BONUS_NIGHTS, CHARACTERS, IDLE_SKIP_MS, MAX_LOG, NIGHTS, POWERS, STARTING_GELT,
  applyIdleSkips, applySpin, bonusOf, cleanCharacter, cleanHandle, end, join, leave, newGame, nextDeadline,
  publicView, randomFace, start, GameError, type GameState, type Face,
} from "../../src/game";
import { setOrderPicker } from "../../src/game";
import { afterAll as _afterAll, beforeAll as _beforeAll } from "vitest";
// These tests were written for a fixed order: first spinner moves one seat each night.
_beforeAll(() => setOrderPicker((seats, night) => seats.map((_, k) => seats[(k + night - 1) % seats.length])));
_afterAll(() => setOrderPicker(null));
import { SLUG_RE, newSlug, newToken } from "../../src/slug";

const host = (character = "marvin") => ({ id: "a", token: "ta", handle: "Nathan", character });
function table(chars: string[], seats = chars.length): GameState {
  const g = newGame({ slug: "taco-moon-42", now: 0, seats, host: host(chars[0]) });
  chars.slice(1).forEach((c, i) => join(g, { id: "p" + (i + 1), token: "t" + (i + 1), handle: "P" + (i + 1), character: c, now: 0 }));
  if (g.status === "lobby") start(g, "a", 0);
  g.bonus = {};
  return g;
}
const cur = (g: GameState) => g.players[g.turn];
const spin = (g: GameState, f: Face, power = false, t = 1) => applySpin(g, cur(g).id, f, t, { power });
const lastSpin = (g: GameState) => g.log.filter((e) => e.kind === "spin").pop() as any;
const sum = (g: GameState) => g.players.reduce((a, p) => a + p.gelt, 0) + g.pot;
const err = (fn: () => unknown, status: number) => {
  try {
    fn();
  } catch (e) {
    expect(e).toBeInstanceOf(GameError);
    expect((e as GameError).status).toBe(status);
    return;
  }
  throw new Error("expected a GameError " + status);
};

describe("handles and friends", () => {
  it("trims, collapses spaces and strips control and angle characters", () => {
    expect(cleanHandle("  Big   Sis  ")).toBe("Big Sis");
    expect(cleanHandle("<b>Bob</b>")).toBe("bBob/b");
    expect(cleanHandle("a\u0000b\u001fc")).toBe("abc");
  });
  it("rejects empty, too long, and non-string handles", () => {
    for (const h of ["", "   ", "<>", "x".repeat(21), 5, null, undefined, {}]) err(() => cleanHandle(h), 400);
    expect(cleanHandle("x".repeat(20))).toHaveLength(20);
    expect(cleanHandle("🕎 Sis")).toBe("🕎 Sis");
  });
  it("accepts exactly the six friends", () => {
    for (const c of CHARACTERS) expect(cleanCharacter(c)).toBe(c);
    for (const c of ["Marvin", "dog", "", 1, null, "__proto__", "toString"]) err(() => cleanCharacter(c), 400);
  });
  it("handle clashes ignore case", () => {
    const g = newGame({ slug: "s-s-11", now: 0, seats: 3, host: host() });
    err(() => join(g, { id: "b", token: "tb", handle: "NATHAN", character: "taco", now: 0 }), 409);
  });
  it("every friend has a power with a name and description", () => {
    for (const c of CHARACTERS) {
      expect(POWERS[c].name.length).toBeGreaterThan(0);
      expect(POWERS[c].desc.length).toBeGreaterThan(0);
    }
  });
});

describe("seats and starting", () => {
  it("every table is an open lobby of up to 5, whatever seat count an old app sends", () => {
    for (const s of [2, 3, "9", null, undefined, -1]) expect(newGame({ slug: "x", now: 0, seats: s, host: host() }).seats).toBe(5);
  });
  it("people keep joining until 5 are seated; nobody starts the game but the host", () => {
    const g = newGame({ slug: "x", now: 0, host: host() });
    ["edgar", "jasper", "barney", "pickle"].forEach((c, i) => join(g, { id: "q" + i, token: "tq" + i, handle: "Q" + i, character: c, now: 0 }));
    expect(g.status).toBe("lobby"); // full, but still waiting for the host
    err(() => join(g, { id: "z", token: "tz", handle: "Six", character: "taco", now: 0 }), 409);
    err(() => start(g, "q0", 1), 403);
    start(g, "a", 1);
    expect(g.status).toBe("playing");
  });
  it("a guest leaving the lobby frees a spot for someone new", () => {
    const g = newGame({ slug: "x", now: 0, host: host() });
    ["edgar", "jasper", "barney", "pickle"].forEach((c, i) => join(g, { id: "q" + i, token: "tq" + i, handle: "Q" + i, character: c, now: 0 }));
    leave(g, "q2", 1);
    join(g, { id: "z", token: "tz", handle: "Six", character: "taco", now: 2 });
    expect(g.players).toHaveLength(5);
  });
  it("no joining once full or started", () => {
    const g = table(["marvin", "edgar"]);
    err(() => join(g, { id: "z", token: "tz", handle: "Late", character: "taco", now: 1 }), 409);
  });
  it("can't start alone, twice, or as an outsider", () => {
    const g = newGame({ slug: "x", now: 0, seats: 3, host: host() });
    err(() => start(g, "a", 0), 409);
    join(g, { id: "b", token: "tb", handle: "B", character: "taco", now: 0 });
    err(() => start(g, "nobody", 0), 403);
    err(() => start(g, "b", 0), 403); // only the host
    start(g, "a", 0);
    err(() => start(g, "a", 0), 409);
    expect(g.seats).toBe(2); // the table closes at whoever is seated
  });
  it("starting antes 1 from everyone and sets the first spinner to the host's seat", () => {
    const g = table(["marvin", "edgar", "jasper"]);
    expect(g.pot).toBe(3);
    expect(g.players.every((p) => p.gelt === STARTING_GELT - 1)).toBe(true);
    expect(cur(g).id).toBe("a");
  });
  it("bonus nights: exactly two, never night 1, each double or wild", () => {
    for (let i = 0; i < 300; i++) {
      const g = newGame({ slug: "x", now: 0, seats: 2, host: host() });
      join(g, { id: "b", token: "tb", handle: "B", character: "taco", now: 0 });
      start(g, "a", 0);
      const keys = Object.keys(g.bonus!).map(Number);
      expect(keys).toHaveLength(BONUS_NIGHTS);
      for (const k of keys) {
        expect(k).toBeGreaterThanOrEqual(2);
        expect(k).toBeLessThanOrEqual(NIGHTS);
        expect(["double", "wild"]).toContain(g.bonus![k]);
      }
    }
  });
  it("a double night 1 would never happen, but night 2's double ante only takes what a player has", () => {
    const g = table(["marvin", "edgar"]);
    g.bonus = { 2: "double" };
    g.players[1].gelt = 0; // broke before the double ante (pot still has their earlier gelt)
    g.players[1].gelt = 1;
    const before = sum(g);
    spin(g, 0);
    spin(g, 0); // night 2 starts
    expect(g.night).toBe(2);
    expect(g.players[1].gelt).toBe(0);
    expect(sum(g)).toBe(before);
  });
});

describe("turns", () => {
  it("rejects spins out of turn, by outsiders, in the lobby and after the end", () => {
    const g = table(["marvin", "edgar"]);
    err(() => applySpin(g, "p1", 0, 1), 409);
    err(() => applySpin(g, "zzz", 0, 1), 409);
    const l = newGame({ slug: "x", now: 0, seats: 3, host: host() });
    err(() => applySpin(l, "a", 0, 1), 409);
    end(g, "a", 2);
    err(() => applySpin(g, "a", 0, 3), 409);
  });
  it("each night everyone spins exactly once, first spinner rotating by seat", () => {
    const g = table(["marvin", "edgar", "jasper"]);
    for (let night = 1; night <= NIGHTS; night++) {
      expect(g.night).toBe(night);
      const order: string[] = [];
      for (let k = 0; k < 3; k++) {
        order.push(cur(g).id);
        spin(g, 0);
      }
      expect(new Set(order).size).toBe(3);
      expect(order[0]).toBe(["a", "p1", "p2"][(night - 1) % 3]);
    }
    expect(g.status).toBe("finished");
  });
  it("rotation skips a first spinner who left", () => {
    const g = table(["marvin", "edgar", "jasper"]);
    leave(g, "p1", 1);
    spin(g, 0); // a
    spin(g, 0); // p2 (p1 left) -> night 2 should start with p1, who left, so p2
    expect(g.night).toBe(2);
    expect(cur(g).id).toBe("p2");
    spin(g, 0);
    expect(cur(g).id).toBe("a");
    spin(g, 0);
    expect(g.night).toBe(3);
  });
  it("turnStartedAt resets on every turn change and on spin-again", () => {
    const g = table(["marvin", "edgar"]);
    applySpin(g, "a", 0, 50, { power: true }); // Marvin spins again
    expect(g.turnStartedAt).toBe(50);
    expect(cur(g).id).toBe("a");
    applySpin(g, "a", 0, 60);
    expect(g.turnStartedAt).toBe(60);
    expect(cur(g).id).toBe("p1");
  });
  it("feel values are clamped and sanitised", () => {
    const g = table(["marvin", "edgar"]);
    applySpin(g, "a", 0, 1, { str: 99, dir: 7 });
    expect(lastSpin(g).str).toBe(1);
    expect(lastSpin(g).dir).toBe(1);
    applySpin(g, "p1", 0, 1, { str: "lots", dir: -1 });
    expect(lastSpin(g).str).toBe(0.6);
    expect(lastSpin(g).dir).toBe(-1);
    applySpin(g, "p1" === cur(g).id ? "p1" : "a", 0, 1, { str: -5 });
    expect(lastSpin(g).str).toBe(0.3);
  });
  it("power must be exactly true; truthy strings don't arm it", () => {
    const g = table(["marvin", "edgar"]);
    applySpin(g, "a", 0, 1, { power: "yes" });
    expect(lastSpin(g).again).toBe(false);
    expect(g.players[0].powerUsed).toBeFalsy();
  });
});

describe("the faces", () => {
  it("Gimel on an empty pot gives nothing (only possible when nobody can refill it)", () => {
    const g = table(["marvin", "edgar", "jasper"]);
    g.players[1].gelt = 0;
    g.players[2].gelt = 0;
    spin(g, 1); // a takes the pot, then refills it alone
    expect(g.pot).toBe(1);
    spin(g, 1); // p1 takes that 1; now a and p1 can refill
    expect(g.pot).toBe(2);
    g.players[0].gelt = 0;
    g.players[1].gelt = 0;
    g.pot = 0;
    spin(g, 1); // p2: empty pot, nobody can refill
    expect(lastSpin(g).delta).toBe(0);
  });
  it("the refill: everyone who still has gelt puts one in, players who left don't", () => {
    const g = table(["marvin", "edgar", "jasper", "barney"]);
    leave(g, "p3", 0);
    g.players[2].gelt = 0;
    spin(g, 1); // a takes 4
    const r = g.log.at(-1) as any;
    expect(r.kind).toBe("refill");
    expect(g.pot).toBe(2); // a and p1
    expect(g.players.map((p) => p.gelt)).toEqual([9 + 4 - 1, 8, 0, 9]);
  });
  it("no refill when the night's last spin empties the pot: the new night's ante fills it", () => {
    const g = table(["marvin", "edgar"]);
    spin(g, 0);
    spin(g, 1); // last spin of night 1 takes the pot
    expect(g.log.filter((e) => e.kind === "refill")).toHaveLength(0);
    expect(g.pot).toBe(2);
  });
  it("Marvin's spin-again on an emptied pot: refilled before he spins again", () => {
    const g = table(["marvin", "edgar"]);
    g.pot = 0;
    g.players[1].gelt += 2;
    spin(g, 0, true); // pot was empty... nun, again
    expect(g.pot).toBe(2);
  });
  it("Hei rounds up, and on a pot of 1 takes it", () => {
    const g = table(["marvin", "edgar", "jasper"]);
    spin(g, 2); // pot 3 -> takes 2
    expect(lastSpin(g).delta).toBe(2);
    spin(g, 2); // pot 1 -> takes 1, then everyone refills
    expect(lastSpin(g).delta).toBe(1);
    expect(lastSpin(g).pot).toBe(0);
    expect(g.pot).toBe(3);
  });
  it("Shin with no gelt pays nothing and the player still gets turns", () => {
    const g = table(["marvin", "edgar"]);
    g.players[0].gelt = 0;
    spin(g, 3);
    expect(lastSpin(g).delta).toBe(0);
    spin(g, 0);
    expect(cur(g).id).toBe("p1"); // night 2 first is p1
    spin(g, 0);
    expect(cur(g).id).toBe("a");
  });
  it("a broke player doesn't ante, and gelt never goes negative", () => {
    const g = table(["marvin", "edgar"]);
    g.players[0].gelt = 0;
    spin(g, 0);
    spin(g, 0);
    expect(g.players[0].gelt).toBe(0);
    expect(g.pot).toBe(2 + 1);
  });
  it("wild night: Gimel and Hei both take the whole pot", () => {
    const g = table(["marvin", "edgar"]);
    g.bonus = { 1: "wild" };
    spin(g, 2);
    expect(lastSpin(g).pot).toBe(0);
    expect(lastSpin(g).delta).toBe(2);
    expect(bonusOf(g)).toBe("wild");
  });
  it("double night: Shin pays 2, but only what the player has", () => {
    const g = table(["marvin", "edgar"]);
    g.bonus = { 1: "double" };
    spin(g, 3);
    expect(lastSpin(g).delta).toBe(-2);
    g.players[1].gelt = 1;
    spin(g, 3);
    expect(lastSpin(g).delta).toBe(-1);
  });
});

describe("powers, every corner", () => {
  it("once used, can't be armed again (409), and powerUsed shows in the public view", () => {
    const g = table(["jasper", "edgar"]);
    spin(g, 0, true);
    expect(g.players[0].powerUsed).toBe(true);
    spin(g, 0);
    spin(g, 0); // night 2: p1 first, then a
    err(() => spin(g, 0, true), 409);
    expect(publicView(g, 0).players[0].powerUsed).toBe(true);
  });
  it("Jasper with a pot of 1 fetches 1, with an empty pot fetches 0 and the power is still used", () => {
    const g = table(["jasper", "edgar"]);
    g.pot = 1;
    g.players[0].gelt += 1; // keep totals honest
    g.players[0].gelt -= 1;
    spin(g, 0, true);
    expect(lastSpin(g).fetched).toBe(1);
    const h = table(["jasper", "edgar"]);
    h.players[1].gelt += h.pot;
    h.pot = 0;
    spin(h, 0, true);
    expect(lastSpin(h).fetched).toBe(0);
    expect(h.players[0].powerUsed).toBe(true);
  });
  it("Jasper's fetch then Gimel takes what's left", () => {
    const g = table(["jasper", "edgar", "taco"]);
    spin(g, 1, true); // pot 3: fetch 2, then Gimel takes 1
    expect(lastSpin(g).fetched).toBe(2);
    expect(lastSpin(g).delta).toBe(1);
    expect(lastSpin(g).gelt).toBe(12);
    expect(g.players[0].gelt).toBe(11); // after the refill
  });
  it("Edgar's power only fires on Shin", () => {
    const g = table(["edgar", "marvin"]);
    spin(g, 1, true);
    expect(g.players[0].powerUsed).toBeFalsy();
    spin(g, 0);
    spin(g, 0);
    spin(g, 3, true);
    expect(lastSpin(g).delta).toBe(0);
    expect(lastSpin(g).power).toBe("edgar");
  });
  it("Edgar on a double night's Shin still pays nothing", () => {
    const g = table(["edgar", "marvin"]);
    g.bonus = { 1: "double" };
    spin(g, 3, true);
    expect(lastSpin(g).delta).toBe(0);
  });
  it("Barney: Gimel and Hei count normally and don't use the power", () => {
    const g = table(["barney", "marvin"]);
    spin(g, 2, true);
    expect(g.players[0].powerUsed).toBeFalsy();
    expect(lastSpin(g).delta).toBe(1);
  });
  it("Barney's Nun doesn't count either; he spins again", () => {
    const g = table(["barney", "marvin"]);
    spin(g, 0, true);
    expect(lastSpin(g).again).toBe(true);
    expect(cur(g).id).toBe("a");
  });
  it("Marvin: spin-again happens only once, his next Nun ends the turn", () => {
    const g = table(["marvin", "edgar"]);
    spin(g, 0, true);
    spin(g, 0);
    expect(cur(g).id).toBe("p1");
  });
  it("Marvin's spin-again on the last spin of the night keeps the night open", () => {
    const g = table(["edgar", "marvin"]);
    spin(g, 0);
    spin(g, 0, true); // marvin, last of night 1
    expect(g.night).toBe(1);
    expect(cur(g).id).toBe("p1");
    spin(g, 0);
    expect(g.night).toBe(2);
  });
  it("Marvin's spin-again on the very last spin of the game", () => {
    const g = table(["marvin", "edgar"]);
    while (!(g.night === NIGHTS && cur(g).id === "a")) spin(g, 0); // marvin spins last on night 8
    spin(g, 0, true);
    expect(g.status).toBe("playing");
    spin(g, 0);
    expect(g.status).toBe("finished");
  });
  it("Pickle: nobody else has gelt -> nothing stolen but power used", () => {
    const g = table(["pickle", "edgar"]);
    g.players[1].gelt = 0;
    spin(g, 0, true);
    expect(lastSpin(g).stole).toBeUndefined();
    expect(g.players[0].powerUsed).toBe(true);
  });
  it("Pickle never steals from a player who left, or from herself", () => {
    const g = table(["pickle", "edgar", "taco"]);
    g.players[1].gelt = 50;
    leave(g, "p1", 0);
    spin(g, 0, true);
    expect(lastSpin(g).stole.from).toBe("p2");
  });
  it("Pickle steals from the first of tied leaders", () => {
    const g = table(["pickle", "edgar", "taco"]);
    spin(g, 0, true);
    expect(lastSpin(g).stole.from).toBe("p1");
  });
  it("Taco without power takes half; with power on Gimel the power isn't used", () => {
    const g = table(["taco", "edgar", "marvin"]);
    spin(g, 1, true);
    expect(g.players[0].powerUsed).toBeFalsy();
  });
  it("Taco on a wild night's Hei: takes the pot via wild, power not needed but used if armed", () => {
    const g = table(["taco", "edgar"]);
    g.bonus = { 1: "wild" };
    spin(g, 2, true);
    expect(lastSpin(g).pot).toBe(0);
  });
  it("powers never create or destroy gelt", () => {
    for (const c of CHARACTERS) {
      for (const f of [0, 1, 2, 3] as Face[]) {
        const others = CHARACTERS.filter((x) => x !== c).slice(0, 2);
        const g = table([c, ...others]);
        const before = sum(g);
        spin(g, f, true);
        expect(sum(g), `${c} face ${f}`).toBe(before);
      }
    }
  });
});

describe("idle skips", () => {
  it("no deadline outside play", () => {
    const g = newGame({ slug: "x", now: 0, seats: 3, host: host() });
    expect(nextDeadline(g)).toBeNull();
    expect(applyIdleSkips(g, 10 * IDLE_SKIP_MS)).toBe(false);
  });
  it("exactly at the deadline skips; one ms before doesn't", () => {
    const g = table(["marvin", "edgar"]);
    expect(applyIdleSkips(g, IDLE_SKIP_MS - 1)).toBe(false);
    expect(applyIdleSkips(g, IDLE_SKIP_MS)).toBe(true);
    expect(cur(g).id).toBe("p1");
    expect(g.turnStartedAt).toBe(IDLE_SKIP_MS);
  });
  it("calling it twice for the same moment doesn't double-skip", () => {
    const g = table(["marvin", "edgar"]);
    applyIdleSkips(g, IDLE_SKIP_MS + 5);
    const seq = g.seq;
    expect(applyIdleSkips(g, IDLE_SKIP_MS + 5)).toBe(false);
    expect(g.seq).toBe(seq);
  });
  it("a skipped player keeps their gelt and still antes; skips count up and reset on a spin", () => {
    const g = table(["marvin", "edgar"]);
    applyIdleSkips(g, IDLE_SKIP_MS);
    expect(g.players[0].skips).toBe(1);
    applySpin(g, "p1", 0, IDLE_SKIP_MS + 1);
    expect(g.players[0].gelt).toBe(8);
    applySpin(g, "p1", 0, IDLE_SKIP_MS + 2); // night 2: p1 first
    applySpin(g, "a", 0, IDLE_SKIP_MS + 3);
    expect(g.players[0].skips).toBe(0);
  });
  it("skips never trip over a player who left", () => {
    const g = table(["marvin", "edgar", "jasper"]);
    leave(g, "p1", 0);
    applyIdleSkips(g, 3 * IDLE_SKIP_MS);
    for (const e of g.log) if (e.kind === "skip") expect(e.playerId).not.toBe("p1");
  });
  it("skip entries are stamped with the deadline, not the late moment they were noticed", () => {
    const g = table(["marvin", "edgar"]);
    applyIdleSkips(g, IDLE_SKIP_MS * 2.5);
    const skips = g.log.filter((e) => e.kind === "skip");
    expect(skips.map((e) => e.t)).toEqual([IDLE_SKIP_MS, 2 * IDLE_SKIP_MS]);
  });
});

describe("leaving and ending, every corner", () => {
  it("leaving twice or after the end does nothing; outsiders get 403", () => {
    const g = table(["marvin", "edgar", "jasper"]);
    leave(g, "p2", 1);
    const seq = g.seq;
    leave(g, "p2", 2);
    expect(g.seq).toBe(seq);
    err(() => leave(g, "nobody", 3), 403);
    end(g, "a", 4);
    leave(g, "p1", 5);
    expect(g.status).toBe("ended");
  });
  it("the host can leave mid-game, and the game carries on", () => {
    const g = table(["marvin", "edgar", "jasper"]);
    leave(g, "a", 1);
    expect(g.status).toBe("playing");
    expect(cur(g).id).toBe("p1");
  });
  it("leavers can't win even with the most gelt", () => {
    const g = table(["marvin", "edgar", "jasper"]);
    g.players[2].gelt = 99;
    leave(g, "p2", 1);
    while (g.status === "playing") spin(g, 0);
    expect(g.winnerIds).not.toContain("p2");
  });
  it("a tie shares the win", () => {
    const g = table(["marvin", "edgar"]);
    while (g.status === "playing") spin(g, 0);
    expect(g.winnerIds.sort()).toEqual(["a", "p1"]);
  });
  it("ending a finished or ended game does nothing; non-host can't", () => {
    const g = table(["marvin", "edgar"]);
    err(() => end(g, "p1", 1), 403);
    end(g, "a", 1);
    const seq = g.seq;
    end(g, "a", 2);
    expect(g.seq).toBe(seq);
  });
  it("the host can end a lobby", () => {
    const g = newGame({ slug: "x", now: 0, seats: 3, host: host() });
    end(g, "a", 1);
    expect(g.status).toBe("ended");
    expect(nextDeadline(g)).toBeNull();
  });
  it("a leaver in the lobby frees their friend for someone else", () => {
    const g = newGame({ slug: "x", now: 0, seats: 3, host: host() });
    join(g, { id: "b", token: "tb", handle: "B", character: "taco", now: 0 });
    leave(g, "b", 1);
    join(g, { id: "c", token: "tc", handle: "B", character: "taco", now: 2 });
    expect(g.players.map((p) => p.id)).toEqual(["a", "c"]);
  });
});

describe("public view and log", () => {
  it("never exposes tokens", () => {
    const g = table(["marvin", "edgar", "jasper"]);
    const s = JSON.stringify(publicView(g, 0));
    for (const t of ["ta", "t1", "t2"]) expect(s).not.toContain(`"${t}"`);
    expect(s).not.toContain("token");
  });
  it("hides the bonus nights in the lobby and shows them once playing", () => {
    const g = newGame({ slug: "x", now: 0, seats: 3, host: host() });
    g.bonus = { 3: "wild" };
    expect(publicView(g, 0).bonus).toEqual({});
    join(g, { id: "b", token: "tb", handle: "B", character: "taco", now: 0 });
    start(g, "a", 0);
    expect(Object.keys(publicView(g, 0).bonus)).toHaveLength(2);
  });
  it("turnPlayerId and turnDeadline are null when not playing", () => {
    const g = table(["marvin", "edgar"]);
    end(g, "a", 1);
    const v = publicView(g, 1);
    expect(v.turnPlayerId).toBeNull();
    expect(v.turnDeadline).toBeNull();
  });
  it("the public log is the last 60 entries and seq counts all of them", () => {
    const g = table(["marvin", "edgar", "jasper", "barney", "pickle"]);
    while (g.status === "playing") spin(g, 0);
    const v = publicView(g, 0);
    expect(v.log.length).toBeLessThanOrEqual(60);
    expect(v.seq).toBe(g.seq);
    expect(v.log).toEqual(g.log.slice(-60));
    const big = table(["marvin", "edgar", "jasper", "barney", "pickle"]);
    for (let i = 0; i < 100; i++) {
      big.log.push({ t: i, kind: "skip", playerId: "a" });
      big.seq++;
    }
    const bv = publicView(big, 0);
    expect(bv.log).toHaveLength(60);
    expect(bv.seq).toBe(big.seq);
    expect(bv.seq).toBeGreaterThan(60);
  });
  it("the stored log is capped", () => {
    const g = table(["marvin", "edgar"]);
    for (let i = 0; i < MAX_LOG + 50 && g.status === "playing"; i++) applySpin(g, cur(g).id, 0, i, { power: i === 0 });
    expect(g.log.length).toBeLessThanOrEqual(MAX_LOG);
  });
});

describe("randomness and addresses", () => {
  it("randomFace covers all four faces roughly evenly", () => {
    const n = [0, 0, 0, 0];
    for (let i = 0; i < 8000; i++) n[randomFace()]++;
    for (const k of n) expect(k).toBeGreaterThan(1700);
  });
  it("slugs match the route pattern and tokens are long and unique", () => {
    const toks = new Set<string>();
    for (let i = 0; i < 500; i++) {
      expect(newSlug()).toMatch(SLUG_RE);
      const t = newToken();
      expect(t).toMatch(/^[A-Za-z0-9_-]{24}$/);
      toks.add(t);
    }
    expect(toks.size).toBe(500);
    expect(SLUG_RE.test("taco-moon-4")).toBe(false);
    expect(SLUG_RE.test("Taco-moon-42")).toBe(false);
    expect(SLUG_RE.test("taco-moon-42/../x")).toBe(false);
  });
});
