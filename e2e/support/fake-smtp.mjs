#!/usr/bin/env node
// Test-only SMTP sink and HTTP control API for the disposable E2E stack. Binds
// loopback only and is never imported by application code.
import http from "node:http";
import net from "node:net";
import {
  DATA_OK_REPLY,
  DATA_TOO_LARGE_REPLY,
  MAX_MESSAGE_BYTES,
  MAX_STORED_MESSAGES,
  appendStoredMessage,
  decodeSmtpDataLine,
  dotUnstuff,
  parseSmtpPath,
} from "./fake-smtp-core.mjs";

function parsePort(raw, name) {
  const text = String(raw ?? "").trim();
  if (!/^\d+$/.test(text)) {
    throw new Error(`${name} must be a port between 0 and 65535 (got "${raw ?? ""}")`);
  }
  const port = Number(text);
  if (!Number.isInteger(port) || port < 0 || port > 65535) {
    throw new Error(`${name} must be a port between 0 and 65535 (got "${raw}")`);
  }
  return port;
}

let smtpPort;
let httpPort;
try {
  smtpPort = parsePort(process.env.E2E_SMTP_PORT || "3185", "E2E_SMTP_PORT");
  httpPort = parsePort(process.env.E2E_SMTP_HTTP_PORT || "3186", "E2E_SMTP_HTTP_PORT");
} catch (error) {
  console.error(`[fake-smtp] ${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
}

let store = [];
let nextId = 1;
const sockets = new Set();

function json(response, status, payload) {
  const body = JSON.stringify(payload);
  response.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
    "content-length": Buffer.byteLength(body),
  });
  response.end(body);
}

const controlServer = http.createServer((request, response) => {
  const url = new URL(request.url ?? "/", "http://127.0.0.1");
  if (url.pathname === "/healthz") {
    if (request.method !== "GET") return json(response, 405, { error: "method_not_allowed" });
    return json(response, 200, { ok: true });
  }
  if (url.pathname === "/messages") {
    if (request.method === "GET") return json(response, 200, { messages: store });
    if (request.method === "DELETE") {
      store = [];
      return json(response, 200, { ok: true });
    }
    return json(response, 405, { error: "method_not_allowed" });
  }
  return json(response, 404, { error: "not_found" });
});

const smtpServer = net.createServer((socket) => {
  sockets.add(socket);
  socket.on("close", () => sockets.delete(socket));
  socket.on("error", () => sockets.delete(socket));

  let pending = Buffer.alloc(0);
  let inData = false;
  let from = "";
  let recipients = [];
  let dataLines = [];
  let dataSize = 0;
  let dataOversized = false;

  socket.write("220 localhost ESMTP\r\n");

  function reply(line) {
    if (!socket.destroyed) socket.write(`${line}\r\n`);
  }

  function resetTransaction() {
    from = "";
    recipients = [];
    dataLines = [];
    dataSize = 0;
    dataOversized = false;
  }

  function finishData() {
    inData = false;
    if (dataOversized || dataSize > MAX_MESSAGE_BYTES) {
      resetTransaction();
      reply(DATA_TOO_LARGE_REPLY);
      return;
    }
    const raw = dotUnstuff(`${dataLines.join("\r\n")}\r\n`);
    const message = {
      id: nextId,
      from,
      to: [...recipients],
      raw,
      receivedAt: new Date().toISOString(),
      size: Buffer.byteLength(raw, "utf8"),
    };
    nextId += 1;
    store = appendStoredMessage(store, message, MAX_STORED_MESSAGES);
    resetTransaction();
    reply(DATA_OK_REPLY);
  }

  function handleLine(line) {
    if (inData) {
      if (line === ".") {
        finishData();
        return;
      }
      dataSize += Buffer.byteLength(line, "utf8") + 2;
      if (dataSize > MAX_MESSAGE_BYTES) {
        dataOversized = true;
        dataLines = [];
      } else if (!dataOversized) {
        dataLines.push(line);
      }
      return;
    }
    const command = line.trim();
    const upper = command.toUpperCase();
    if (upper.startsWith("EHLO")) {
      socket.write("250-localhost\r\n250 SIZE 1048576\r\n");
      return;
    }
    if (upper.startsWith("HELO")) {
      reply("250 localhost");
      return;
    }
    if (upper.startsWith("MAIL FROM:")) {
      from = parseSmtpPath(command.slice("MAIL FROM:".length));
      recipients = [];
      reply("250 OK");
      return;
    }
    if (upper.startsWith("RCPT TO:")) {
      const recipient = parseSmtpPath(command.slice("RCPT TO:".length));
      if (recipient) recipients.push(recipient);
      reply("250 OK");
      return;
    }
    if (upper === "DATA") {
      inData = true;
      dataLines = [];
      dataSize = 0;
      dataOversized = false;
      reply("354 End data with <CR><LF>.<CR><LF>");
      return;
    }
    if (upper.startsWith("RSET")) {
      resetTransaction();
      reply("250 OK");
      return;
    }
    if (upper.startsWith("NOOP")) {
      reply("250 OK");
      return;
    }
    if (upper.startsWith("QUIT")) {
      socket.write("221 Bye\r\n");
      socket.end();
      return;
    }
    if (command === "") return;
    reply("502 Command not implemented");
  }

  socket.on("data", (chunk) => {
    pending = Buffer.concat([pending, chunk]);
    for (;;) {
      const newline = pending.indexOf(0x0a);
      if (newline === -1) break;
      const lineBuffer = pending.subarray(0, newline);
      pending = pending.subarray(newline + 1);
      const line = decodeSmtpDataLine(lineBuffer);
      if (inData) {
        handleLine(line);
      } else {
        handleLine(line.replace(/\r$/, ""));
      }
      if (socket.destroyed) return;
    }
  });
});

function listen(server, port) {
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, "127.0.0.1", () => {
      server.off("error", reject);
      resolve();
    });
  });
}

function shutdown() {
  for (const socket of sockets) socket.destroy();
  smtpServer.close();
  controlServer.close();
  process.exit(0);
}

process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);

try {
  await listen(smtpServer, smtpPort);
  await listen(controlServer, httpPort);
} catch (error) {
  console.error(
    `[fake-smtp] failed to listen: ${error instanceof Error ? error.message : String(error)}`,
  );
  process.exit(1);
}
const actualSmtpPort = smtpServer.address().port;
const actualHttpPort = controlServer.address().port;
console.log(
  `[fake-smtp] listening smtp=127.0.0.1:${actualSmtpPort} http=127.0.0.1:${actualHttpPort}`,
);
