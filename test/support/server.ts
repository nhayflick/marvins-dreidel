// Starts a local copy of the real Worker (wrangler dev) for the server and browser tests.
// TEST_HOOKS=1 turns on the test clock (POST /api/games/:slug/__clock); production never sets it.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { unstable_dev, type Unstable_DevWorker } from "wrangler";
import type { TestProject } from "vitest/node";

declare module "vitest" {
  export interface ProvidedContext {
    base: string;
  }
}

let worker: Unstable_DevWorker | undefined;
let dir = "";

export default async function setup(project: TestProject) {
  if (process.env.DREIDEL_BASE) {
    // point at an already running server instead (it must have TEST_HOOKS=1)
    project.provide("base", process.env.DREIDEL_BASE);
    return;
  }
  dir = mkdtempSync(join(tmpdir(), "dreidel-test-"));
  process.env.WRANGLER_SEND_METRICS = "false";
  worker = await unstable_dev("src/worker.ts", {
    config: "wrangler.jsonc",
    ip: "127.0.0.1",
    persistTo: dir,
    vars: { TEST_HOOKS: "1" },
    logLevel: "warn",
    experimental: { disableExperimentalWarning: true },
  });
  project.provide("base", `http://${worker.address}:${worker.port}`);
  return teardown;
}

async function teardown() {
  await worker?.stop();
  worker = undefined;
  if (dir) rmSync(dir, { recursive: true, force: true });
}
