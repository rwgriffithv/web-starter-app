// Disposable PostgreSQL database provisioning for the E2E stack. Creates one
// fresh logical database per service/run using an admin DSN, and drops stale
// e2e_* databases from earlier runs. Roles are provisioned by the shared
// web-deploy-env/docker/initdb owner, never by this helper.
import pg from "pg";

const { Client } = pg;

function parseServiceUrl(raw) {
  if (raw) {
    const parsed = new URL(raw);
    return {
      username: decodeURIComponent(parsed.username),
      password: decodeURIComponent(parsed.password),
    };
  }
  return null;
}

function quoteIdent(identifier) {
  if (!/^[a-z_][a-z0-9_]*$/.test(identifier)) {
    throw new Error(`unsafe PostgreSQL identifier: ${identifier}`);
  }
  return `"${identifier}"`;
}

function serviceUrl(adminUrl, database, credentials) {
  const url = new URL(adminUrl);
  url.pathname = `/${database}`;
  if (credentials) {
    url.username = credentials.username;
    url.password = credentials.password;
  }
  return url.toString();
}

/**
 * Creates fresh e2e_* databases owned by the configured service roles.
 * @param {NodeJS.ProcessEnv} env
 * @returns {Promise<Record<string, string>>}
 */
export async function provisionE2EDatabases(env) {
  const adminUrl = env.E2E_ADMIN_DATABASE_URL?.trim();
  if (!adminUrl) {
    throw new Error(
      "E2E_ADMIN_DATABASE_URL is required; point it at a PostgreSQL admin connection with the shared initdb roles provisioned",
    );
  }
  const admin = new URL(adminUrl);
  const adminHost = admin.hostname;
  const adminPort = admin.port || "5432";
  const token = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
  const services = [
    { key: "app", role: "app_app", defaultPassword: "app_app" },
    { key: "auth", role: "auth_app", defaultPassword: "auth_app" },
    { key: "media", role: "media_app", defaultPassword: "media_app" },
    { key: "message", role: "message_app", defaultPassword: "message_app" },
  ];

  const client = new Client({ connectionString: adminUrl });
  await client.connect();
  try {
    const stale = await client.query(
      "SELECT datname FROM pg_database WHERE datname LIKE 'e2e_%' AND datistemplate = false",
    );
    for (const row of stale.rows) {
      if (/^e2e_[a-z0-9_]+$/.test(row.datname)) {
        await client.query(`DROP DATABASE IF EXISTS ${quoteIdent(row.datname)} WITH (FORCE)`);
      }
    }

    const result = {};
    for (const service of services) {
      const source = parseServiceUrl(env[`${service.key.toUpperCase()}_DATABASE_URL`]);
      const credentials = source ?? {
        username: service.role,
        password: service.defaultPassword,
      };
      if (credentials.username !== service.role) {
        throw new Error(
          `${service.key.toUpperCase()}_DATABASE_URL must use the ${service.role} role`,
        );
      }
      const database = `e2e_${service.key}_${token}`;
      await client.query(
        `CREATE DATABASE ${quoteIdent(database)} OWNER ${quoteIdent(service.role)}`,
      );
      const base = new URL(adminUrl);
      base.hostname = adminHost;
      base.port = adminPort;
      result[`E2E_${service.key.toUpperCase()}_DATABASE_URL`] = serviceUrl(
        base.toString(),
        database,
        credentials,
      );
    }
    return result;
  } finally {
    await client.end();
  }
}
