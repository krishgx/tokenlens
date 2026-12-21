import type { NextConfig } from "next";

const config: NextConfig = {
  // Workspace package ships TypeScript source — required for Vercel/Next bundling
  transpilePackages: ['@tokenlens/shared'],
  serverExternalPackages: ['kysely', '@better-auth/kysely-adapter', 'better-auth'],
  // The dev-tools badge sits on top of the sidebar's account row.
  devIndicators: false,
};

export default config;
