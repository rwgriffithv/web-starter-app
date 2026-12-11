import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const MEDIA_MODULES = [
  "src/lib/media-capabilities.ts",
  "src/lib/media-library.ts",
  "src/lib/private-backgrounds.ts",
  "src/lib/private-media.ts",
  "src/lib/private-media-settings.ts",
  "src/lib/media-client.ts",
  "src/app/api/admin/media/upload-capability/route.ts",
  "src/app/api/admin/media/finalize/route.ts",
];

describe("media credential boundary", () => {
  it("never imports the non-media access-token flow", () => {
    for (const file of MEDIA_MODULES) {
      const contents = fs.readFileSync(path.join(process.cwd(), file), "utf8");
      expect(contents, file).not.toMatch(/\bmintAccessToken\b/);
      expect(contents, file).not.toMatch(/\bAccessTokenResult\b/);
    }
  });
});
