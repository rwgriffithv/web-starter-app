/** @type {import('next').NextConfig} */
const nextConfig = {
  // E2E runs an isolated Next build so it never shares .next/dev/lock or the
  // compile cache with a developer server. The runner cleans this directory.
  ...(process.env.E2E === "1" ? { distDir: ".cache/e2e/next" } : {}),
  output: "standalone",
  serverExternalPackages: ["better-sqlite3"],
  images: {
    unoptimized: true,
  },
  async headers() {
    // Every route handler runs at request time and most return user-specific
    // data. Keep browsers and the edge from retaining an auth probe or admin
    // response after the session or role changes.
    return [
      {
        source: "/api/:path*",
        headers: [{ key: "Cache-Control", value: "no-store" }],
      },
    ];
  },
  async rewrites() {
    // Development-only: in Docker, Caddy routes /media/* straight to the
    // media service, so the app must not proxy it in production.
    if (process.env.NODE_ENV !== "development") return [];
    const media = process.env.MEDIA_SERVICE_URL;
    if (!media) return [];
    return [{ source: "/media/:path*", destination: `${media}/media/:path*` }];
  },
};

export default nextConfig;
