import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  transpilePackages: ["@pcc/ui", "@pcc/db", "@pcc/types"],
  async headers() {
    return [
      {
        // The SW script must never be served stale, or updates to it can't roll out.
        source: "/sw.js",
        headers: [
          { key: "Cache-Control", value: "no-cache, no-store, must-revalidate" },
          { key: "Service-Worker-Allowed", value: "/" },
        ],
      },
    ];
  },
};

export default nextConfig;
