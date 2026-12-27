import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const SRC = path.resolve(process.cwd(), "src");

const MEDIA_SERVER_MODULES = [
  "src/lib/media-capabilities.ts",
  "src/lib/media-library.ts",
  "src/lib/media-action-errors.ts",
  "src/lib/media-input.ts",
  "src/lib/media-client.ts",
  "src/lib/backgrounds.ts",
  "src/lib/private-backgrounds.ts",
  "src/lib/private-media.ts",
  "src/lib/private-media-settings.ts",
  "src/app/admin/media/actions.ts",
  "src/app/admin/media/library/actions.ts",
  "src/app/api/admin/media/upload/route.ts",
  "src/app/api/admin/media/upload-capability/route.ts",
  "src/app/api/admin/media/finalize/route.ts",
  "src/app/api/admin/media/derivative-status/route.ts",
];

const EXPECTED_MEDIA_CLIENT_COMPONENTS = [
  "src/components/media-picker.tsx",
  "src/components/media-tag-editor.tsx",
  "src/components/background-uploader.tsx",
  "src/components/library-uploader.tsx",
  "src/components/media-library-grid.tsx",
  "src/app/admin/media/media-forms.tsx",
];

const SERVER_ONLY_PATTERN =
  /^@\/lib\/(?:media-client|media-library|media-action-errors|media-capabilities|backgrounds|private-backgrounds|private-media|private-media-settings|observability)$/;

const BANNED_CLIENT_REFERENCES: Array<[RegExp, string]> = [
  [/\bMEDIA_API_TOKEN\b/, "service token"],
  [/\bmediaReferenceNamespace\b/, "namespace helper"],
  [/\bgetMediaAsset\b/, "media service helper"],
  [/\bputMediaReference\b/, "media service helper"],
  [/\bgetMediaReference\b/, "media service helper"],
  [/\blistLibraryPage\b/, "library service helper"],
  [/\blistLibraryTags\b/, "library service helper"],
  [/\bcreateLibraryTag\b/, "library service helper"],
  [/\breplaceLibraryItemTags\b/, "library service helper"],
];

function sourceFiles(directory: string): string[] {
  const out: string[] = [];
  for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
    const full = path.join(directory, entry.name);
    if (entry.isDirectory()) out.push(...sourceFiles(full));
    else if (/\.(ts|tsx)$/.test(entry.name) && !/\.test\.tsx?$/.test(entry.name)) {
      out.push(full);
    }
  }
  return out;
}

function relative(file: string): string {
  return path.relative(process.cwd(), file);
}

function isClientComponent(source: string): boolean {
  const first = source
    .split("\n")
    .map((line) => line.trim())
    .find((line) => line.length > 0);
  return first === '"use client";' || first === "'use client';";
}

function runtimeImports(source: string): string[] {
  const specifiers: string[] = [];
  const pattern = /\bimport\s+(?!type\b)[\s\S]*?\bfrom\s+["']([^"']+)["']/g;
  for (const match of source.matchAll(pattern)) {
    specifiers.push(match[1] ?? "");
  }
  const dynamic = /\bimport\s*\(\s*["']([^"']+)["']\s*\)/g;
  for (const match of source.matchAll(dynamic)) {
    specifiers.push(match[1] ?? "");
  }
  return specifiers;
}

function read(relativePath: string): string {
  return fs.readFileSync(path.join(process.cwd(), relativePath), "utf8");
}

const files = sourceFiles(SRC);
const clientFiles = files.filter((file) => isClientComponent(fs.readFileSync(file, "utf8")));

describe("media credential boundary", () => {
  it("never imports the non-media access-token flow", () => {
    for (const file of MEDIA_SERVER_MODULES) {
      const contents = read(file);
      expect(contents, file).not.toMatch(/\bmintAccessToken\b/);
      expect(contents, file).not.toMatch(/\bAccessTokenResult\b/);
    }
  });

  it("keeps the media service token in server code only", () => {
    for (const file of MEDIA_SERVER_MODULES) {
      expect(read(file), file).not.toContain("NEXT_PUBLIC_MEDIA");
    }
    const client = read("src/lib/media-client.ts");
    expect(client).toContain("MEDIA_API_TOKEN");
    expect(client).not.toContain('"use client"');
    expect(read("src/lib/media-library.ts")).toMatch(
      /from\s+["'](?:\.\/|@\/lib\/)media-client["']/,
    );
  });

  it("finds the media client leaves", () => {
    const clientRelatives = clientFiles.map(relative);
    for (const expected of EXPECTED_MEDIA_CLIENT_COMPONENTS) {
      expect(clientRelatives).toContain(expected);
    }
  });

  it("never imports server-only media modules at runtime into client components", () => {
    const violations: string[] = [];
    for (const file of clientFiles) {
      const source = fs.readFileSync(file, "utf8");
      for (const specifier of runtimeImports(source)) {
        if (SERVER_ONLY_PATTERN.test(specifier)) {
          violations.push(`${relative(file)} imports ${specifier}`);
        }
      }
    }
    expect(violations).toEqual([]);
  });

  it("never references tokens or raw management helpers in client components", () => {
    const violations: string[] = [];
    for (const file of clientFiles) {
      const source = fs.readFileSync(file, "utf8");
      const relativePath = relative(file);
      for (const [pattern, label] of BANNED_CLIENT_REFERENCES) {
        if (pattern.test(source)) violations.push(`${relativePath} references ${label}`);
      }
      if (
        EXPECTED_MEDIA_CLIENT_COMPONENTS.includes(relativePath) &&
        /\bprocess\.env\b/.test(source)
      ) {
        violations.push(`${relativePath} references process.env`);
      }
    }
    expect(violations).toEqual([]);
  });

  it("uses route-local Server Actions rather than new /api media mutations", () => {
    const apiRoutes = fs
      .readdirSync(path.join(process.cwd(), "src/app/api/admin/media"), {
        withFileTypes: true,
      })
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name)
      .sort();
    expect(apiRoutes).toEqual([
      "derivative-status",
      "finalize",
      "upload",
      "upload-capability",
    ]);
    const picker = read("src/components/media-picker.tsx");
    expect(picker).toContain('from "@/app/admin/media/actions"');
    expect(picker).not.toMatch(/fetch\(\s*["']\/api\/admin\/media\/(?!upload|finalize)/);
    const tags = read("src/components/media-tag-editor.tsx");
    expect(tags).toContain('from "@/app/admin/media/library/actions"');
    expect(tags).not.toContain("fetch(");
  });
});

describe("media component CSS boundary", () => {
  it("scopes picker, tabs, and tag styles with focus and reduced-motion support", () => {
    const css = read("src/app/globals.css");
    for (const selector of [
      ".media-picker",
      ".media-library-tabs",
      ".media-tag-panel",
      ".media-tag-filter",
      ".media-tag-assignment",
    ]) {
      expect(css).toContain(selector);
    }
    expect(css).toMatch(/\.media-picker-tab:focus-visible/);
    expect(css).toMatch(/\.media-library-filters \.btn:focus-visible/);
    expect(css).toMatch(/@media\s*\(prefers-reduced-motion:\s*reduce\)/);
    expect(css).toMatch(/\.media-library-tabs\s*\{[^}]*flex-wrap/);
  });
});
