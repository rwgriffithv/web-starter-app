/** @type {import('next').NextConfig} */
const nextConfig = {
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
