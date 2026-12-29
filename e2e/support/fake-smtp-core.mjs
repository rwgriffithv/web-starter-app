// Pure helpers behind the test-only fake SMTP sink and the message E2E
// support. Kept separate from the TCP/HTTP servers so the protocol and mail
// parsing rules can be tested without opening a socket.

export const MAX_MESSAGE_BYTES = 1024 * 1024;
export const MAX_STORED_MESSAGES = 100;

export const DATA_OK_REPLY = "250 2.0.0 OK";
export const DATA_TOO_LARGE_REPLY = "552 5.3.4 Message size exceeds fixed maximum";

/**
 * Select the SMTP reply for a completed DATA section. The client waits for
 * this reply after closing its data writer; over-cap messages are discarded
 * before the caller stores them.
 * @param {number} sizeBytes
 * @param {number} [maxBytes]
 * @returns {string}
 */
export function dataCompletionReply(sizeBytes, maxBytes = MAX_MESSAGE_BYTES) {
  if (!Number.isFinite(sizeBytes) || sizeBytes < 0) {
    throw new TypeError("sizeBytes must be a non-negative number");
  }
  if (!Number.isFinite(maxBytes) || maxBytes <= 0) {
    throw new TypeError("maxBytes must be a positive number");
  }
  return sizeBytes > maxBytes ? DATA_TOO_LARGE_REPLY : DATA_OK_REPLY;
}

/**
 * Remove SMTP dot-stuffing: a leading dot is deleted from every line that
 * starts with one (the client doubled it before transmission).
 * @param {string} raw
 * @returns {string}
 */
export function dotUnstuff(raw) {
  if (typeof raw !== "string") throw new TypeError("raw must be a string");
  return raw.replace(/(^|\r\n)\./g, "$1");
}

/**
 * Decode quoted-printable content into a UTF-8 string. Soft line breaks are
 * removed and `=XX` escapes become bytes; unescaped characters keep their
 * UTF-8 encoding.
 * @param {string} input
 * @returns {string}
 */
export function decodeQuotedPrintable(input) {
  if (typeof input !== "string") throw new TypeError("input must be a string");
  const bytes = [];
  let index = 0;
  while (index < input.length) {
    const char = input[index];
    if (char === "=") {
      if (input.startsWith("=\r\n", index)) {
        index += 3;
        continue;
      }
      if (input.startsWith("=\n", index)) {
        index += 2;
        continue;
      }
      const hex = input.slice(index + 1, index + 3);
      if (/^[0-9a-fA-F]{2}$/.test(hex)) {
        bytes.push(Number.parseInt(hex, 16));
        index += 3;
        continue;
      }
    }
    const codePoint = input.codePointAt(index);
    if (codePoint === undefined) break;
    const character = String.fromCodePoint(codePoint);
    bytes.push(...Buffer.from(character, "utf8"));
    index += character.length;
  }
  return Buffer.from(bytes).toString("utf8");
}

function decodeMimeWords(value) {
  const joined = value.replace(/\?=\s+=\?/g, "?==?");
  return joined.replace(
    /=\?([^?]+)\?([qQbB])\?([^?]*)\?=/g,
    (match, charset, encoding, encoded) => {
      const normalizedCharset = String(charset).toLowerCase();
      if (
        normalizedCharset !== "utf-8" &&
        normalizedCharset !== "us-ascii" &&
        normalizedCharset !== "ascii"
      ) {
        return match;
      }
      if (String(encoding).toLowerCase() === "b") {
        try {
          return Buffer.from(String(encoded), "base64").toString("utf8");
        } catch {
          return match;
        }
      }
      const qp = String(encoded).replace(/_/g, " ");
      return decodeQuotedPrintable(qp);
    },
  );
}

/**
 * Split and unfold raw RFC 5322 headers.
 * @param {string} raw
 * @returns {Map<string, string>}
 */
export function parseMailHeaders(raw) {
  if (typeof raw !== "string") throw new TypeError("raw must be a string");
  const separator = raw.search(/\r?\n\r?\n/);
  const headerText = separator === -1 ? raw : raw.slice(0, separator);
  const unfolded = headerText.replace(/\r?\n[ \t]+/g, " ");
  const headers = new Map();
  for (const line of unfolded.split(/\r?\n/)) {
    const colon = line.indexOf(":");
    if (colon <= 0) continue;
    const name = line.slice(0, colon).trim().toLowerCase();
    const value = line.slice(colon + 1).trim();
    if (name) headers.set(name, value);
  }
  return headers;
}

/**
 * Return the raw body after the header block.
 * @param {string} raw
 * @returns {string}
 */
export function mailBody(raw) {
  if (typeof raw !== "string") throw new TypeError("raw must be a string");
  const separator = raw.search(/\r?\n\r?\n/);
  if (separator === -1) return "";
  const match = raw.slice(separator).match(/^\r?\n\r?\n/);
  return match ? raw.slice(separator + match[0].length) : "";
}

/**
 * Decode a message body using its Content-Transfer-Encoding header.
 * @param {string} raw
 * @returns {string}
 */
export function mailBodyText(raw) {
  const headers = parseMailHeaders(raw);
  const encoding = (headers.get("content-transfer-encoding") ?? "").toLowerCase();
  const body = mailBody(raw);
  return encoding.includes("quoted-printable") ? decodeQuotedPrintable(body) : body;
}

/**
 * Extract envelope-style recipient addresses from the To header.
 * @param {string} raw
 * @returns {string[]}
 */
export function extractMailRecipients(raw) {
  const to = parseMailHeaders(raw).get("to") ?? "";
  if (!to) return [];
  return to
    .split(",")
    .map((part) => {
      const angle = part.match(/<([^>]+)>/);
      return (angle?.[1] ?? part).trim();
    })
    .filter((address) => address.length > 0);
}

/**
 * Extract the decoded Subject header value.
 * @param {string} raw
 * @returns {string}
 */
export function extractMailSubject(raw) {
  const subject = parseMailHeaders(raw).get("subject") ?? "";
  return decodeMimeWords(subject);
}

/**
 * Extract absolute http(s) links from the decoded message text.
 * @param {string} raw
 * @returns {string[]}
 */
export function extractLinks(raw) {
  const text = mailBodyText(raw);
  const links = [];
  const pattern = /https?:\/\/[^\s<>"'`]+/g;
  for (const match of text.matchAll(pattern)) {
    const link = match[0].replace(/[),.;]+$/, "");
    if (link) links.push(link);
  }
  return links;
}

/**
 * Find the account-confirmation link matching one configured canonical app
 * origin. Returns null when no matching link is present.
 * @param {string} raw
 * @param {string} appOrigin
 * @returns {{ link: string, token: string } | null}
 */
export function extractConfirmLink(raw, appOrigin) {
  if (typeof appOrigin !== "string" || appOrigin === "") return null;
  let expected;
  try {
    expected = new URL(appOrigin).origin;
  } catch {
    return null;
  }
  for (const link of extractLinks(raw)) {
    let parsed;
    try {
      parsed = new URL(link);
    } catch {
      continue;
    }
    if (parsed.origin !== expected || parsed.pathname !== "/messages/settings/confirm") {
      continue;
    }
    const token = parsed.searchParams.get("token");
    if (token) return { link, token };
  }
  return null;
}

/**
 * Keep at most the newest `maxStored` messages, evicting the oldest.
 * @template T
 * @param {T[]} store
 * @param {T} message
 * @param {number} [maxStored]
 * @returns {T[]}
 */
export function appendStoredMessage(store, message, maxStored = MAX_STORED_MESSAGES) {
  if (!Array.isArray(store)) throw new TypeError("store must be an array");
  if (!Number.isInteger(maxStored) || maxStored <= 0) {
    throw new TypeError("maxStored must be a positive integer");
  }
  const next = [...store, message];
  return next.length > maxStored ? next.slice(next.length - maxStored) : next;
}

/**
 * Extract the address inside MAIL FROM:<...> or RCPT TO:<...>.
 * @param {string} argument
 * @returns {string}
 */
export function parseSmtpPath(argument) {
  const angle = argument.match(/<([^>]*)>/);
  if (angle) return (angle[1] ?? "").trim();
  const colon = argument.indexOf(":");
  const rest = colon === -1 ? argument : argument.slice(colon + 1);
  return rest.trim().split(/\s+/)[0]?.trim() ?? "";
}

/**
 * Normalize one line of DATA content into its transmitted raw line (without
 * the terminating CRLF).
 * @param {Buffer} line
 * @returns {string}
 */
export function decodeSmtpDataLine(line) {
  const withoutCr =
    line.length > 0 && line[line.length - 1] === 0x0d ? line.subarray(0, line.length - 1) : line;
  return withoutCr.toString("utf8");
}
