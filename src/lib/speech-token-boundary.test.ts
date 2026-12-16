import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const SRC = path.resolve(process.cwd(), "src");

function sourceFiles(directory: string): string[] {
  const out: string[] = [];
  for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
    const full = path.join(directory, entry.name);
    if (entry.isDirectory()) out.push(...sourceFiles(full));
    else if (/\.(ts|tsx)$/.test(entry.name)) out.push(full);
  }
  return out;
}

function isClientComponent(source: string): boolean {
  const firstStatement = source
    .split("\n")
    .map((line) => line.trim())
    .find((line) => line.length > 0);
  return firstStatement === '"use client";' || firstStatement === "'use client';";
}

describe("speech client/server token boundary", () => {
  const files = sourceFiles(SRC);

  it("finds client components to scan", () => {
    expect(files.filter((file) => isClientComponent(fs.readFileSync(file, "utf8"))).length).toBeGreaterThan(0);
  });

  it("never imports server-only speech modules at runtime from a client component", () => {
    const violations: string[] = [];
    for (const file of files) {
      const source = fs.readFileSync(file, "utf8");
      if (!isClientComponent(source)) continue;
      for (const line of source.split("\n")) {
        if (!/speech-(contract|active-profile)/.test(line)) continue;
        if (/^\s*import\s+type\b/.test(line)) continue;
        if (/^\s*\/\//.test(line)) continue;
        violations.push(`${path.relative(SRC, file)}: ${line.trim()}`);
      }
    }
    expect(violations).toEqual([]);
  });

  it("never references the management token or management helpers in client code", () => {
    const violations: string[] = [];
    for (const file of files) {
      const source = fs.readFileSync(file, "utf8");
      if (!isClientComponent(source)) continue;
      if (source.includes("SPEECH_API_TOKEN")) violations.push(path.relative(SRC, file));
      if (/\b(getSpeechSettings|updateSpeechSettings|listSpeechPhraseProfiles|putSpeechPhraseProfile|deleteSpeechPhraseProfile)\b/.test(source)) {
        violations.push(`${path.relative(SRC, file)} (management helper)`);
      }
    }
    expect(violations).toEqual([]);
  });
});
