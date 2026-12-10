import { defineConfig } from "vitest/config";

// npm test           -> rules only (fast)
// npm run test:server -> the real Worker under wrangler dev, over HTTP and websockets
// npm run test:browser -> several players in headless Chromium, including phones backgrounding
// npm run check       -> typecheck + everything; run before every push (the pre-push hook does)
export default defineConfig({
  test: {
    projects: [
      { test: { name: "unit", include: ["test/unit/**/*.test.ts"] } },
      {
        test: {
          name: "server",
          include: ["test/server/**/*.test.ts"],
          globalSetup: ["test/support/server.ts"],
          testTimeout: 30_000,
          hookTimeout: 90_000,
        },
      },
      {
        test: {
          name: "browser",
          include: ["test/browser/**/*.test.ts"],
          globalSetup: ["test/support/server.ts"],
          testTimeout: 120_000,
          hookTimeout: 90_000,
          fileParallelism: false,
        },
      },
    ],
  },
});
