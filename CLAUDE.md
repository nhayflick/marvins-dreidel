# Marvin's Dreidel: notes for Claude

Async multiplayer dreidel. Cloudflare Worker "play" + one SQLite Durable Object per game (`src/worker.ts`),
pure rules in `src/game.ts`, the whole client in `public/index.html`. Every push to `main` redeploys
https://play.marvinsdreidel.workers.dev through Cloudflare Workers Builds, so `main` must always be shippable.

## Rules

1. **Run the full suite before every push: `npm run check`.** It typechecks and runs all three test
   projects (rules, server, browser). The pre-push hook in `.githooks/` runs it too; never bypass it
   with `--no-verify`. If a test fails, fix the cause, don't loosen or skip the test.
2. **Every feature ships with sync-reliability tests.** Anything that changes game state or what a
   player sees must have:
   - rules tests in `test/unit/` (edge cases, and gelt is never created or lost),
   - a server test in `test/server/` if it touches the API, websockets or the 12 hour clock,
   - a browser test in `test/browser/` with at least two phones checking that each one ends up
     matching the server (`Phone.inSync`), including at least one case where a phone is
     backgrounded, frozen or loses its socket while the feature happens (see `background.test.ts`).
3. The server is the only source of truth. The client animates what the server decided and must
   render from server state, never compute gelt or turns on its own.
4. Mistakes found by tests so far (don't reintroduce): sprite property `left` vs a player who left
   (online uses `c.gone`), phones keeping a dead socket open after sleep, a screen staying "busy"
   forever after an animation error.

## Commands

- `npm test`: rules only, under a second. `npm run test:server` / `npm run test:browser`: start a
  local Worker with `wrangler dev` (TEST_HOOKS=1 enables a test clock at `POST /api/games/:slug/__clock`).
- Browser tests use the preinstalled Chromium in Claude's cloud sessions; elsewhere run
  `npx playwright install chromium` once.
- Session containers can't reach *.workers.dev: check the live site in the built-in browser.
