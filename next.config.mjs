/** @type {import('next').NextConfig} */
const nextConfig = {
  output: "standalone",
  serverExternalPackages: ["better-sqlite3"],
  images: {
    unoptimized: true,
  },
  async rewrites() {
    // Development-only: in Docker, Caddy routes /media/* straight to the
    // media service, so the webapp must not proxy it in production.
    if (process.env.NODE_ENV !== "development") return [];
    const media = process.env.MEDIA_SERVICE_URL;
    if (!media) return [];
    return [{ source: "/media/:path*", destination: `${media}/media/:path*` }];
  },
};

export default nextConfig;
