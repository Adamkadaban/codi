import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  output: "standalone",
  poweredByHeader: false,
  serverExternalPackages: ["playwright-core", "@hyzyla/pdfium", "sharp"],
  /** Stops `next dev` from writing instructions for coding agents into the repository. */
  agentRules: false,
  experimental: {
    agentUpgrade: false,
    /** Recorded in the output, where the default (this machine's CPU count) would make builds differ. */
    cpus: 4,
    /** Next.js otherwise cuts uploads off at 10 MB; the gateway enforces the same limit. */
    proxyClientMaxBodySize: "130mb",
  },
  /** A fixed ID keeps builds reproducible; assets are content-hashed regardless. */
  generateBuildId: () => "codi",
};

export default nextConfig;
