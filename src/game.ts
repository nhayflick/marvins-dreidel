// Pure game rules for online Marvin's Dreidel. No Cloudflare APIs here, so it is unit tested directly.
//
// Rules match the pass-the-phone game: everyone starts with 10 gelt. Each night a candle is lit,
// everyone with gelt puts one in the pot, and each friend takes one spin in seat order.
// After the eighth night, whoever has the most gelt wins.
//
// Online additions: 2 to 5 seats, one friend per seat, and a player who doesn't spin
// within 12 hours of their turn starting loses that spin (they're skipped).

export const MIN_SEATS = 2;
export const MAX_SEATS = 5;
export const NIGHTS = 8;
export const STARTING_GELT = 10;
export const IDLE_SKIP_MS = 12 * 60 * 60 * 1000;
export const MAX_LOG = 300;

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
}

export type LogEntry =
  | { t: number; kind: "join"; playerId: string }
  | { t: number; kind: "start" }
  | { t: number; kind: "night"; night: number; pot: number }
  | { t: number; kind: "spin"; playerId: string; face: Face; delta: number; pot: number; str: number; dir: 1 | -1 }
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
  night: number; // 1..8
  turn: number; // index into players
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
  seats: unknown;
  host: { id: string; token: string; handle: unknown; character: unknown };
}): GameState {
  const seats = Number(opts.seats);
  if (!Number.isInteger(seats) || seats < MIN_SEATS || seats > MAX_SEATS) {
    throw new GameError(400, `Pick ${MIN_SEATS} to ${MAX_SEATS} seats`);
  }
  const g: GameState = {
    slug: opts.slug,
    createdAt: opts.now,
    status: "lobby",
    seats,
    hostId: opts.host.id,
    players: [],
    pot: 0,
    night: 1,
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
  if (g.players.length >= g.seats) throw new GameError(409, "All the seats are taken");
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
  if (g.players.length === g.seats) start(g, p.id, p.now); // a full table starts on its own
  return player;
}

export function start(g: GameState, byPlayerId: string, now: number) {
  if (g.status !== "lobby") throw new GameError(409, "This game already started");
  if (!g.players.some((p) => p.id === byPlayerId)) throw new GameError(403, "Only seated players can start");
  if (g.players.length < MIN_SEATS) throw new GameError(409, "Need at least 2 players");
  g.status = "playing";
  g.seats = g.players.length; // close the empty seats
  log(g, { t: now, kind: "start" });
  g.night = 1;
  g.turn = 0;
  ante(g, now);
  g.turnStartedAt = now;
}

function ante(g: GameState, now: number) {
  for (const p of g.players) {
    if (!p.left && p.gelt > 0) {
      p.gelt--;
      g.pot++;
    }
  }
  log(g, { t: now, kind: "night", night: g.night, pot: g.pot });
}

function finish(g: GameState, now: number) {
  g.status = "finished";
  const still = g.players.filter((p) => !p.left);
  const mx = Math.max(...still.map((p) => p.gelt));
  g.winnerIds = still.filter((p) => p.gelt === mx).map((p) => p.id);
  log(g, { t: now, kind: "end", winnerIds: g.winnerIds });
}

// Move to the next seat; after the last seat a new night begins (or the game ends after night 8).
function advance(g: GameState, now: number) {
  for (;;) {
    g.turn++;
    if (g.turn >= g.players.length) {
      if (g.night >= NIGHTS) return finish(g, now);
      g.night++;
      g.turn = 0;
      ante(g, now);
    }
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
  feel: { str?: unknown; dir?: unknown } = {},
) {
  if (g.status !== "playing") throw new GameError(409, "The game isn't in progress");
  const p = g.players[g.turn];
  if (!p || p.id !== playerId) throw new GameError(409, "It's not your turn");
  let d = 0;
  if (face === 1) d = g.pot;
  else if (face === 2) d = Math.ceil(g.pot / 2);
  else if (face === 3 && p.gelt > 0) d = -1;
  p.gelt += d;
  g.pot -= d;
  p.skips = 0;
  // How hard and which way they flicked, so everyone watching sees a similar spin.
  const s = Number(feel.str);
  const str = Number.isFinite(s) ? Math.min(1, Math.max(0.3, s)) : 0.6;
  const dir = feel.dir === -1 ? -1 : 1;
  log(g, { t: now, kind: "spin", playerId: p.id, face, delta: d, pot: g.pot, str, dir });
  advance(g, now);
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
  turnPlayerId: string | null;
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
    nights: NIGHTS,
    turnPlayerId: g.status === "playing" ? g.players[g.turn]?.id ?? null : null,
    turnStartedAt: g.turnStartedAt,
    turnDeadline: nextDeadline(g),
    winnerIds: g.winnerIds,
    log: g.log.slice(-60),
    seq: g.seq,
    now,
  };
}
