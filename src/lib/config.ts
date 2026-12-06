function requireEnv(name: string): string {
  const value = process.env[name];
  if (!value) {
    throw new Error(
      `[config] ${name} is required but not set. ` +
      `Set ${name} in your environment or .env file.`,
    );
  }
  return value;
}

export const SITE_DESCRIPTION = "A production-ready Next.js starter with dashboard";

// Safe at build time: reads only APP_NAME, never the required secrets.
export function defaultSiteName(): string {
  return process.env.APP_NAME || "WebStarter";
}

let _config: {
  siteName: string;
  siteDescription: string;
  sessionSecret: string;
} | null = null;

export function getConfig() {
  if (!_config) {
    _config = {
      siteName: defaultSiteName(),
      siteDescription: SITE_DESCRIPTION,
      sessionSecret: requireEnv("SESSION_SECRET"),
    };
  }
  return _config;
}
