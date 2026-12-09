import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  output: process.env.VERCEL ? undefined : "standalone",
  images: {
    formats: ["image/avif", "image/webp"],
    remotePatterns: [
      { protocol: "https", hostname: "res.cloudinary.com" },
      { protocol: "https", hostname: "lh3.googleusercontent.com" },
      { protocol: "https", hostname: "pngimg.com" },
    ],
  },
  async headers() {
    return [
      {
        source: "/(.*)",
        headers: [
          {
            key: "X-Content-Type-Options",
            value: "nosniff",
          },
          {
            key: "X-Frame-Options",
            value: "DENY",
          },
          {
            key: "Referrer-Policy",
            value: "strict-origin-when-cross-origin",
          },
          {
            key: "Strict-Transport-Security",
            value: "max-age=31536000; includeSubDomains",
          },
        ],
      },
      {
        source: "/admin/:path*",
        headers: [
          {
            key: "X-Robots-Tag",
            value: "noindex, nofollow",
          },
        ],
      },
      {
        source: "/order/:path*",
        headers: [
          {
            key: "X-Robots-Tag",
            value: "noindex, nofollow",
          },
        ],
      },
    ];
  },
  async rewrites() {
    const configuredApiOrigin = process.env.INTERNAL_API_ORIGIN?.trim();
    const apiOrigin = (configuredApiOrigin || "http://127.0.0.1:4000").replace(
      /\/+$/,
      "",
    );
    const pointsAtLoopback = /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/i.test(
      apiOrigin,
    );

    // Next bakes this rewrite into the build output. On Render, loopback points
    // at the web container itself (where the Express API is not running), so
    // fail the build with the real fix instead of shipping ECONNREFUSED 502s.
    if (process.env.RENDER === "true" && pointsAtLoopback) {
      throw new Error(
        `[next.config] INTERNAL_API_ORIGIN is ${apiOrigin}, which is unreachable on Render. ` +
          "Set it to the API service's internal URL (API service > Connect > Internal), " +
          "for example http://salt-ember-api:10000, then redeploy.",
      );
    }

    return [
      {
        source: "/api/:path*",
        destination: `${apiOrigin}/api/:path*`,
      },
    ];
  },
};

export default nextConfig;
