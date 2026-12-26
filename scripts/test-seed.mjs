import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import Database from "better-sqlite3";

const AUTH_TOKEN = "seed-test-token";
const MEDIA_TOKEN = "seed-test-media-token";
const MESSAGE_TOKEN = "seed-test-message-token";
const USERNAME = "admin";
const PASSWORD = "seed-test-password";
const PURPOSE = "media_read_asset";
const PURPOSE_DEFINITIONS = [
  {
    name: PURPOSE,
    description: "Read one asset.",
    claimSchema: {
      required: ["asset_id"],
      properties: { asset_id: { type: "string", pattern: "^[a-f0-9]{64}$" } },
    },
  },
  {
    name: "media_read_reference",
    description: "Read a referenced asset.",
    claimSchema: {
      required: ["namespace", "key"],
      properties: {
        namespace: { type: "string" },
        key: { type: "string" },
      },
    },
  },
  {
    name: "media_read_namespace",
    description: "Read assets in a namespace.",
    claimSchema: {
      required: ["namespace"],
      properties: { namespace: { type: "string" } },
    },
  },
  {
    name: "media_upload",
    description: "Upload an asset.",
    claimSchema: {
      required: ["max_bytes", "visibility"],
      properties: {
        max_bytes: { type: "integer", minimum: 1 },
        visibility: { type: "string", enum: ["public", "private"] },
      },
    },
  },
];
const MESSAGE_PURPOSE_DEFINITIONS = [
  {
    name: "message_box",
    description:
      "List, read, update, retry, and soft-delete the subject's own inbox/outbox and read durable groups/threads, admin scope-all read-only, and sender-only outbox fanout retry within the granted scope.",
    defaultTtlSeconds: 600,
    maxTtlSeconds: 3600,
    maxMintsPerMinute: 6000,
    claimSchema: {
      required: ["box"],
      properties: {
        box: { type: "string", enum: ["inbox", "outbox", "both", "none"] },
        group_scope: { type: "string", enum: ["member", "all"] },
      },
    },
  },
  {
    name: "message_send",
    description:
      "Prepare and send one logical message to immediate recipients, a group/thread snapshot, or a staged explicit audience, with a total delivery budget of max_recipients enforced at add, seal, and send.",
    defaultTtlSeconds: 900,
    maxTtlSeconds: 3600,
    maxMintsPerMinute: 600,
    claimSchema: {
      required: ["max_recipients"],
      properties: {
        max_recipients: { type: "integer", minimum: 1, maximum: 1000000 },
      },
    },
  },
  {
    name: "message_notifications",
    description:
      "Manage the subject's notification email address, verification, preferences, and mute lists.",
    defaultTtlSeconds: 600,
    maxTtlSeconds: 3600,
    maxMintsPerMinute: 600,
    claimSchema: {
      required: ["action"],
      properties: { action: { type: "string", enum: ["manage"] } },
    },
  },
  {
    name: "message_group_manage",
    description:
      "Create, update, delete, and manage members of durable groups within scope and max_members.",
    defaultTtlSeconds: 900,
    maxTtlSeconds: 3600,
    maxMintsPerMinute: 600,
    claimSchema: {
      required: ["scope", "max_members"],
      properties: {
        scope: { type: "string", enum: ["owned"] },
        max_members: { type: "integer", minimum: 1, maximum: 1000000 },
      },
    },
  },
  {
    name: "message_moderation",
    description:
      "Read the subject's own moderation status and acknowledge the subject's own warnings.",
    defaultTtlSeconds: 600,
    maxTtlSeconds: 3600,
    maxMintsPerMinute: 600,
    claimSchema: {
      required: ["action"],
      properties: {
        action: { type: "string", enum: ["status", "acknowledge"] },
      },
    },
  },
];
const TOTAL_PURPOSES = PURPOSE_DEFINITIONS.length + MESSAGE_PURPOSE_DEFINITIONS.length;
const SEED_ENTRYPOINT = path.resolve("dist/scripts/seed.js");
const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "web-starter-seed-"));
const dbPath = path.join(tempDir, "app.db");

const users = new Map();
const purposes = new Map();
let nextSub = 1;
let createCalls = 0;
let passwordChanges = 0;
let clientCalls = 0;
let client = null;
let contractCalls = 0;
let messageContractCalls = 0;
let purposeWrites = 0;
let minterWrites = 0;
let port = 0;

const contract = {
  version: 1,
  audience: "media",
  purposes: PURPOSE_DEFINITIONS.map((purpose) => ({
    ...purpose,
    audience: "media",
    defaultTtlSeconds: 600,
    maxTtlSeconds: 3600,
    revocable: false,
    requireIntrospection: false,
    maxMintsPerMinute: 6000,
  })),
};

const messageContract = {
  version: 3,
  audience: "message",
  purposes: MESSAGE_PURPOSE_DEFINITIONS.map((purpose) => ({
    ...purpose,
    audience: "message",
    revocable: false,
    requireIntrospection: false,
  })),
};

function now() {
  return new Date().toISOString();
}

function identity(user) {
  return {
    sub: user.sub,
    username: user.username,
    name: user.name,
    isActive: user.isActive,
    bannedUntil: null,
    banReason: null,
    createdAt: user.createdAt,
    updatedAt: user.updatedAt,
    deletedAt: null,
  };
}

function clientWire(input) {
  return {
    clientId: input.clientId,
    name: input.name,
    kind: input.kind,
    enabled: input.enabled,
    canIntrospect: false,
    createdAt: now(),
    updatedAt: now(),
    audiences: input.audiences ?? [],
    scopes: input.scopes ?? {},
  };
}

function purposeWire(purpose) {
  return {
    name: purpose.name,
    audience: purpose.audience,
    description: purpose.description ?? "",
    defaultTtlSeconds: purpose.defaultTtlSeconds,
    maxTtlSeconds: purpose.maxTtlSeconds,
    claimSchema: JSON.stringify(purpose.claimSchema),
    revocable: purpose.revocable,
    requireIntrospection: purpose.requireIntrospection,
    maxMintsPerMinute: purpose.maxMintsPerMinute,
    enabled: true,
    createdAt: now(),
    updatedAt: now(),
    serviceMinters: [...purpose.serviceMinters],
    sessionMinters: [...purpose.sessionMinters],
  };
}

function send(res, status, body) {
  res.writeHead(status, { "content-type": "application/json" });
  res.end(JSON.stringify(body));
}

function requireToken(req, res, token) {
  if (req.headers.authorization !== `Bearer ${token}`) {
    send(res, 401, { error: "unauthorized" });
    return false;
  }
  return true;
}

function findUser(sub) {
  return [...users.values()].find((user) => user.sub === sub);
}

function route(req, res, url, body) {
  if (req.method === "GET" && url.pathname === "/healthz") {
    send(res, 200, { status: "ok" });
    return;
  }
  if (req.method === "GET" && url.pathname === "/media/api/v1/capability-contract") {
    contractCalls += 1;
    if (!requireToken(req, res, MEDIA_TOKEN)) return;
    send(res, 200, contract);
    return;
  }
  if (req.method === "GET" && url.pathname === "/message/api/v1/capability-contract") {
    messageContractCalls += 1;
    if (!requireToken(req, res, MESSAGE_TOKEN)) return;
    send(res, 200, messageContract);
    return;
  }
  if (!requireToken(req, res, AUTH_TOKEN)) return;

  const clientMatch = url.pathname.match(/^\/auth\/api\/v1\/admin\/clients\/([^/]+)$/);
  if (clientMatch) {
    const clientId = decodeURIComponent(clientMatch[1]);
    if (req.method === "GET") {
      if (!client || client.clientId !== clientId) {
        send(res, 404, { error: "not_found" });
        return;
      }
      send(res, 200, client);
      return;
    }
    if (req.method === "PUT") {
      if (!clientId) {
        send(res, 400, { error: "invalid_client_id" });
        return;
      }
      clientCalls += 1;
      client = clientWire({ clientId, ...body });
      send(res, 200, client);
      return;
    }
  }

  const purposeMatch = url.pathname.match(
    /^\/auth\/api\/v1\/admin\/capability-purposes\/([^/]+)(\/minters)?$/,
  );
  if (purposeMatch) {
    const name = decodeURIComponent(purposeMatch[1]);
    const suffix = purposeMatch[2] ?? "";
    if (req.method === "GET" && suffix === "") {
      const stored = purposes.get(name);
      if (!stored) {
        send(res, 404, { error: "not_found" });
        return;
      }
      send(res, 200, stored);
      return;
    }
    if (req.method === "PUT" && suffix === "") {
      purposeWrites += 1;
      const stored = purposeWire({
        name,
        audience: body.audience,
        description: body.description,
        defaultTtlSeconds: body.defaultTtlSeconds,
        maxTtlSeconds: body.maxTtlSeconds,
        claimSchema: body.claimSchema,
        revocable: body.revocable,
        requireIntrospection: body.requireIntrospection,
        maxMintsPerMinute: body.maxMintsPerMinute,
        sessionMinters: body.sessionMinters ?? [],
        serviceMinters: body.serviceMinters ?? [],
      });
      purposes.set(name, stored);
      send(res, 200, stored);
      return;
    }
    if (req.method === "PUT" && suffix === "/minters") {
      const stored = purposes.get(name);
      if (!stored) {
        send(res, 404, { error: "not_found" });
        return;
      }
      minterWrites += 1;
      stored.sessionMinters = [...(body.sessionMinters ?? [])];
      stored.serviceMinters = [...(body.serviceMinters ?? [])];
      stored.updatedAt = now();
      send(res, 200, stored);
      return;
    }
  }

  if (req.method === "GET" && url.pathname === "/auth/api/v1/admin/users") {
    const deleted = url.searchParams.get("deleted") === "true";
    const username = url.searchParams.get("username");
    const limit = Number(url.searchParams.get("limit") ?? "50");
    const offset = Number(url.searchParams.get("offset") ?? "0");
    const matches = deleted
      ? []
      : [...users.values()].filter(
          (user) =>
            !username || user.username.toLowerCase() === username.toLowerCase(),
        );
    send(res, 200, {
      items: matches.slice(offset, offset + limit).map(identity),
      total: matches.length,
      limit,
      offset,
    });
    return;
  }

  if (req.method === "POST" && url.pathname === "/auth/api/v1/admin/users") {
    createCalls += 1;
    const username = String(body.username ?? "").trim();
    const name = String(body.name ?? "").trim();
    const password = String(body.password ?? "");
    if (!username || !name) {
      send(res, 400, { error: "invalid_input" });
      return;
    }
    if (password.length < 8) {
      send(res, 400, { error: "password_too_short" });
      return;
    }
    if (
      [...users.values()].some(
        (user) => user.username.toLowerCase() === username.toLowerCase(),
      )
    ) {
      send(res, 409, { error: "username_taken" });
      return;
    }
    const user = {
      sub: `sub-${nextSub++}`,
      username,
      name,
      password,
      isActive: true,
      createdAt: now(),
      updatedAt: now(),
    };
    users.set(user.sub, user);
    send(res, 201, identity(user));
    return;
  }

  const userMatch = url.pathname.match(
    /^\/auth\/api\/v1\/admin\/users\/([^/]+)(\/password|\/sessions\/revoke-all)?$/,
  );
  if (userMatch) {
    const user = findUser(decodeURIComponent(userMatch[1]));
    if (!user) {
      send(res, 404, { error: "not_found" });
      return;
    }
    const suffix = userMatch[2] ?? "";
    if (req.method === "POST" && suffix === "/password") {
      const password = String(body.password ?? "");
      if (password.length < 8) {
        send(res, 400, { error: "password_too_short" });
        return;
      }
      if (password === user.password) {
        send(res, 200, { success: true, changed: false });
        return;
      }
      user.password = password;
      user.updatedAt = now();
      passwordChanges += 1;
      send(res, 200, { success: true, changed: true });
      return;
    }
    if (req.method === "POST" && suffix === "/sessions/revoke-all") {
      send(res, 200, { success: true });
      return;
    }
    if (req.method === "PATCH" && suffix === "") {
      if (typeof body.isActive === "boolean") {
        user.isActive = body.isActive;
        user.updatedAt = now();
      }
      send(res, 200, identity(user));
      return;
    }
  }

  send(res, 404, { error: "not_found" });
}

const server = http.createServer((req, res) => {
  const url = new URL(req.url ?? "/", "http://127.0.0.1");
  const chunks = [];
  req.on("data", (chunk) => chunks.push(chunk));
  req.on("end", () => {
    let body = {};
    if (chunks.length > 0) {
      try {
        body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
      } catch {
        send(res, 400, { error: "invalid_json" });
        return;
      }
    }
    try {
      route(req, res, url, body);
    } catch (error) {
      send(res, 500, {
        error: "stub_failure",
        detail: error instanceof Error ? error.message : String(error),
      });
    }
  });
});

function runSeed(envOverrides = {}) {
  return new Promise((resolve, reject) => {
    const seedEnv = {
      ...process.env,
      NODE_ENV: "production",
      DATABASE_URL: `file:${dbPath}`,
      AUTH_SERVICE_URL: `http://127.0.0.1:${port}`,
      MEDIA_SERVICE_URL: `http://127.0.0.1:${port}`,
      MESSAGE_SERVICE_URL: `http://127.0.0.1:${port}`,
      AUTH_API_TOKEN: AUTH_TOKEN,
      MEDIA_API_TOKEN: MEDIA_TOKEN,
      MESSAGE_API_TOKEN: MESSAGE_TOKEN,
      ADMIN_USERNAME: USERNAME,
      ADMIN_PASSWORD: PASSWORD,
      ADMIN_NAME: "Admin",
      ...envOverrides,
    };
    // The content key is app-only; the seed job must never receive it.
    delete seedEnv.MESSAGE_CONTENT_KEY;
    const child = spawn(process.execPath, [SEED_ENTRYPOINT], {
      cwd: process.cwd(),
      env: seedEnv,
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk) => {
      stdout += chunk;
    });
    child.stderr.on("data", (chunk) => {
      stderr += chunk;
    });
    const timer = setTimeout(() => child.kill("SIGKILL"), 30_000);
    child.once("error", (error) => {
      clearTimeout(timer);
      reject(error);
    });
    child.once("close", (code, signal) => {
      clearTimeout(timer);
      resolve({ code, signal, output: `${stdout}\n${stderr}` });
    });
  });
}

async function runSeedOk(envOverrides = {}) {
  const result = await runSeed(envOverrides);
  if (result.code !== 0) {
    throw new Error(
      `seed entrypoint failed (status ${result.code}, signal ${result.signal ?? "none"}):\n${result.output}`,
    );
  }
  return result.output;
}

function resetAuthState() {
  users.clear();
  purposes.clear();
  client = null;
  nextSub = 1;
  createCalls = 0;
  passwordChanges = 0;
  clientCalls = 0;
  contractCalls = 0;
  messageContractCalls = 0;
  purposeWrites = 0;
  minterWrites = 0;
}

async function main() {
  assert.ok(
    fs.existsSync(SEED_ENTRYPOINT),
    `missing ${SEED_ENTRYPOINT}; run npm run build:seed first`,
  );

  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const address = server.address();
  assert.ok(address && typeof address === "object");
  port = address.port;

  try {
    const first = await runSeedOk();
    assert.ok(
      first.includes("[seed] created: admin"),
      `first run did not create the admin:\n${first}`,
    );
    assert.ok(
      first.includes("[media-contract] Registered purpose"),
      `first run did not register the media contract:\n${first}`,
    );
    assert.ok(
      first.includes("[message-contract] Registered purpose"),
      `first run did not register the message contract:\n${first}`,
    );
    assert.equal(createCalls, 1, "first run should create exactly one account");
    assert.equal(passwordChanges, 0, "first run should not reset a password");
    assert.equal(users.size, 1, "first run should leave exactly one account");
    assert.equal(clientCalls, 1, "first run should register the first-party client");
    assert.equal(client?.clientId, "app", "default client id should be app");
    assert.equal(client?.kind, "first_party");
    assert.equal(client?.enabled, true);
    assert.deepEqual(client?.audiences, ["app"]);
    assert.deepEqual(client?.scopes, {});
    assert.equal(contractCalls, 1, "first run should fetch the media contract once");
    assert.equal(messageContractCalls, 1, "first run should fetch the message contract once");
    assert.equal(purposeWrites, TOTAL_PURPOSES, "first run should create every purpose");
    for (const purpose of [...PURPOSE_DEFINITIONS, ...MESSAGE_PURPOSE_DEFINITIONS]) {
      assert.deepEqual(purposes.get(purpose.name)?.sessionMinters, ["app"]);
      assert.deepEqual(purposes.get(purpose.name)?.serviceMinters, []);
    }

    const db = new Database(dbPath, { readonly: true });
    try {
      const role = db
        .prepare("SELECT role FROM user_roles WHERE auth_sub = ?")
        .get("sub-1");
      assert.deepEqual(role, { role: "admin" });
      const count = db.prepare("SELECT COUNT(*) AS count FROM user_roles").get();
      assert.equal(count.count, 1);
    } finally {
      db.close();
    }

    const second = await runSeedOk();
    assert.ok(
      second.includes("[seed] exists: admin"),
      `second run did not reconcile the existing admin:\n${second}`,
    );
    assert.ok(
      second.includes("password already matches"),
      `second run should not change the password:\n${second}`,
    );
    assert.equal(createCalls, 1, "second run must not create another account");
    assert.equal(passwordChanges, 0, "second run must not change the password");
    assert.equal(users.size, 1, "second run must not add accounts");
    assert.equal(clientCalls, 1, "second run must not re-upsert an existing client");
    assert.equal(
      purposeWrites,
      TOTAL_PURPOSES,
      "second run must not rewrite compatible purposes",
    );
    assert.equal(minterWrites, 0, "second run must leave an already-authorized minter alone");

    purposes.get(PURPOSE).sessionMinters.push("operator");
    const unioned = await runSeedOk({ MEDIA_CAPABILITY_SESSION_MINTERS: "partner" });
    assert.ok(
      unioned.includes("[media-contract] Contract v1 is registered"),
      `minter union run did not report compatibility:\n${unioned}`,
    );
    assert.equal(
      minterWrites,
      PURPOSE_DEFINITIONS.length,
      "configured minters should update the union once per purpose",
    );
    assert.deepEqual(purposes.get(PURPOSE)?.sessionMinters, ["app", "operator", "partner"]);

    purposes.get(PURPOSE).audience = "wrong";
    const messageCallsBeforeDrift = messageContractCalls;
    const drift = await runSeed();
    assert.notEqual(drift.code, 0, "media-owned drift must fail the seed");
    assert.match(drift.output, /media_read_asset/);
    assert.match(drift.output, /audience expected "media", got "wrong"/);
    assert.equal(
      messageContractCalls,
      messageCallsBeforeDrift,
      "media drift must fail before the message contract is fetched",
    );
    assert.equal(
      purposes.get(PURPOSE).audience,
      "wrong",
      "the seed must not rewrite an operator-owned drifting purpose",
    );
    purposes.get(PURPOSE).audience = "media";

    resetAuthState();
    const noPassword = await runSeedOk({ ADMIN_PASSWORD: "" });
    assert.ok(
      noPassword.includes("[seed] skipped-no-password: admin"),
      `missing ADMIN_PASSWORD should skip account creation:\n${noPassword}`,
    );
    assert.equal(clientCalls, 1, "missing password still registers the client");
    assert.equal(
      purposeWrites,
      TOTAL_PURPOSES,
      "missing password still registers the contracts",
    );
    assert.equal(messageContractCalls, 1, "missing password still registers the message contract");
    assert.deepEqual(purposes.get(PURPOSE)?.sessionMinters, ["app"]);
    assert.deepEqual(purposes.get("message_send")?.sessionMinters, ["app"]);

    const mediaTokenCalls = contractCalls;
    const messageTokenCalls = messageContractCalls;
    const missingToken = await runSeed({ MEDIA_API_TOKEN: "" });
    assert.notEqual(missingToken.code, 0, "missing MEDIA_API_TOKEN must fail the seed");
    assert.match(missingToken.output, /MEDIA_API_TOKEN is not configured/);
    assert.equal(
      contractCalls,
      mediaTokenCalls,
      "missing MEDIA_API_TOKEN must fail before a contract request",
    );
    assert.equal(
      messageContractCalls,
      messageTokenCalls,
      "missing MEDIA_API_TOKEN must fail before the message contract",
    );

    const messageCallsBeforeMissing = messageContractCalls;
    const missingMessageToken = await runSeed({ MESSAGE_API_TOKEN: "" });
    assert.notEqual(missingMessageToken.code, 0, "missing MESSAGE_API_TOKEN must fail the seed");
    assert.match(missingMessageToken.output, /MESSAGE_API_TOKEN is not configured/);
    assert.equal(
      messageContractCalls,
      messageCallsBeforeMissing,
      "missing MESSAGE_API_TOKEN must fail before a message contract request",
    );

    const messageCallsBeforeSkip = messageContractCalls;
    const skippedMessage = await runSeedOk({ MESSAGE_SERVICE_URL: "", MESSAGE_API_TOKEN: "" });
    assert.ok(
      skippedMessage.includes(
        "[seed] message capability contract: skipped (MESSAGE_SERVICE_URL is not set)",
      ),
      `unset MESSAGE_SERVICE_URL should skip message registration:\n${skippedMessage}`,
    );
    assert.equal(
      messageContractCalls,
      messageCallsBeforeSkip,
      "unset MESSAGE_SERVICE_URL must skip before any message contract request",
    );

    console.log(
      "seed entrypoint smoke test passed: client, first admin, media/message contract " +
        "create/reuse, minter union, drift failure, missing-password contract registration, " +
        "missing media/message tokens, unset message URL skip.",
    );
  } finally {
    server.closeAllConnections?.();
    await new Promise((resolve) => server.close(resolve));
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
}

await main();
