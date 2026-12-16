/** App-owned speech text formatting. Client-safe: no server imports. */

export const DEMO_DICTATION_MAX_CHARS = 5000;

export interface DictationAppendResult {
  text: string;
  appended: boolean;
  overflow: boolean;
}

/** Remove C0/C1 controls, collapse whitespace, and trim. */
export function sanitizeDictation(raw: string): string {
  return raw
    .replace(/[\u0000-\u001f\u007f-\u009f]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * Normalize free-form TTS input to the speech service's accepted shape. The
 * service intentionally rejects control characters, newlines, and Unicode line
 * separators; the demo collapses them to spaces before synthesis.
 */
export function normalizeTtsText(raw: string): string {
  return raw
    .replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/** Truncate by Unicode code points so astral characters count as one. */
export function truncateCodePoints(value: string, maxChars: number): string {
  const points = Array.from(value);
  return points.length > maxChars ? points.slice(0, maxChars).join("") : value;
}

function isCasedLetter(character: string): boolean {
  return character.toUpperCase() !== character.toLowerCase();
}

/**
 * The pinned ASR model emits all-uppercase text. Lowercase it and capitalize
 * the first cased letter; mixed-case output is preserved. Acronyms and proper
 * nouns are not recovered.
 */
export function normalizeDictationCase(text: string): string {
  const letters = [...text].filter(isCasedLetter);
  if (letters.length === 0) return text;
  if (letters.some((letter) => letter !== letter.toUpperCase())) return text;
  const lower = text.toLowerCase();
  return lower.replace(/\p{L}/u, (letter) => letter.toUpperCase());
}

const SPOKEN_PUNCTUATION: Array<[string, string]> = [
  ["exclamation point", "!"],
  ["exclamation mark", "!"],
  ["question mark", "?"],
  ["full stop", "."],
  ["semicolon", ";"],
  ["period", "."],
  ["comma", ","],
  ["colon", ":"],
];
SPOKEN_PUNCTUATION.sort((left, right) => right[0].length - left[0].length);

/**
 * Trailing commands that append a newline. `enter` is included because it is a
 * common dictation command, but it is only recognized at the end of a segment;
 * ordinary uses such as "enter the room" are preserved.
 */
const SPOKEN_LINE_BREAKS = ["line break", "new line", "newline", "enter"];
SPOKEN_LINE_BREAKS.sort((left, right) => right.length - left.length);

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

export interface SpokenLineBreakResult {
  /** Text with the trailing line-break command removed. */
  text: string;
  /** True when a trailing line-break command was found. */
  lineBreak: boolean;
}

/**
 * Remove a trailing spoken line-break command. The caller appends the newline
 * after punctuation formatting so "period enter" becomes ".\n".
 */
export function extractSpokenLineBreak(text: string): SpokenLineBreakResult {
  const trimmed = text.trim();
  for (const command of SPOKEN_LINE_BREAKS) {
    const pattern = new RegExp(
      `(?:^|\\s)(${escapeRegExp(command)})(?:[.,!?;:])?\\s*$`,
      "i",
    );
    const match = pattern.exec(trimmed);
    if (!match || match.index === undefined) continue;
    return {
      text: trimmed.slice(0, match.index).replace(/\s+$/, ""),
      lineBreak: true,
    };
  }
  return { text: trimmed, lineBreak: false };
}

/**
 * Convert a spoken punctuation command at the end of a finalized segment.
 * A command alone becomes the symbol; a stronger existing mark is kept, a
 * weaker one is replaced, otherwise the symbol is appended.
 */
export function applySpokenPunctuation(text: string): string {
  const trimmed = text.trim();
  for (const [command, symbol] of SPOKEN_PUNCTUATION) {
    const pattern = new RegExp(
      `(?:^|\\s)(${escapeRegExp(command)})(?:[.,!?;:])?\\s*$`,
      "i",
    );
    const match = pattern.exec(trimmed);
    if (!match || match.index === undefined) continue;
    const before = trimmed.slice(0, match.index).replace(/\s+$/, "");
    if (before.length === 0) return symbol;
    if (/[.?!]$/.test(before)) return before;
    if (/[.,;:]$/.test(before)) return `${before.slice(0, -1)}${symbol}`;
    return `${before}${symbol}`;
  }
  return trimmed;
}

function codePointLength(value: string): number {
  return Array.from(value).length;
}

/**
 * Append one finalized segment after the formatting pipeline. The cap is
 * measured in Unicode code points; an overflowing result leaves the current
 * text untouched and reports `overflow`.
 */
export function appendDictation(
  current: string,
  segment: string,
  maxChars: number = DEMO_DICTATION_MAX_CHARS,
): DictationAppendResult {
  const normalized = normalizeDictationCase(sanitizeDictation(segment));
  const lineBreak = extractSpokenLineBreak(normalized);
  const punctuated = applySpokenPunctuation(lineBreak.text);
  const clean = lineBreak.lineBreak ? `${punctuated}\n` : punctuated;
  if (clean.length === 0) {
    return { text: current, appended: false, overflow: false };
  }
  const boundary =
    current.length > 0 && !/\s$/.test(current) && !clean.startsWith("\n") ? " " : "";
  const next = `${current}${boundary}${clean}`.replace(/[ \t]+(?=\n$)/, "");
  if (codePointLength(current) > maxChars || codePointLength(next) > maxChars) {
    return { text: current, appended: false, overflow: true };
  }
  return { text: next, appended: true, overflow: false };
}
