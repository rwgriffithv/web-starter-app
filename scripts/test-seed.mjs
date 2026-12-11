import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import Database from "better-sqlite3";

const TOKEN = "seed-test-token";
const USERNAME = "admin";
const PASSWORD = "seed-test-password";
const SEED_ENTRYPOINT = path.resolve("dist/scripts/seed.js");
const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "web-starter-seed-"));
const dbPath = path.join(tempDir, "app.db");

const users = new Map();
let nextSub = 1;
let createCalls = 0;
let passwordChanges = 0;
let clientCalls = 0;
let lastClient = null;
let port = 0;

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

function send(res, status, body) {
  res.writeHead(status, { "content-type": "application/json" });
  res.end(JSON.stringify(body));
}

function requireServiceToken(req, res) {
  if (req.headers.authorization !== `Bearer ${TOKEN}`) {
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
  if (!requireServiceToken(req, res)) return;

  if (req.method === "PUT" && url.pathname.startsWith("/auth/api/v1/admin/clients/")) {
    const clientId = decodeURIComponent(url.pathname.split("/").pop() ?? "");
    if (!clientId) {
      send(res, 400, { error: "invalid_client_id" });
      return;
    }
    clientCalls += 1;
    lastClient = { clientId, ...body };
    send(res, 200, {
      clientId,
      name: body.name,
      kind: body.kind,
      enabled: body.enabled,
      canIntrospect: false,
      createdAt: now(),
      updatedAt: now(),
      audiences: body.audiences ?? [],
      scopes: body.scopes ?? {},
    });
    return;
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

  const match = url.pathname.match(
    /^\/auth\/api\/v1\/admin\/users\/([^/]+)(\/password|\/sessions\/revoke-all)?$/,
  );
  if (match) {
    const user = findUser(decodeURIComponent(match[1]));
    if (!user) {
      send(res, 404, { error: "not_found" });
      return;
    }
    const suffix = match[2] ?? "";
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

function runSeed() {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [SEED_ENTRYPOINT], {
      cwd: process.cwd(),
      env: {
        ...process.env,
        NODE_ENV: "production",
        DATABASE_URL: `file:${dbPath}`,
        AUTH_SERVICE_URL: `http://127.0.0.1:${port}`,
        AUTH_API_TOKEN: TOKEN,
        ADMIN_USERNAME: USERNAME,
        ADMIN_PASSWORD: PASSWORD,
        ADMIN_NAME: "Admin",
      },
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
      const output = `${stdout}\n${stderr}`;
      if (code !== 0) {
        reject(
          new Error(
            `seed entrypoint failed (status ${code}, signal ${signal ?? "none"}):\n${output}`,
          ),
        );
        return;
      }
      resolve(output);
    });
  });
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
    const first = await runSeed();
    assert.ok(
      first.includes("[seed] created: admin"),
      `first run did not create the admin:\n${first}`,
    );
    assert.equal(createCalls, 1, "first run should create exactly one account");
    assert.equal(passwordChanges, 0, "first run should not reset a password");
    assert.equal(users.size, 1, "first run should leave exactly one account");
    assert.equal(clientCalls, 1, "first run should register the first-party client");
    assert.equal(lastClient?.clientId, "app", "default client id should be app");
    assert.equal(lastClient?.kind, "first_party");
    assert.equal(lastClient?.enabled, true);
    assert.deepEqual(lastClient?.audiences, ["app"]);
    assert.deepEqual(lastClient?.scopes, {});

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

    const second = await runSeed();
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
    assert.equal(clientCalls, 2, "second run must re-upsert the same client idempotently");

    console.log(
      "seed entrypoint smoke test passed: client registration + two runs, one account, admin role, no duplicate work.",
    );
  } finally {
    server.closeAllConnections?.();
    await new Promise((resolve) => server.close(resolve));
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
}

await main();
