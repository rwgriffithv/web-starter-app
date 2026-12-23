// Shared .env parser for Node entry points (the dev runner and Playwright).
// Keep the grammar in sync with web-deploy-env/scripts/lib/env.sh
// (parse_env_line): trim, accept an optional `export`, parse a fully quoted
// value up to its closing quote, and strip an inline ` #` comment only from
// unquoted values.
import fs from "node:fs";

/** @typedef {Record<string, string>} EnvRecord */

/**
 * Parse one env file into a plain object. Missing files and malformed lines
 * are ignored; empty values are preserved here so callers can distinguish
 * "unset" from "explicitly empty".
 * @param {string} file
 * @returns {EnvRecord}
 */
export function parseEnvFile(file) {
  /** @type {EnvRecord} */
  const env = {};
  if (!fs.existsSync(file)) return env;
  for (const raw of fs.readFileSync(file, "utf8").split("\n")) {
    let line = raw.replace(/\r$/, "");
    if (!line.trim() || line.trimStart().startsWith("#")) continue;
    line = line.replace(/^\s+/, "");
    line = line.replace(/^export\s+/, "");
    const match = line.match(/^([A-Za-z_][A-Za-z0-9_]*)=(.*)$/);
    if (!match) continue;
    const key = match[1];
    if (!key) continue;
    let value = (match[2] ?? "").replace(/^\s+/, "");
    if (value.startsWith('"')) {
      const end = value.indexOf('"', 1);
      value = end === -1 ? value.slice(1) : value.slice(1, end);
    } else if (value.startsWith("'")) {
      const end = value.indexOf("'", 1);
      value = end === -1 ? value.slice(1) : value.slice(1, end);
    } else {
      // A `#` starting the unquoted value, or after whitespace, is a comment.
      // `KEY= # note` therefore parses as an empty value (unset).
      if (value.startsWith("#")) {
        value = "";
      } else {
        value = value.replace(/\s+#.*$/, "").replace(/\s+$/, "");
      }
    }
    env[key] = value;
  }
  return env;
}

/**
 * Drop empty values: the env standards treat an empty assignment as unset.
 * @param {Record<string, string | undefined>} env
 * @returns {EnvRecord}
 */
export function withoutEmpty(env) {
  /** @type {EnvRecord} */
  const result = {};
  for (const [key, value] of Object.entries(env)) {
    if (value !== undefined && value !== "") result[key] = value;
  }
  return result;
}

/**
 * Return a shallow copy of an env object with one key removed. Used by dev,
 * E2E, and seed runners so server-only secrets reach only the intended child.
 * @param {Record<string, string | undefined>} env
 * @param {string} key
 * @returns {EnvRecord}
 */
export function stripEnvKey(env, key) {
  const result = {};
  for (const [name, value] of Object.entries(env)) {
    if (name === key || value === undefined) continue;
    result[name] = value;
  }
  return result;
}

/**
 * Merge env files in order, then the process environment (the shell wins),
 * on top of optional defaults. Empty values never override anything.
 * @param {string[]} files
 * @param {EnvRecord} [defaults]
 * @param {Record<string, string | undefined>} [env]
 * @returns {EnvRecord}
 */
export function loadEnv(files, defaults = {}, env = process.env) {
  return {
    ...withoutEmpty(defaults),
    ...Object.assign({}, ...files.map((file) => withoutEmpty(parseEnvFile(file)))),
    ...withoutEmpty(env),
  };
}
