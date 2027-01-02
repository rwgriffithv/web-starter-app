// Disposable PostgreSQL database provisioning for the E2E stack. Creates one
// fresh logical database per service/run in the local rootless cluster and
// drops stale e2e_* databases from earlier runs. Roles are provisioned by the
// shared web-deploy-env/docker/initdb owner, never by this helper.
import pg from "pg";

const { Client } = pg;

function quoteIdent(identifier) {
  if (!/^[a-z_][a-z0-9_]*$/.test(identifier)) {
    throw new Error(`unsafe PostgreSQL identifier: ${identifier}`);
  }
  return `"${identifier}"`;
}

function serviceUrl(host, port, database, role) {
  return (
    `postgres://${encodeURIComponent(role.role)}:${encodeURIComponent(role.password)}` +
    `@${host}:${port}/${encodeURIComponent(database)}?sslmode=disable`
  );
}

/**
 * Creates fresh e2e_* databases owned by the provisioned service roles.
 * @param {{
 *   adminConnection: { host: string, port: number, user: string, database: string },
 *   host?: string,
 *   port: number,
 *   roles: Record<string, { role: string, database: string, password: string }>,
 * }} options
 * @returns {Promise<Record<string, string>>}
 */
export async function provisionE2EDatabases(options) {
  const { adminConnection, port, roles } = options;
  const host = options.host ?? "127.0.0.1";
  const token = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
  const services = ["app", "auth", "media", "message"];

  const client = new Client({ ...adminConnection, connectionTimeoutMillis: 10_000 });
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
      const role = roles[service];
      if (!role) {
        throw new Error(
          `the active Compose selection does not provision a database role for '${service}'`,
        );
      }
      if (role.role !== `${service}_app`) {
        throw new Error(
          `expected the local ${service} role to be ${service}_app, got ${role.role}`,
        );
      }
      const database = `e2e_${service}_${token}`;
      await client.query(`CREATE DATABASE ${quoteIdent(database)} OWNER ${quoteIdent(role.role)}`);
      result[`E2E_${service.toUpperCase()}_DATABASE_URL`] = serviceUrl(host, port, database, role);
    }
    return result;
  } finally {
    await client.end();
  }
}
