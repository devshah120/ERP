import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // The deploy builds into a side folder (NEXT_DIST_DIR=.next-build) and swaps
  // it in only once the build succeeds, so a failed build never breaks the
  // running app. Everything else uses the default .next.
  distDir: process.env.NEXT_DIST_DIR || ".next",
};

export default nextConfig;
