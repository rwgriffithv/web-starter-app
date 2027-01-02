#!/usr/bin/env node
// Thin Playwright webServer wrapper around the shared disposable `e2e`
// stack profile. Preparation (PostgreSQL/DBs, binaries, Chromium, tokens)
// belongs to scripts/run-e2e.mjs; shared lifecycle belongs to local-stack.
import { runLocalStack } from "./local-stack.mjs";

try {
  await runLocalStack({ profile: "e2e", mode: "all" });
} catch (error) {
  console.error(`[e2e] ${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
}
