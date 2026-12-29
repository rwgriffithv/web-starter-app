export type EnvRecord = Record<string, string>;

export function parseEnvFile(file: string): EnvRecord;
export function withoutEmpty(env: Record<string, string | undefined>): EnvRecord;
export function stripEnvKey(env: Record<string, string | undefined>, key: string): EnvRecord;
export function loadEnv(
  files: string[],
  defaults?: EnvRecord,
  env?: Record<string, string | undefined>,
): EnvRecord;
export function buildScopedEnv(options?: {
  env?: Record<string, string | undefined>;
  files?: string[];
  defaults?: EnvRecord;
  shellKeys?: string[];
  shellPrefixes?: string[];
  exclude?: string[];
  explicit?: EnvRecord;
}): EnvRecord;
