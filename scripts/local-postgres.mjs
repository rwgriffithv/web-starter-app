// Rootless local PostgreSQL helper shared by the persistent development stack
// and the disposable E2E stack. The cluster runs as the current non-root user,
// listens only on loopback, uses a private Unix socket directory, and keeps
// its data under .cache/ (mode 0700). Roles are provisioned through the
// toolkit-owned initdb renderer/provisioner, never by duplicating role SQL.
import { spawnSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { portInUse } from "./ports.mjs";

const POSTGRES_SYSTEM_BIN = "/usr/lib/postgresql/17/bin";
const REQUIRED_BINARIES = ["initdb", "pg_ctl", "postgres", "psql", "pg_isready"];

/** @typedef {"dev" | "e2e"} LocalPostgresProfile */
/** @typedef {{ role: string, database: string, passwordEnv: string, password: string }} LocalPostgresRole */

function cleanPostgresEnv(binDir, extra = {}) {
  /** @type {Record<string, string>} */
  const env = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (value === undefined) continue;
    if (key.startsWith("PG")) continue;
    env[key] = value;
  }
  env.PATH = `${binDir}${path.delimiter}${env.PATH ?? ""}`;
  for (const [key, value] of Object.entries(extra)) {
    if (value !== undefined) env[key] = value;
  }
  return env;
}

function runChecked(command, args, env, label) {
  const result = spawnSync(command, args, {
    env,
    encoding: "utf8",
    maxBuffer: 8 * 1024 * 1024,
  });
  if (result.error) {
    throw new Error(`${label} failed to start: ${result.error.message}`);
  }
  if (result.status !== 0) {
    const detail = `${result.stderr ?? ""}\n${result.stdout ?? ""}`
      .trim()
      .split("\n")
      .filter(Boolean)
      .slice(-12)
      .join("\n");
    throw new Error(
      `${label} failed (exit ${result.status ?? "unknown"})${detail ? `:\n${detail}` : ""}`,
    );
  }
  return result.stdout ?? "";
}

function isExecutable(file) {
  try {
    fs.accessSync(file, fs.constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

/**
 * Locate PostgreSQL 17 server binaries from the Debian package layout or the
 * installed pg_config. Fails with actionable setup guidance when missing.
 * @returns {string}
 */
export function findPostgresBinDir() {
  /** @type {string[]} */
  const candidates = [];
  if (isExecutable(path.join(POSTGRES_SYSTEM_BIN, "initdb"))) {
    candidates.push(POSTGRES_SYSTEM_BIN);
  }
  const pgConfig = spawnSync("pg_config", ["--bindir"], { encoding: "utf8" });
  if (pgConfig.status === 0) {
    const bindir = (pgConfig.stdout ?? "").trim();
    if (bindir) candidates.push(bindir);
  }
  for (const candidate of candidates) {
    if (REQUIRED_BINARIES.every((binary) => isExecutable(path.join(candidate, binary)))) {
      return path.resolve(candidate);
    }
  }
  throw new Error(
    "PostgreSQL 17 server binaries are missing (initdb, pg_ctl, postgres). " +
      "Use the rebuilt web-deploy-env development base/devcontainer, which installs postgresql-17, " +
      "or install the PostgreSQL 17 server package on the host.",
  );
}

function ensurePrivateDir(dir) {
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  fs.chmodSync(dir, 0o700);
}

function assertNonRoot(profile) {
  if (typeof process.getuid === "function" && process.getuid() === 0) {
    throw new Error(
      `local ${profile} PostgreSQL must run as a non-root user; initdb and postgres refuse root. ` +
        "Run the development/E2E stack as the container developer user.",
    );
  }
}

function readPostmasterPort(dataDir) {
  const pidFile = path.join(dataDir, "postmaster.pid");
  try {
    const lines = fs.readFileSync(pidFile, "utf8").split(/\r?\n/);
    const port = Number(lines[3]?.trim());
    return Number.isInteger(port) && port > 0 ? port : null;
  } catch {
    return null;
  }
}

function isClusterRunning(pgCtl, dataDir, env) {
  const result = spawnSync(pgCtl, ["status", "-D", dataDir], {
    env,
    encoding: "utf8",
  });
  return result.status === 0;
}

function waitReady(pgIsReady, port, env, profile) {
  const deadline = Date.now() + 30_000;
  let last = "no response";
  while (Date.now() < deadline) {
    const result = spawnSync(
      pgIsReady,
      ["-h", "127.0.0.1", "-p", String(port), "-d", "postgres", "-q"],
      { env, encoding: "utf8" },
    );
    if (result.status === 0) return;
    last = (result.stderr || result.stdout || `exit ${result.status ?? "unknown"}`).trim();
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 300);
  }
  throw new Error(`local ${profile} PostgreSQL did not become ready on 127.0.0.1:${port}: ${last}`);
}

function deterministicDevPassword(projectRoot, passwordEnv) {
  return crypto
    .createHash("sha256")
    .update(`local-dev-postgres|${path.resolve(projectRoot)}|${passwordEnv}`)
    .digest("hex")
    .slice(0, 32);
}

function parseRolesFile(rolesFile) {
  /** @type {Array<{ role: string, database: string, passwordEnv: string }>} */
  const rows = [];
  for (const raw of fs.readFileSync(rolesFile, "utf8").split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) continue;
    const match = line.match(
      /^([A-Za-z_][A-Za-z0-9_]*):([A-Za-z_][A-Za-z0-9_]*):([A-Za-z_][A-Za-z0-9_]*)$/,
    );
    if (!match) {
      throw new Error(`unexpected initdb roles line: ${JSON.stringify(line)}`);
    }
    rows.push({ role: match[1], database: match[2], passwordEnv: match[3] });
  }
  if (rows.length === 0) throw new Error("compose selection rendered no active database roles");
  return rows;
}

/**
 * Start or reuse a rootless local PostgreSQL cluster and provision active
 * roles/databases through compose_state emit-initdb + 01-provision.sh.
 *
 * @param {{
 *   profile: LocalPostgresProfile,
 *   rootDir: string,
 *   port: number,
 *   projectRoot?: string,
 *   submoduleDir?: string,
 * }} options
 */
export async function prepareLocalPostgres(options) {
  const profile = options.profile;
  if (profile !== "dev" && profile !== "e2e") {
    throw new Error(`unknown local PostgreSQL profile: ${String(profile)}`);
  }
  if (!Number.isInteger(options.port) || options.port < 1 || options.port > 65535) {
    throw new Error(`invalid local PostgreSQL port: ${String(options.port)}`);
  }
  if (options.port === 5432) {
    throw new Error(
      "local PostgreSQL refuses the system default port 5432; choose a dedicated non-default port",
    );
  }
  assertNonRoot(profile);

  const projectRoot = path.resolve(options.projectRoot ?? process.cwd());
  const submoduleDir = path.resolve(
    options.submoduleDir ?? path.join(projectRoot, "web-deploy-env"),
  );
  const rootDir = path.resolve(options.rootDir);
  const binDir = findPostgresBinDir();
  const initdb = path.join(binDir, "initdb");
  const pgCtl = path.join(binDir, "pg_ctl");
  const pgIsReady = path.join(binDir, "pg_isready");
  const dataDir = path.join(rootDir, "data");
  const socketDir = path.join(rootDir, "socket");
  const logPath = path.join(rootDir, "postgres.log");
  const rolesFile = path.join(rootDir, "initdb.roles");

  const baseEnv = cleanPostgresEnv(binDir);
  let startedByUs = false;
  let stopped = false;
  let roleRows = [];

  function stopCluster() {
    if (!fs.existsSync(path.join(dataDir, "PG_VERSION"))) return;
    if (isClusterRunning(pgCtl, dataDir, baseEnv)) {
      spawnSync(pgCtl, ["-D", dataDir, "-m", "fast", "-w", "-t", "30", "stop"], {
        env: baseEnv,
        encoding: "utf8",
      });
    }
  }

  function stop({ cleanup = profile === "e2e" } = {}) {
    if (stopped) return;
    stopped = true;
    if (startedByUs) stopCluster();
    if (cleanup) {
      fs.rmSync(rootDir, { recursive: true, force: true });
    }
  }

  if (profile === "e2e") {
    if (fs.existsSync(path.join(dataDir, "PG_VERSION"))) {
      // A previous disposable run may have exited without cleanup. Stop its
      // cluster before replacing the state directory.
      stopCluster();
    }
    fs.rmSync(rootDir, { recursive: true, force: true });
  }
  ensurePrivateDir(rootDir);
  ensurePrivateDir(socketDir);

  try {
    const initialized = fs.existsSync(path.join(dataDir, "PG_VERSION"));
    if (!initialized) {
      if (fs.existsSync(dataDir) && fs.readdirSync(dataDir).length > 0) {
        throw new Error(
          `local ${profile} PostgreSQL data directory is not initialized but is not empty: ${dataDir}; remove it and retry`,
        );
      }
      ensurePrivateDir(dataDir);
      runChecked(
        initdb,
        [
          "-D",
          dataDir,
          "-U",
          "postgres",
          "--auth-local=trust",
          "--auth-host=scram-sha-256",
          "--encoding=UTF8",
          "--no-locale",
        ],
        baseEnv,
        `local ${profile} PostgreSQL initdb`,
      );
    }
    ensurePrivateDir(dataDir);

    const running = isClusterRunning(pgCtl, dataDir, baseEnv);
    if (running) {
      const activePort = readPostmasterPort(dataDir);
      if (activePort !== null && activePort !== options.port) {
        throw new Error(
          `local ${profile} PostgreSQL at ${rootDir} is already running on port ${activePort}; ` +
            `stop it or use port ${activePort}`,
        );
      }
    } else {
      if (await portInUse(options.port)) {
        const action =
          profile === "e2e"
            ? "stop the process holding it or set E2E_POSTGRES_PORT to a free port."
            : "stop the process holding it.";
        throw new Error(
          `local ${profile} PostgreSQL port ${options.port} is already in use; ${action}`,
        );
      }
      fs.rmSync(socketDir, { recursive: true, force: true });
      ensurePrivateDir(socketDir);
      try {
        runChecked(
          pgCtl,
          [
            "-D",
            dataDir,
            "-l",
            logPath,
            "-o",
            `-p ${options.port} -h 127.0.0.1 -k ${socketDir} -c unix_socket_permissions=0700`,
            "-w",
            "-t",
            "60",
            "start",
          ],
          baseEnv,
          `local ${profile} PostgreSQL start`,
        );
      } catch (error) {
        let logTail = "";
        try {
          logTail = fs.readFileSync(logPath, "utf8").trim().split("\n").slice(-12).join("\n");
        } catch {
          logTail = "";
        }
        const detail = logTail ? `\nPostgreSQL log (${logPath}):\n${logTail}` : "";
        throw new Error(`${error instanceof Error ? error.message : String(error)}${detail}`);
      }
      startedByUs = true;
    }
    waitReady(pgIsReady, options.port, baseEnv, profile);

    runChecked(
      "python3",
      [
        path.join(submoduleDir, "scripts", "lib", "compose_state.py"),
        "emit-initdb",
        projectRoot,
        submoduleDir,
        rolesFile,
      ],
      baseEnv,
      `local ${profile} initdb role render`,
    );
    fs.chmodSync(rolesFile, 0o600);
    roleRows = parseRolesFile(rolesFile);
    /** @type {Record<string, string>} */
    const passwords = {};
    for (const row of roleRows) {
      if (row.passwordEnv in passwords) continue;
      passwords[row.passwordEnv] =
        profile === "e2e"
          ? crypto.randomBytes(18).toString("hex")
          : deterministicDevPassword(projectRoot, row.passwordEnv);
    }
    try {
      runChecked(
        "bash",
        [path.join(submoduleDir, "docker", "initdb", "01-provision.sh")],
        cleanPostgresEnv(binDir, {
          ...passwords,
          INITDB_ROLES_FILE: rolesFile,
          PGHOST: socketDir,
          PGPORT: String(options.port),
          PGUSER: "postgres",
          PGDATABASE: "postgres",
        }),
        `local ${profile} PostgreSQL role provisioning`,
      );
    } finally {
      fs.rmSync(rolesFile, { force: true });
    }

    /** @type {Record<string, LocalPostgresRole>} */
    const roles = {};
    for (const row of roleRows) {
      roles[row.database] = {
        role: row.role,
        database: row.database,
        passwordEnv: row.passwordEnv,
        password: passwords[row.passwordEnv],
      };
    }

    return {
      profile,
      rootDir,
      dataDir,
      socketDir,
      port: options.port,
      binDir,
      roles,
      adminConnection: {
        host: socketDir,
        port: options.port,
        user: "postgres",
        database: "postgres",
      },
      dsn(service) {
        const role = roles[service];
        if (!role) {
          throw new Error(
            `the active Compose selection does not provision a database role for '${service}'`,
          );
        }
        return (
          `postgres://${encodeURIComponent(role.role)}:${encodeURIComponent(role.password)}` +
          `@127.0.0.1:${options.port}/${encodeURIComponent(role.database)}?sslmode=disable`
        );
      },
      stop,
    };
  } catch (error) {
    stop({ cleanup: profile === "e2e" });
    throw error;
  }
}
