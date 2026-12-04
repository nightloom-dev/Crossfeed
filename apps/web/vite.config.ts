import react from "@vitejs/plugin-react";
import { defineConfig, type ProxyOptions } from "vite";

/**
 * Workspace packages are read from their TypeScript sources (the `source` export
 * condition, as in `tsconfig.base.json`), so the app never needs them built.
 */
const conditions = ["source", "module", "browser", "development|production"];

/**
 * The app reads the chain through `/rpc` on its own origin (`src/check.ts`). Here the dev
 * and preview servers pass it to the public mainnet RPC, which refuses a request that names
 * a browser origin (HTTP 403) and limits how often it answers: good for development, not for
 * a deployment, which routes `/rpc` to its own RPC and keeps that RPC's key on the server.
 */
const proxy: Record<string, ProxyOptions> = {
  "/rpc": {
    // biome-ignore lint/complexity/useLiteralKeys: noPropertyAccessFromIndexSignature needs brackets.
    target: process.env["BALLAST_DEV_RPC"] ?? "https://api.mainnet-beta.solana.com",
    changeOrigin: true,
    rewrite: () => "/",
    configure: (server) => {
      server.on("proxyReq", (request) => request.removeHeader("origin"));
    },
  },
};

export default defineConfig({
  plugins: [react()],
  resolve: { conditions },
  build: { target: "es2023" },
  server: { proxy },
  preview: { proxy },
});
