# Marvin's Dreidel

A 3D dreidel game on a pixel-art Carmel Beach, playable two ways:

- **Online tables:** each game lives at its own link like `/g/taco-moon-42`. Players join with just a handle (no accounts), pick one of six friends (Marvin, Edgar, Jasper, Barney, Pickle, Taco), and take turns whenever they like. Up to 5 players; the host starts the game. A turn that sits for 12 hours is skipped.
- **Pass the phone:** the original single-device game, 2 to 4 friends.

Hosted on the Cloudflare Workers free tier at https://play.marvinsdreidel.workers.dev.

## Rules

Everyone starts with 10 gelt. Each night a candle is lit, everyone with gelt puts one in the pot and each player takes one spin. Nun: nothing. Gimel: take the pot. Hei: take half, rounded up. Shin: put one in. After the eighth night the most gelt wins (ties share).

Online extras:

- Two game lengths, picked when making a table: Classic (8 nights) or Quick (3 nights, one bonus night).

- The spin order is shuffled at the start of every night (shown on every phone).
- When a spin empties the pot mid-night, everyone with gelt puts 1 back in.
- Two bonus nights, picked at random from nights 2 to 8: Double gelt (ante 2, Shin pays 2) or Wild Gimel (Hei takes the whole pot).
- Each friend has one power per game. The player switches it on any time (`POST /arm {on}`); it stays on until its condition is met on one of their spins, then it's used up.
  Marvin, Puppy eyes: a Nun spins again. Edgar, Meant to do that: a Shin pays nothing. Jasper, Fetch!: takes 2 from the pot before the roll. Barney, Wise old owl: a Nun or Shin doesn't count, spin again. Pickle, It will pay: takes 1 from the leader after the spin. Taco, Second helping: a Hei takes the whole pot.

Online, a table is an open lobby: anyone with the link can sit down (up to 5) until the host taps Start, which needs at least 2 players. The server rolls every spin, and the client animates the dreidel to land on that letter, so everyone watching sees the same result.

## How it works

- `src/worker.ts`: the Worker. `/api/*` goes to the game API; everything else is static files from `public/` (unknown paths like `/g/<slug>` fall back to `index.html`).
- One **Durable Object per game** (SQLite-backed, which the free plan supports) holds the state, runs a **12 hour alarm** for idle skips, and pushes updates over **hibernating WebSockets**.
- `src/game.ts`: pure game rules, unit tested in `test/game.test.ts`.
- `public/index.html`: the three.js game (three r128 vendored in `public/vendor/`), with the online lobby and sync code in the section marked `Online play`.

### API

| Method | Path | Body | Notes |
| --- | --- | --- | --- |
| POST | `/api/games` | `{handle, character, mode}` (`mode`: `classic` or `quick`) | Creates a table, returns `{slug, playerId, token, state}` |
| GET | `/api/games/:slug` | | Public state; send `Authorization: Bearer <token>` to learn your `playerId` |
| POST | `/api/games/:slug/join` | `{handle, character, mode}` (`mode`: `classic` or `quick`) | Returns a seat token |
| POST | `/api/games/:slug/start` | | Host only, 2 or more seated |
| POST | `/api/games/:slug/spin` | `{str, dir}` | Your turn only; returns the rolled `face` |
| POST | `/api/games/:slug/arm` | `{on}` | Switch your power on or off (any time while playing) |
| GET | `/api/games/:slug/ws` | | WebSocket that pushes `{type:"state"}` on every change |

The seat token is kept in the browser's localStorage, so a player stays seated on that device.

## Develop and deploy

```sh
npm install
npm test          # game rules
npm run dev       # http://localhost:8787
npx wrangler login
npm run deploy    # Worker "play" -> play.marvinsdreidel.workers.dev
```

## Tests

`npm run check` runs everything; the pre-push hook and GitHub Actions run it too.

- `test/unit`: the rules, every edge case, plus 300 random full games that check no gelt is created or lost.
- `test/server`: the real Worker and Durable Object under `wrangler dev`: auth, races (double taps, two people grabbing the same friend), websockets, and the 12 hour skips via a test-only clock.
- `test/browser`: several players on simulated phones in headless Chromium, checking every phone matches the server after every step, including phones going to the background, being frozen by the browser, losing their socket silently, and going offline.
