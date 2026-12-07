export type EnvRecord = Record<string, string>;

export function parseEnvFile(file: string): EnvRecord;
export function withoutEmpty(env: Record<string, string | undefined>): EnvRecord;
export function loadEnv(
  files: string[],
  defaults?: EnvRecord,
  env?: Record<string, string | undefined>,
): EnvRecord;
