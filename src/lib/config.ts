export const SITE_DESCRIPTION = "A production-ready Next.js starter with dashboard";

// Safe at build time: reads only APP_NAME, never secrets. Session tokens are
// issued by the auth service, so the webapp holds no signing secret.
export function defaultSiteName(): string {
  return process.env.APP_NAME || "WebStarter";
}

let _config: {
  siteName: string;
  siteDescription: string;
} | null = null;

export function getConfig() {
  if (!_config) {
    _config = {
      siteName: defaultSiteName(),
      siteDescription: SITE_DESCRIPTION,
    };
  }
  return _config;
}
