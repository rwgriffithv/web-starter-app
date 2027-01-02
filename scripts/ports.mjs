// Shared loopback port checks for the dev and E2E runners. A stale listener
// must produce a clear message before any child process starts, not a raw
// bind error buried in service output.
import net from "node:net";
import { LOCAL_DEV_PORTS } from "./dev-defaults.mjs";

const E2E_PORT_SETTINGS = [
  { envName: "E2E_PORT", fallback: "3100" },
  { envName: "E2E_SERVER_PORT", fallback: "3187" },
  { envName: "E2E_MEDIA_PORT", fallback: "3181" },
  { envName: "E2E_AUTH_PORT", fallback: "3182" },
  { envName: "E2E_SPEECH_PORT", fallback: "3183" },
  { envName: "E2E_MESSAGE_PORT", fallback: "3184" },
  { envName: "E2E_SMTP_PORT", fallback: "3185" },
  { envName: "E2E_SMTP_HTTP_PORT", fallback: "3186" },
  { envName: "E2E_POSTGRES_PORT", fallback: "55433" },
];

const LOCAL_DEV_PORT_VALUES = new Set(Object.values(LOCAL_DEV_PORTS));
const RESERVED_SYSTEM_PORTS = new Set([5432]);

function connectOnce(host, port) {
  return new Promise((resolve) => {
    const socket = net.connect({ host, port });
    let settled = false;
    const finish = (inUse) => {
      if (settled) return;
      settled = true;
      socket.destroy();
      resolve(inUse);
    };
    socket.setTimeout(250, () => finish(false));
    socket.once("connect", () => finish(true));
    socket.once("error", () => finish(false));
  });
}

/** True when either loopback family accepts a connection on the port. */
export async function portInUse(port) {
  const [ipv4, ipv6] = await Promise.all([
    connectOnce("127.0.0.1", port),
    connectOnce("::1", port),
  ]);
  return ipv4 || ipv6;
}

/**
 * Resolve and validate the nine disposable E2E ports. Empty values are unset.
 * Refuse invalid ports, developer defaults, PostgreSQL's default port, and
 * duplicate ports before any process starts.
 */
export function resolveE2EPorts(env = process.env) {
  const resolved = {};
  const seen = new Map();
  for (const setting of E2E_PORT_SETTINGS) {
    const rawValue = env[setting.envName];
    const raw =
      typeof rawValue === "string" && rawValue.trim() !== "" ? rawValue : setting.fallback;
    const text = String(raw).trim();
    const port = Number(text);
    if (!/^\d+$/.test(text) || !Number.isInteger(port) || port < 1 || port > 65535) {
      throw new Error(`${setting.envName} must be a port between 1 and 65535 (got "${raw}").`);
    }
    if (LOCAL_DEV_PORT_VALUES.has(port)) {
      throw new Error(
        `${setting.envName}=${port} collides with a developer default port; ` +
          "choose a non-default port.",
      );
    }
    if (RESERVED_SYSTEM_PORTS.has(port)) {
      throw new Error(
        `${setting.envName}=${port} uses a reserved system port; choose a non-default port.`,
      );
    }
    const duplicate = seen.get(port);
    if (duplicate) {
      throw new Error(`${setting.envName} and ${duplicate} cannot use the same port ${port}.`);
    }
    seen.set(port, setting.envName);
    resolved[setting.envName] = String(port);
  }
  return resolved;
}

/**
 * Return the checks whose ports are busy. Each check is
 * `{ label, port, envName? }`; invalid ports are ignored.
 */
export async function findBusyPorts(checks) {
  const busy = [];
  for (const check of checks) {
    const port = Number(check.port);
    if (!Number.isInteger(port) || port <= 0) continue;
    if (await portInUse(port)) busy.push(check);
  }
  return busy;
}

/**
 * Log every busy port and exit. Used by `scripts/local-stack.mjs` for the dev
 * profile, where a clear preflight is preferable to a rejected top-level await.
 */
export async function assertPortsFree(checks) {
  const busy = await findBusyPorts(checks);
  if (busy.length === 0) return;
  for (const { label, port, envName } of busy) {
    const variable =
      envName ?? (label === "app" ? "APP_SERVER_PORT" : `${label.toUpperCase()}_PORT`);
    console.error(
      `[dev] ${label} port ${port} is already in use. Stop the process holding it, ` +
        `or set ${variable} to a free port.`,
    );
  }
  process.exit(1);
}
