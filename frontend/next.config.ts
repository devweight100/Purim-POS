import type { NextConfig } from "next";
import path from "path";

/** Version of the code this frontend is built from (same logic as backend/scripts/version-info.js). */
function buildInfo() {
  const builtAt = new Date().toISOString();
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const mod = require(path.join(process.cwd(), "..", "backend", "scripts", "version-info.js"));
    return { ...mod.getSourceVersion(path.join(process.cwd(), "..")), builtAt };
  } catch {
    return { source: "unknown", commit: null, label: "unknown", modified: false, builtAt };
  }
}

const nextConfig: NextConfig = {
  env: {
    NEXT_PUBLIC_BUILD_INFO: JSON.stringify(buildInfo()),
  },
  // Ad uploads go /api/customer-display/media -> rewrite -> backend (default cap 100 MB, CUSTOMER_DISPLAY_MAX_UPLOAD_BYTES).
  // proxy.ts runs for /api/*, and Next buffers proxied request bodies up to this limit (default 10 MB) and silently
  // truncates the rest, so it must stay above the backend cap. Raise both together.
  experimental: { proxyClientMaxBodySize: '110mb' },
  distDir: process.env.PURIM_BUILD_DIR || '.next',
  // Business calculations shared with the backend live in ../shared (imported as @shared/*, see
  // tsconfig.json). The repo root is the project root so Turbopack compiles those files too.
  turbopack: { root: path.join(__dirname, '..') },
  outputFileTracingRoot: path.join(__dirname, '..'),
  // Allow LAN access from local network devices (e.g. 192.168.1.131, phones, tablets)
  allowedDevOrigins: [
    "localhost",
    "localhost:3000",
    "127.0.0.1",
    "127.0.0.1:3000",
    "192.168.1.*",
    "192.168.1.131",
    "*.local",
    "*.trycloudflare.com",
    "trycloudflare.com",
  ],
  // Screens that were removed: old bookmarks, desktop-app menus and browser history land on the
  // screen that replaces them instead of a 404 (query string is kept by Next).
  async redirects() {
    return [
      { source: "/pos-neo", destination: "/pos", permanent: false },
      { source: "/pos-neo/:path*", destination: "/pos", permanent: false },
      // แผงควบคุมเครื่องแม่: the store monitor shows the same terminals and sales (old desktop-app menu item)
      { source: "/master-control", destination: "/monitor", permanent: false },
    ];
  },
  async rewrites() {
    // Backend address (read at build time). Override only for tests that run the backend on another port.
    const api = process.env.API_INTERNAL_URL || "http://127.0.0.1:3001";
    return [
      {
        source: "/api/:path*",
        destination: `${api}/api/:path*`,
      },
      {
        source: "/uploads/:path*",
        destination: `${api}/uploads/:path*`,
      },
    ];
  },
};

export default nextConfig;
