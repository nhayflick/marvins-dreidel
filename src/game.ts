// Pure game rules for online Marvin's Dreidel. No Cloudflare APIs here, so it is unit tested directly.
//
// Rules match the pass-the-phone game: everyone starts with 10 gelt. Each night a candle is lit,
// everyone with gelt puts one in the pot, and each friend takes one spin in seat order.
// After the eighth night, whoever has the most gelt wins.
//
// Online additions: an open lobby (up to 5 join, the host starts with 2 or more), one friend per
// player, a fresh spin order each night, and a player who doesn't spin within 12 hours is skipped.

export const MIN_SEATS = 2;
export const MAX_SEATS = 5;
export const NIGHTS = 8;
export const STARTING_GELT = 10;
export const IDLE_SKIP_MS = 12 * 60 * 60 * 1000;
export const MAX_LOG = 300;
export const BONUS_NIGHTS = 2;
/** Classic is the eight nights of Hanukkah; quick is a three-night game with one bonus night. */
export const MODES = { classic: { nights: 8, bonus: 2 }, quick: { nights: 3, bonus: 1 } } as const;
export type Mode = keyof typeof MODES;
export const nightsOf = (g: { nights?: number }) => g.nights ?? NIGHTS;

/** Bonus nights: "double" = everyone antes 2 and a Shin pays 2; "wild" = Hei counts as Gimel. */
export type Bonus = "double" | "wild";

export const CHARACTERS = ["marvin", "edgar", "jasper", "barney", "pickle", "taco"] as const;
export type CharacterId = (typeof CHARACTERS)[number];

/** 0 nun, 1 gimel, 2 hei, 3 shin (same order as the client's LET table). */
export type Face = 0 | 1 | 2 | 3;

export interface Player {
  id: string;
  token: string; // secret, never sent to other players
  handle: string;
  character: CharacterId;
  gelt: number;
  joinedAt: number;
  skips: number;
  left?: boolean; // gave up their seat mid-game: no more turns, no ante, can't win
  powerUsed?: boolean;
  armed?: boolean; // power switched on: fires on the first spin where its moment comes
}

/**
 * Each friend's once-per-game power. A player arms it with a spin; it fires only if its
 * condition is met (otherwise it stays unused for later). Jasper's and Pickle's always fire.
 */
export const POWERS: Record<CharacterId, { name: string; desc: string }> = {
  marvin: { name: "Puppy eyes", desc: "If you land a Nun, spin again." },
  edgar: { name: "Meant to do that", desc: "If you land a Shin, you pay nothing." },
  jasper: { name: "Fetch!", desc: "Bring back 2 gelt from the pot before you spin." },
  barney: { name: "Wise old owl", desc: "If you land a Nun or Shin, it doesn't count: spin again." },
  pickle: { name: "It will pay", desc: "After you spin, take 1 gelt from whoever is leading." },
  taco: { name: "Second helping", desc: "If you land a Hei, eat the whole pot instead of half." },
};

export type LogEntry =
  | { t: number; kind: "join"; playerId: string }
  | { t: number; kind: "start" }
  | { t: number; kind: "night"; night: number; pot: number; first: string; bonus?: Bonus; ante: number; order?: string[] }
  | { t: number; kind: "refill"; pot: number; ante: number } // the pot ran dry, everyone put one in
  | {
      t: number;
      kind: "spin";
      playerId: string;
      face: Face;
      delta: number;
      pot: number;
      str: number;
      dir: 1 | -1;
      power?: CharacterId; // a power fired on this spin
      again?: boolean; // the same player spins again
      fetched?: number; // Jasper: gelt taken from the pot before the roll
      stole?: { from: string; amount: number; gelt?: number }; // Pickle; gelt = the victim's total after
      night?: number; // the night this spin happened on
      gelt?: number; // the spinner's total right after this spin (before any new night's ante)
      bonus?: Bonus; // the bonus in effect for this spin
    }
  | { t: number; kind: "skip"; playerId: string }
  | { t: number; kind: "leave"; playerId: string }
  | { t: number; kind: "end"; winnerIds: string[]; endedBy?: string };

export interface GameState {
  slug: string;
  createdAt: number;
  status: "lobby" | "playing" | "finished" | "ended";
  seats: number;
  hostId: string;
  players: Player[];
  pot: number;
  night: number; // 1..nights
  nights?: number; // 8 (classic) or 3 (quick); missing on games saved before quick mode = 8
  mode?: Mode;
  turn: number; // index into players
  spunTonight?: number; // turns taken (or skipped) so far this night: an index into order
  order?: number[]; // tonight's spin order (player indices), shuffled at the start of each night
  bonus?: Record<string, Bonus>; // night number -> bonus
  turnStartedAt: number;
  winnerIds: string[];
  log: LogEntry[];
  seq: number; // total log entries ever written (log is trimmed, seq is not)
}

export class GameError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}

export function cleanHandle(raw: unknown): string {
  if (typeof raw !== "string") throw new GameError(400, "Pick a handle");
  const h = raw.replace(/[\u0000-\u001f\u007f<>]/g, "").trim().replace(/\s+/g, " ");
  if (h.length < 1 || h.length > 20) throw new GameError(400, "Handles are 1 to 20 characters");
  return h;
}

export function cleanCharacter(raw: unknown): CharacterId {
  if (typeof raw !== "string" || !(CHARACTERS as readonly string[]).includes(raw)) {
    throw new GameError(400, "Pick a friend");
  }
  return raw as CharacterId;
}

function log(g: GameState, e: LogEntry) {
  g.log.push(e);
  g.seq++;
  if (g.log.length > MAX_LOG) g.log.splice(0, g.log.length - MAX_LOG);
}

export function newGame(opts: {
  slug: string;
  now: number;
  seats?: unknown; // ignored: tables are open lobbies of up to MAX_SEATS
  mode?: unknown; // "quick" for three nights, anything else is classic
  host: { id: string; token: string; handle: unknown; character: unknown };
}): GameState {
  const seats = MAX_SEATS; // an open lobby: anyone with the link can sit down until it's full or the host starts
  const mode: Mode = opts.mode === "quick" ? "quick" : "classic";
  const g: GameState = {
    slug: opts.slug,
    createdAt: opts.now,
    status: "lobby",
    seats,
    hostId: opts.host.id,
    players: [],
    pot: 0,
    night: 1,
    nights: MODES[mode].nights,
    mode,
    turn: 0,
    turnStartedAt: opts.now,
    winnerIds: [],
    log: [],
    seq: 0,
  };
  join(g, { ...opts.host, now: opts.now });
  return g;
}

export function join(
  g: GameState,
  p: { id: string; token: string; handle: unknown; character: unknown; now: number },
): Player {
  if (g.status !== "lobby") throw new GameError(409, "This game already started");
  if (g.players.length >= g.seats) throw new GameError(409, `The table is full (${MAX_SEATS} players)`);
  const handle = cleanHandle(p.handle);
  const character = cleanCharacter(p.character);
  if (g.players.some((x) => x.handle.toLowerCase() === handle.toLowerCase())) {
    throw new GameError(409, "Someone at this table already has that handle");
  }
  if (g.players.some((x) => x.character === character)) {
    throw new GameError(409, "That friend is already taken");
  }
  const player: Player = { id: p.id, token: p.token, handle, character, gelt: STARTING_GELT, joinedAt: p.now, skips: 0 };
  g.players.push(player);
  log(g, { t: p.now, kind: "join", playerId: p.id });
  return player;
}

export function start(g: GameState, byPlayerId: string, now: number) {
  if (g.status !== "lobby") throw new GameError(409, "This game already started");
  if (byPlayerId !== g.hostId) throw new GameError(403, "Only the host can start the game");
  if (g.players.length < MIN_SEATS) throw new GameError(409, "Need at least 2 players");
  g.status = "playing";
  g.seats = g.players.length; // close the empty seats
  log(g, { t: now, kind: "start" });
  g.bonus = pickBonusNights(nightsOf(g), g.mode === "quick" ? MODES.quick.bonus : BONUS_NIGHTS);
  g.night = 1;
  startNight(g, now);
  g.turnStartedAt = now;
}

function rand(n: number): number {
  const b = new Uint32Array(1);
  crypto.getRandomValues(b);
  return b[0] % n;
}

function pickBonusNights(total: number, count: number): Record<string, Bonus> {
  const nights = Array.from({ length: total - 1 }, (_, i) => i + 2); // never night 1
  const out: Record<string, Bonus> = {};
  for (let i = 0; i < count && nights.length; i++) {
    const n = nights.splice(rand(nights.length), 1)[0];
    out[n] = rand(2) ? "double" : "wild";
  }
  return out;
}

export const bonusOf = (g: GameState): Bonus | undefined => g.bonus?.[g.night];

// Tonight's spin order: a fresh shuffle of the players still at the table. Tests can swap this out.
type OrderPicker = (seats: number[], night: number) => number[];
const shuffle: OrderPicker = (seats) => {
  const a = [...seats];
  for (let i = a.length - 1; i > 0; i--) {
    const j = rand(i + 1);
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
};
let pickOrder: OrderPicker = shuffle;
/** For tests only: choose the spin order (null puts the shuffle back). */
export function setOrderPicker(fn: OrderPicker | null) {
  pickOrder = fn ?? shuffle;
}

/** Games saved before shuffled orders existed rotate one seat per night; rebuild that order. */
function ensureOrder(g: GameState): number[] {
  if (!g.order) {
    const n = g.players.length;
    const first = (g.night - 1) % n;
    g.order = g.players.map((_, k) => (first + k) % n);
  }
  return g.order;
}

// A new night: a new spin order, then everyone antes.
function startNight(g: GameState, now: number) {
  const seats = g.players.map((_, i) => i).filter((i) => !g.players[i].left);
  const order = pickOrder(seats, g.night);
  if (order.length !== seats.length || [...order].sort().join() !== [...seats].sort().join()) throw new Error("bad spin order");
  g.order = order;
  g.spunTonight = 0;
  g.turn = order[0];
  const a = bonusOf(g) === "double" ? 2 : 1;
  for (const p of g.players) {
    if (p.left) continue;
    const pay = Math.min(a, p.gelt);
    p.gelt -= pay;
    g.pot += pay;
  }
  log(g, {
    t: now, kind: "night", night: g.night, pot: g.pot, first: g.players[g.turn].id, bonus: bonusOf(g), ante: a,
    order: order.map((i) => g.players[i].id),
  });
}

// When a spin empties the pot, everyone who can puts one back in so there's always something to win.
function refill(g: GameState, now: number) {
  let put = 0;
  for (const p of g.players) {
    if (p.left || p.gelt < 1) continue;
    p.gelt -= 1;
    put++;
  }
  if (!put) return;
  g.pot += put;
  log(g, { t: now, kind: "refill", pot: g.pot, ante: 1 });
}

function finish(g: GameState, now: number) {
  g.status = "finished";
  const still = g.players.filter((p) => !p.left);
  const mx = Math.max(...still.map((p) => p.gelt));
  g.winnerIds = still.filter((p) => p.gelt === mx).map((p) => p.id);
  log(g, { t: now, kind: "end", winnerIds: g.winnerIds });
}

// Move to the next player in tonight's order; after the last one a new night begins (or the game ends after night 8).
function advance(g: GameState, now: number) {
  const order = ensureOrder(g);
  for (;;) {
    g.spunTonight = (g.spunTonight ?? 0) + 1;
    if (g.spunTonight >= order.length) {
      if (g.night >= nightsOf(g)) return finish(g, now);
      g.night++;
      startNight(g, now);
      break;
    }
    g.turn = order[g.spunTonight];
    if (!g.players[g.turn].left) break; // players who left don't get turns
  }
  g.turnStartedAt = now;
}

/**
 * Give up your seat. In the lobby the seat opens up again (the host can't leave a lobby,
 * only end it). Mid-game the player keeps their gelt on the board but gets no more turns;
 * if fewer than two players remain, the game finishes.
 */
export function leave(g: GameState, playerId: string, now: number) {
  const i = g.players.findIndex((p) => p.id === playerId);
  if (i < 0) throw new GameError(403, "You're not seated at this game");
  if (g.status === "lobby") {
    if (playerId === g.hostId) throw new GameError(409, "The host can end the table instead");
    g.players.splice(i, 1);
    log(g, { t: now, kind: "leave", playerId });
    return;
  }
  if (g.status !== "playing") return;
  const p = g.players[i];
  if (p.left) return;
  p.left = true;
  log(g, { t: now, kind: "leave", playerId });
  if (g.players.filter((x) => !x.left).length < 2) return finish(g, now);
  if (g.turn === i) advance(g, now);
}

/** Switch your power on or off. It stays on until its moment comes, then it's used up. */
export function arm(g: GameState, playerId: string, on: unknown) {
  const p = g.players.find((x) => x.id === playerId);
  if (!p) throw new GameError(403, "You're not seated at this game");
  if (g.status !== "playing") throw new GameError(409, "The game isn't in progress");
  if (p.left) throw new GameError(409, "You left this game");
  if (p.powerUsed) throw new GameError(409, "You already used your power this game");
  p.armed = on === true;
}

/** The host ends the table for everyone. Nobody wins. */
export function end(g: GameState, playerId: string, now: number) {
  if (playerId !== g.hostId) throw new GameError(403, "Only the host can end the game for everyone");
  if (g.status === "finished" || g.status === "ended") return;
  g.status = "ended";
  g.winnerIds = [];
  log(g, { t: now, kind: "end", winnerIds: [], endedBy: playerId });
}

export function randomFace(): Face {
  const b = new Uint8Array(1);
  crypto.getRandomValues(b);
  return (b[0] & 3) as Face;
}

export function applySpin(
  g: GameState,
  playerId: string,
  face: Face,
  now: number,
  feel: { str?: unknown; dir?: unknown; power?: unknown } = {},
) {
  if (g.status !== "playing") throw new GameError(409, "The game isn't in progress");
  const p = g.players[g.turn];
  if (!p || p.id !== playerId) throw new GameError(409, "It's not your turn");
  const armed = (feel.power === true || p.armed === true) && !p.powerUsed;
  if (feel.power === true && p.powerUsed) throw new GameError(409, "You already used your power this game");
  const ch = p.character;
  let power: CharacterId | undefined;
  let again = false;
  let fetched: number | undefined;
  let stole: { from: string; amount: number; gelt?: number } | undefined;

  if (armed && ch === "jasper") {
    fetched = Math.min(2, g.pot);
    g.pot -= fetched;
    p.gelt += fetched;
    power = ch;
  }
  const bonus = bonusOf(g);
  let d = 0;
  if (armed && ch === "barney" && (face === 0 || face === 3)) {
    power = ch; // the landing doesn't count
    again = true;
  } else {
    if (face === 1 || (face === 2 && bonus === "wild")) d = g.pot;
    else if (face === 2) d = armed && ch === "taco" ? ((power = ch), g.pot) : Math.ceil(g.pot / 2);
    else if (face === 3) d = armed && ch === "edgar" ? ((power = ch), 0) : 0 - Math.min(p.gelt, bonus === "double" ? 2 : 1);
    else if (face === 0 && armed && ch === "marvin") {
      power = ch;
      again = true;
    }
  }
  p.gelt += d;
  g.pot -= d;
  if (armed && ch === "pickle") {
    power = ch;
    const others = g.players.filter((x) => x !== p && !x.left && x.gelt > 0);
    if (others.length) {
      const top = others.reduce((a, b) => (b.gelt > a.gelt ? b : a));
      top.gelt -= 1;
      p.gelt += 1;
      stole = { from: top.id, amount: 1, gelt: top.gelt };
    }
  }
  if (power) {
    p.powerUsed = true;
    p.armed = false;
  }
  p.skips = 0;
  // How hard and which way they flicked, so everyone watching sees a similar spin.
  const s = Number(feel.str);
  const str = Number.isFinite(s) ? Math.min(1, Math.max(0.3, s)) : 0.6;
  const dir = feel.dir === -1 ? -1 : 1;
  log(g, { t: now, kind: "spin", playerId: p.id, face, delta: d, pot: g.pot, str, dir, power, again, fetched, stole, night: g.night, gelt: p.gelt, bonus });
  if (again) g.turnStartedAt = now;
  else advance(g, now);
  if (g.status === "playing" && g.pot === 0) refill(g, now);
}

/** When the current player's 12 hours run out, or null when no skip is pending. */
export function nextDeadline(g: GameState): number | null {
  return g.status === "playing" ? g.turnStartedAt + IDLE_SKIP_MS : null;
}

/** Skip every player whose 12 hours ran out. Returns true if anything changed. */
export function applyIdleSkips(g: GameState, now: number): boolean {
  let changed = false;
  for (;;) {
    const due = nextDeadline(g);
    if (due === null || due > now) return changed;
    const p = g.players[g.turn];
    p.skips++;
    log(g, { t: due, kind: "skip", playerId: p.id });
    advance(g, due); // the next player's 12 hours start when the skip happened
    changed = true;
  }
}

export interface PublicState {
  slug: string;
  status: GameState["status"];
  seats: number;
  hostId: string;
  players: Omit<Player, "token">[];
  pot: number;
  night: number;
  nights: number;
  mode: Mode;
  turnPlayerId: string | null;
  order: string[]; // tonight's spin order, as player ids
  spunTonight: number; // how far through tonight's order we are
  bonus: Record<string, Bonus>;
  turnStartedAt: number;
  turnDeadline: number | null;
  winnerIds: string[];
  log: LogEntry[];
  seq: number;
  now: number;
}

export function publicView(g: GameState, now: number): PublicState {
  return {
    slug: g.slug,
    status: g.status,
    seats: g.seats,
    hostId: g.hostId,
    players: g.players.map(({ token: _t, ...rest }) => rest),
    pot: g.pot,
    night: g.night,
    nights: nightsOf(g),
    mode: g.mode ?? "classic",
    turnPlayerId: g.status === "playing" ? g.players[g.turn]?.id ?? null : null,
    order: g.status === "lobby" ? [] : ensureOrder(g).map((i) => g.players[i].id),
    spunTonight: g.spunTonight ?? 0,
    bonus: g.status === "lobby" ? {} : g.bonus ?? {},
    turnStartedAt: g.turnStartedAt,
    turnDeadline: nextDeadline(g),
    winnerIds: g.winnerIds,
    log: g.log.slice(-60),
    seq: g.seq,
    now,
  };
}
