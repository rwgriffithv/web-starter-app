// Persistent local development entrypoint. The shared local stack runner owns
// the dev profile, including automatic persistent local PostgreSQL setup.
import { runLocalStack } from "./local-stack.mjs";

const mode = process.argv[2] ?? "all";
if (!["all", "app", "media", "auth", "message"].includes(mode)) {
  console.error(`[dev] unknown mode '${mode}' (use app, media, auth, message, or all)`);
  process.exit(1);
}
if (process.argv.length > 3) {
  console.error(
    `[dev] unexpected argument '${process.argv[3]}' (use app, media, auth, message, or all)`,
  );
  process.exit(1);
}

try {
  await runLocalStack({ profile: "dev", mode });
} catch (error) {
  console.error(`[dev] ${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
}
