import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // The deploy builds into a side folder (NEXT_DIST_DIR=.next-build) and swaps
  // it in only once the build succeeds, so a failed build never breaks the
  // running app. Everything else uses the default .next.
  distDir: process.env.NEXT_DIST_DIR || ".next",
  async redirects() {
    return [
      // Shift Rotation is day-wise now: the old pattern-rotation master's pages open the grid.
      { source: "/hr-shift-rotations", destination: "/hr/shifts/roster", permanent: false },
      { source: "/hr-shift-rotations/:path*", destination: "/hr/shifts/roster", permanent: false },
    ];
  },
};

export default nextConfig;
