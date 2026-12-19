// @vitest-environment node
import { spawn } from "node:child_process";
import net from "node:net";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  DATA_OK_REPLY,
  DATA_TOO_LARGE_REPLY,
  MAX_MESSAGE_BYTES,
  MAX_STORED_MESSAGES,
  appendStoredMessage,
  dataCompletionReply,
  decodeQuotedPrintable,
  dotUnstuff,
  extractConfirmLink,
  extractLinks,
  extractMailRecipients,
  extractMailSubject,
  mailBodyText,
} from "./fake-smtp-core.mjs";

let child: ReturnType<typeof spawn> | null = null;
let smtpPort = 0;
let httpPort = 0;
let base = "";

beforeAll(async () => {
  const proc = spawn(process.execPath, ["e2e/support/fake-smtp.mjs"], {
    cwd: process.cwd(),
    env: { ...process.env, E2E_SMTP_PORT: "0", E2E_SMTP_HTTP_PORT: "0" },
    stdio: ["ignore", "pipe", "pipe"],
  });
  child = proc;
  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("fake smtp did not start")), 5000);
    let output = "";
    proc.stdout?.on("data", (chunk: Buffer) => {
      output += chunk.toString("utf8");
      const match = output.match(
        /listening smtp=127\.0\.0\.1:(\d+) http=127\.0\.0\.1:(\d+)/,
      );
      if (!match) return;
      smtpPort = Number(match[1]);
      httpPort = Number(match[2]);
      base = `http://127.0.0.1:${httpPort}`;
      clearTimeout(timer);
      resolve();
    });
    proc.once("error", (error) => {
      clearTimeout(timer);
      reject(error);
    });
    proc.once("exit", (code) => {
      clearTimeout(timer);
      reject(new Error(`fake smtp exited early (${code ?? "signal"})`));
    });
  });
});

afterAll(() => {
  child?.kill("SIGTERM");
});

beforeEach(async () => {
  if (base) await fetch(`${base}/messages`, { method: "DELETE" });
});

interface SmtpClient {
  readLine(): Promise<string>;
  write(data: string): void;
  quit(): Promise<void>;
}

function connectSmtp(port: number): Promise<SmtpClient> {
  return new Promise((resolve, reject) => {
    const socket = net.connect({ host: "127.0.0.1", port });
    const lines: string[] = [];
    const waiters: Array<{
      resolve: (line: string) => void;
      reject: (error: Error) => void;
      timer: ReturnType<typeof setTimeout>;
    }> = [];
    let buffer = "";
    let closed = false;

    const failWaiters = (error: Error): void => {
      for (const waiter of waiters.splice(0)) {
        clearTimeout(waiter.timer);
        waiter.reject(error);
      }
    };

    socket.setEncoding("utf8");
    socket.on("data", (chunk: string) => {
      buffer += chunk;
      for (;;) {
        const index = buffer.indexOf("\r\n");
        if (index === -1) break;
        const line = buffer.slice(0, index);
        buffer = buffer.slice(index + 2);
        const waiter = waiters.shift();
        if (waiter) {
          clearTimeout(waiter.timer);
          waiter.resolve(line);
        } else {
          lines.push(line);
        }
      }
    });
    socket.on("error", (error) => {
      closed = true;
      failWaiters(error);
    });
    socket.on("close", () => {
      closed = true;
      failWaiters(new Error("connection closed"));
    });
    socket.once("connect", () => {
      resolve({
        readLine() {
          const queued = lines.shift();
          if (queued !== undefined) return Promise.resolve(queued);
          if (closed) return Promise.reject(new Error("connection closed"));
          return new Promise<string>((resolveLine, rejectLine) => {
            const timer = setTimeout(() => {
              const index = waiters.findIndex((entry) => entry.resolve === resolveLine);
              if (index !== -1) waiters.splice(index, 1);
              rejectLine(new Error("timed out waiting for SMTP line"));
            }, 5000);
            waiters.push({ resolve: resolveLine, reject: rejectLine, timer });
          });
        },
        write(data) {
          socket.write(data);
        },
        quit() {
          return new Promise<void>((resolveQuit) => {
            if (closed || socket.destroyed) {
              resolveQuit();
              return;
            }
            socket.once("close", () => resolveQuit());
            socket.end();
          });
        },
      });
    });
    socket.once("error", reject);
  });
}

describe("fake SMTP helpers", () => {
  it("dot-unstuffs only the first leading dot on each line", () => {
    expect(
      dotUnstuff(
        [
          "From: sender@example.test",
          "..leading-dot",
          "...two-extra",
          "plain",
          "",
        ].join("\r\n"),
      ),
    ).toBe(
      [
        "From: sender@example.test",
        ".leading-dot",
        "..two-extra",
        "plain",
        "",
      ].join("\r\n"),
    );
  });

  it("decodes quoted-printable soft breaks and UTF-8 bytes", () => {
    expect(decodeQuotedPrintable("caf=C3=A9 =\r\nline break=2E")).toBe(
      "café line break.",
    );
    expect(decodeQuotedPrintable("soft=\nbreak and =3D sign")).toBe(
      "softbreak and = sign",
    );
  });

  it("selects the DATA completion reply at the size boundary", () => {
    expect(dataCompletionReply(0)).toBe(DATA_OK_REPLY);
    expect(dataCompletionReply(MAX_MESSAGE_BYTES)).toBe(DATA_OK_REPLY);
    expect(dataCompletionReply(MAX_MESSAGE_BYTES + 1)).toBe(DATA_TOO_LARGE_REPLY);
  });

  it("caps stored messages to the newest entries", () => {
    const initial = Array.from({ length: 3 }, (_, index) => ({ id: index + 1 }));
    expect(appendStoredMessage(initial, { id: 4 }, 3)).toEqual([
      { id: 2 },
      { id: 3 },
      { id: 4 },
    ]);
    expect(appendStoredMessage(initial, { id: 4 }).length).toBe(4);
    expect(MAX_STORED_MESSAGES).toBe(100);
  });

  it("extracts recipients, subjects, text, and links from encoded mail", () => {
    const raw = [
      "From: noreply@example.test",
      "To: alice@example.test",
      "Subject: Confirm your email address",
      "Content-Type: text/plain; charset=utf-8",
      "Content-Transfer-Encoding: quoted-printable",
      "",
      "Confirm at http://127.0.0.1:3100/messages/settings/confirm?token=3Dabc123",
      "Body with =C3=A9 and a soft=",
      "break",
      "",
    ].join("\r\n");

    expect(extractMailRecipients(raw)).toEqual(["alice@example.test"]);
    expect(extractMailSubject(raw)).toBe("Confirm your email address");
    expect(mailBodyText(raw)).toContain("Body with é and a softbreak");
    expect(extractLinks(raw)).toEqual([
      "http://127.0.0.1:3100/messages/settings/confirm?token=abc123",
    ]);
    expect(extractConfirmLink(raw, "http://127.0.0.1:3100")).toEqual({
      link: "http://127.0.0.1:3100/messages/settings/confirm?token=abc123",
      token: "abc123",
    });
    expect(extractConfirmLink(raw, "http://127.0.0.1:9999")).toBeNull();
  });

  it("decodes RFC 2047-encoded subjects", () => {
    const raw = [
      "Subject: =?utf-8?q?Hello_=C3=A9?= =?utf-8?q?_world?=",
      "",
      "body",
    ].join("\r\n");
    expect(extractMailSubject(raw)).toBe("Hello é world");
  });
});

describe("fake SMTP server", () => {
  it("handles the SMTP dialogue, dot-unstuffs DATA, and stores the message", async () => {
    const client = await connectSmtp(smtpPort);
    expect(await client.readLine()).toBe("220 localhost ESMTP");

    client.write("EHLO test\r\n");
    expect(await client.readLine()).toBe("250-localhost");
    expect(await client.readLine()).toBe("250 SIZE 1048576");

    client.write("MAIL FROM:<noreply@example.test>\r\n");
    expect(await client.readLine()).toBe("250 OK");
    client.write("RCPT TO:<alice@example.test>\r\n");
    expect(await client.readLine()).toBe("250 OK");
    client.write("DATA\r\n");
    expect(await client.readLine()).toBe("354 End data with <CR><LF>.<CR><LF>");

    const rawMail = [
      "From: noreply@example.test",
      "To: alice@example.test",
      "Subject: Confirm your email address",
      "Content-Transfer-Encoding: quoted-printable",
      "",
      ".leading-dot",
      "Confirm http://127.0.0.1:3100/messages/settings/confirm?token=3Dtoken-1",
      "",
    ].join("\r\n");
    const stuffed = rawMail.replace(/\r\n\./g, "\r\n..");
    client.write(`${stuffed}\r\n.\r\n`);
    expect(await client.readLine()).toBe(DATA_OK_REPLY);

    client.write("QUIT\r\n");
    expect(await client.readLine()).toBe("221 Bye");
    await client.quit();

    const response = await fetch(`${base}/messages`);
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe("application/json; charset=utf-8");
    expect(response.headers.get("cache-control")).toBe("no-store");
    const payload = (await response.json()) as {
      messages: Array<{
        id: number;
        from: string;
        to: string[];
        raw: string;
        receivedAt: string;
        size: number;
      }>;
    };
    expect(payload.messages).toHaveLength(1);
    const message = payload.messages[0]!;
    expect(message).toMatchObject({
      from: "noreply@example.test",
      to: ["alice@example.test"],
    });
    expect(message.raw).toContain("\r\n.leading-dot\r\n");
    expect(message.raw).not.toContain("\r\n..leading-dot\r\n");
    expect(message.size).toBe(Buffer.byteLength(message.raw, "utf8"));
    expect(Number.isNaN(Date.parse(message.receivedAt))).toBe(false);
    expect(extractConfirmLink(message.raw, "http://127.0.0.1:3100")?.token).toBe(
      "token-1",
    );

    const cleared = await fetch(`${base}/messages`, { method: "DELETE" });
    expect(cleared.status).toBe(200);
    expect(await cleared.json()).toEqual({ ok: true });
    const afterClear = await fetch(`${base}/messages`);
    const empty = (await afterClear.json()) as { messages: unknown[] };
    expect(empty.messages).toEqual([]);
  });

  it("replies 552 for oversize DATA and rejects unknown commands and methods", async () => {
    const client = await connectSmtp(smtpPort);
    expect(await client.readLine()).toBe("220 localhost ESMTP");
    client.write("HELO test\r\n");
    expect(await client.readLine()).toBe("250 localhost");
    client.write("MAIL FROM:<noreply@example.test>\r\n");
    expect(await client.readLine()).toBe("250 OK");
    client.write("RCPT TO:<big@example.test>\r\n");
    expect(await client.readLine()).toBe("250 OK");
    client.write("DATA\r\n");
    expect(await client.readLine()).toBe("354 End data with <CR><LF>.<CR><LF>");

    const oversize = `Subject: big\r\n\r\n${"x".repeat(MAX_MESSAGE_BYTES)}\r\n.\r\n`;
    client.write(oversize);
    expect(await client.readLine()).toBe(DATA_TOO_LARGE_REPLY);
    client.write("NOOP\r\n");
    expect(await client.readLine()).toBe("250 OK");
    client.write("BOGUS\r\n");
    expect(await client.readLine()).toBe("502 Command not implemented");
    client.write("QUIT\r\n");
    expect(await client.readLine()).toBe("221 Bye");
    await client.quit();

    const messages = await fetch(`${base}/messages`);
    expect(await messages.json()).toEqual({ messages: [] });

    const health = await fetch(`${base}/healthz`);
    expect(health.status).toBe(200);
    expect(await health.json()).toEqual({ ok: true });

    const wrongHealthMethod = await fetch(`${base}/healthz`, { method: "POST" });
    expect(wrongHealthMethod.status).toBe(405);
    expect(await wrongHealthMethod.json()).toEqual({ error: "method_not_allowed" });

    const wrongMessagesMethod = await fetch(`${base}/messages`, { method: "POST" });
    expect(wrongMessagesMethod.status).toBe(405);
    expect(await wrongMessagesMethod.json()).toEqual({
      error: "method_not_allowed",
    });

    const missing = await fetch(`${base}/missing`);
    expect(missing.status).toBe(404);
    expect(await missing.json()).toEqual({ error: "not_found" });
  });
});
