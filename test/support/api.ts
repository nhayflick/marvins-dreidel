// Small client for the game API, used by the server and browser tests.
export type Face = 0 | 1 | 2 | 3;
export interface Seat {
  slug: string;
  playerId: string;
  token: string;
  handle: string;
  character: string;
}

export class Api {
  constructor(public base: string) {}

  async raw(path: string, opts: { method?: string; body?: unknown; token?: string; rawBody?: string } = {}) {
    const headers: Record<string, string> = { "content-type": "application/json" };
    if (opts.token) headers.authorization = "Bearer " + opts.token;
    const method = opts.method ?? (opts.body !== undefined || opts.rawBody !== undefined ? "POST" : "GET");
    const res = await fetch(this.base + "/api/games" + path, {
      method,
      headers,
      body: opts.rawBody ?? (opts.body !== undefined ? JSON.stringify(opts.body) : undefined),
    });
    let json: any = null;
    const text = await res.text();
    try {
      json = JSON.parse(text);
    } catch {
      json = { text };
    }
    return { status: res.status, json, text };
  }

  async ok(path: string, opts: Parameters<Api["raw"]>[1] = {}) {
    const r = await this.raw(path, opts);
    if (r.status !== 200) throw new Error(`${opts.method ?? "POST"} ${path} -> ${r.status} ${r.text}`);
    return r.json;
  }

  async create(handle: string, character: string, seats = 5): Promise<Seat & { state: any }> {
    const j = await this.ok("", { body: { handle, character, seats } });
    return { slug: j.slug, playerId: j.playerId, token: j.token, handle, character, state: j.state };
  }

  async join(slug: string, handle: string, character: string): Promise<Seat & { state: any }> {
    const j = await this.ok(`/${slug}/join`, { body: { handle, character } });
    return { slug, playerId: j.playerId, token: j.token, handle, character, state: j.state };
  }

  /** A table of n players (host first), started. */
  async table(n: number, chars = ["marvin", "edgar", "jasper", "barney", "pickle"], seats = n) {
    const names = ["Nathan", "Sis", "Kid", "Uncle", "Bubbe"];
    const host = await this.create(names[0], chars[0], seats);
    const all = [host];
    for (let i = 1; i < n; i++) all.push(await this.join(host.slug, names[i], chars[i]));
    void seats;
    await this.ok(`/${host.slug}/start`, { body: {}, token: host.token }); // only the host starts
    return { slug: host.slug, seats: all, byId: Object.fromEntries(all.map((s) => [s.playerId, s])) as Record<string, Seat> };
  }

  state(slug: string, token?: string) {
    return this.ok(`/${slug}`, { token }).then((j) => j.state);
  }

  /** The player whose turn it is spins. */
  async spinCurrent(t: { slug: string; byId: Record<string, Seat> }, power = false, face?: Face) {
    const s = await this.state(t.slug);
    const seat = t.byId[s.turnPlayerId];
    const used = s.players.find((p: any) => p.id === s.turnPlayerId)?.powerUsed;
    return this.ok(`/${t.slug}/spin`, { body: { str: 0.5, dir: 1, power: power && !used, testFace: face }, token: seat.token });
  }

  /** Spin until it's this player's turn (others land on a Nun). */
  async until(t: { slug: string; byId: Record<string, Seat> }, playerId: string) {
    for (let i = 0; i < 20; i++) {
      const s = await this.state(t.slug);
      if (s.turnPlayerId === playerId || s.status !== "playing") return s;
      await this.spinCurrent(t, false, 0);
    }
    throw new Error("never became " + playerId + "'s turn");
  }

  clock(slug: string, advanceMs: number) {
    return this.ok(`/${slug}/__clock`, { body: { advance: advanceMs } }).then((j) => j.state);
  }
}

export const H = 3600_000;
export const total = (s: any) => s.players.reduce((a: number, p: any) => a + p.gelt, 0) + s.pot;
export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
