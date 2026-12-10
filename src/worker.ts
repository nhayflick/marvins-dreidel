import { DurableObject } from "cloudflare:workers";
import {
  GameError,
  GameState,
  type Face,
  applyIdleSkips,
  applySpin,
  arm,
  end,
  join,
  leave,
  newGame,
  nextDeadline,
  publicView,
  randomFace,
  start,
} from "./game";
import { SLUG_RE, newSlug, newToken } from "./slug";

export interface Env {
  GAMES: DurableObjectNamespace<Game>;
  ASSETS: Fetcher;
  /** Set to "1" only by the local test server (never in wrangler.jsonc): enables the test clock. */
  TEST_HOOKS?: string;
}

const json = (data: unknown, status = 200) =>
  new Response(JSON.stringify(data), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" },
  });

const fail = (e: unknown) => {
  if (e instanceof GameError) return json({ error: e.message }, e.status);
  console.error(e);
  return json({ error: "Something went wrong" }, 500);
};

async function body(req: Request): Promise<Record<string, unknown>> {
  const text = await req.text();
  if (text.length > 4096) throw new GameError(413, "Too much data");
  if (!text) return {};
  try {
    const v = JSON.parse(text);
    return v && typeof v === "object" ? v : {};
  } catch {
    throw new GameError(400, "Bad JSON");
  }
}

function bearer(req: Request): string {
  const h = req.headers.get("authorization") || "";
  return h.startsWith("Bearer ") ? h.slice(7) : "";
}

/** One Durable Object per game. It owns the state, the 12 hour skip alarm and the live sockets. */
export class Game extends DurableObject<Env> {
  private game: GameState | null | undefined;
  private skew = 0; // test clock offset, always 0 in production

  private now() {
    return Date.now() + this.skew;
  }

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    // Keep-alive pings are answered without waking the object (keeps it inside the free tier).
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair("ping", "pong"));
  }

  private async load(): Promise<GameState | null> {
    if (this.game === undefined) {
      this.game = (await this.ctx.storage.get<GameState>("game")) ?? null;
      if (this.env.TEST_HOOKS === "1") this.skew = (await this.ctx.storage.get<number>("skew")) ?? 0;
    }
    return this.game;
  }

  private async save(g: GameState) {
    this.game = g;
    await this.ctx.storage.put("game", g);
    const due = nextDeadline(g);
    if (due === null) await this.ctx.storage.deleteAlarm();
    else await this.ctx.storage.setAlarm(due - this.skew);
    this.broadcast(g);
  }

  private broadcast(g: GameState) {
    const msg = JSON.stringify({ type: "state", state: publicView(g, this.now()) });
    for (const ws of this.ctx.getWebSockets()) {
      try {
        ws.send(msg);
      } catch {
        /* socket already gone */
      }
    }
  }

  private me(g: GameState, req: Request) {
    const tok = bearer(req);
    const p = tok ? g.players.find((x) => x.token === tok) : undefined;
    if (!p) throw new GameError(401, "You're not seated at this game");
    return p;
  }

  async fetch(req: Request): Promise<Response> {
    const url = new URL(req.url);
    const action = url.pathname.split("/").pop();
    try {
      if (action === "create") {
        if (await this.load()) return json({ error: "exists" }, 409);
        const b = await body(req);
        const host = { id: newToken(6), token: newToken(), handle: b.handle, character: b.character };
        const g = newGame({ slug: String(b.slug), now: this.now(), seats: b.seats, host });
        await this.save(g);
        return json({ slug: g.slug, playerId: host.id, token: host.token, state: publicView(g, this.now()) });
      }

      const g = await this.load();
      if (!g) return json({ error: "No game at this address" }, 404);
      if (action === "__clock" && this.env.TEST_HOOKS === "1" && req.method === "POST") {
        // Test-only: move this game's clock forward, as if hours passed.
        const b = await body(req);
        this.skew += Math.max(0, Number(b.advance) || 0);
        await this.ctx.storage.put("skew", this.skew);
        applyIdleSkips(g, this.now());
        await this.save(g);
        return json({ state: publicView(g, this.now()) });
      }
      const now = this.now();
      if (applyIdleSkips(g, now)) await this.save(g); // in case an alarm was missed

      switch (action) {
        case "ws": {
          if (req.headers.get("upgrade") !== "websocket") return json({ error: "Expected a websocket" }, 426);
          const pair = new WebSocketPair();
          this.ctx.acceptWebSocket(pair[1]);
          pair[1].send(JSON.stringify({ type: "state", state: publicView(g, now) }));
          return new Response(null, { status: 101, webSocket: pair[0] });
        }
        case "state": {
          const tok = bearer(req);
          const mine = tok ? g.players.find((p) => p.token === tok) : undefined;
          return json({ state: publicView(g, now), playerId: mine?.id ?? null });
        }
        case "join": {
          if (req.method !== "POST") break;
          const b = await body(req);
          const p = { id: newToken(6), token: newToken(), handle: b.handle, character: b.character, now };
          join(g, p);
          await this.save(g);
          return json({ playerId: p.id, token: p.token, state: publicView(g, now) });
        }
        case "start": {
          if (req.method !== "POST") break;
          start(g, this.me(g, req).id, now);
          await this.save(g);
          return json({ state: publicView(g, now) });
        }
        case "leave": {
          if (req.method !== "POST") break;
          leave(g, this.me(g, req).id, now);
          await this.save(g);
          return json({ state: publicView(g, now) });
        }
        case "arm": {
          if (req.method !== "POST") break;
          const b = await body(req);
          arm(g, this.me(g, req).id, b.on);
          await this.save(g);
          return json({ state: publicView(g, now) });
        }
        case "end": {
          if (req.method !== "POST") break;
          end(g, this.me(g, req).id, now);
          await this.save(g);
          return json({ state: publicView(g, now) });
        }
        case "spin": {
          if (req.method !== "POST") break;
          const b = await body(req);
          // the server rolls; clients only animate the result (the local test server may pick the face)
          const forced = this.env.TEST_HOOKS === "1" ? Number(b.testFace) : NaN;
          const face = (forced >= 0 && forced <= 3 && Number.isInteger(forced) ? forced : randomFace()) as Face;
          applySpin(g, this.me(g, req).id, face, now, { str: b.str, dir: b.dir, power: b.power });
          await this.save(g);
          return json({ face, state: publicView(g, now) });
        }
      }
      return json({ error: "Not found" }, 404);
    } catch (e) {
      return fail(e);
    }
  }

  async alarm() {
    const g = await this.load();
    if (g && applyIdleSkips(g, this.now())) await this.save(g);
  }

  async webSocketMessage(ws: WebSocket, msg: string | ArrayBuffer) {
    if (msg === "ping") ws.send("pong");
  }

  async webSocketClose(ws: WebSocket, code: number) {
    try {
      ws.close(code === 1005 ? 1000 : code, "bye");
    } catch {
      /* already closed */
    }
  }
}

export default {
  async fetch(req: Request, env: Env): Promise<Response> {
    const url = new URL(req.url);
    const parts = url.pathname.split("/").filter(Boolean); // ["api","games",slug?,action?]
    if (parts[0] !== "api" || parts[1] !== "games") return env.ASSETS.fetch(req);

    try {
      if (parts.length === 2 && req.method === "POST") {
        const b = await body(req);
        for (let i = 0; i < 6; i++) {
          const slug = newSlug();
          const stub = env.GAMES.get(env.GAMES.idFromName(slug));
          const res = await stub.fetch("https://game/create", {
            method: "POST",
            body: JSON.stringify({ ...b, slug }),
          });
          if (res.status !== 409) return res;
        }
        return json({ error: "Couldn't find a free game address, try again" }, 503);
      }

      const slug = parts[2];
      if (!slug || !SLUG_RE.test(slug) || parts.length > 4) return json({ error: "Not found" }, 404);
      const action = parts[3] ?? "state";
      const stub = env.GAMES.get(env.GAMES.idFromName(slug));
      return stub.fetch(new Request(`https://game/${action}`, req));
    } catch (e) {
      return fail(e);
    }
  },
} satisfies ExportedHandler<Env>;
