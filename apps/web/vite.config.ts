import react from "@vitejs/plugin-react";
import { defineConfig, loadEnv, type Plugin, type ProxyOptions } from "vite";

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

/** Phoenix's API, which the app asks for the markets (`PHOENIX_API_URL` of the SDK). */
const PHOENIX_API = "https://perp-api.phoenix.trade";
/** The public APIs the app reads today's rates from (`src/rates.ts`): Jupiter's and Kamino's. */
const RATE_APIS = ["https://perps-api.jup.ag", "https://api.kamino.finance"];

/**
 * The built page's content security policy (`ballast-plan.md`, 8.6; threat T-70): scripts,
 * styles and fonts only from the site itself, WebAssembly for the decision rule, requests
 * only to the site (its `/rpc`), to Phoenix's API, to the two APIs that give today's rates and
 * to `rpc`, the RPC the build names, if any. A wallet's icon is a `data:` image. The development server is left without it: it
 * styles the page with inline `<style>`.
 *
 * A `<meta>` cannot say who may frame the page: the host sends `frame-ancestors 'none'`.
 */
function contentSecurityPolicy(rpc: string | undefined): Plugin {
  const policy = [
    "default-src 'none'",
    "script-src 'self' 'wasm-unsafe-eval'",
    "style-src 'self'",
    "img-src 'self' data:",
    "font-src 'self'",
    `connect-src ${["'self'", PHOENIX_API, ...RATE_APIS, ...(rpc === undefined ? [] : [new URL(rpc).origin])].join(" ")}`,
    "base-uri 'none'",
    "form-action 'none'",
  ].join("; ");
  return {
    name: "ballast-content-security-policy",
    apply: "build",
    transformIndexHtml: () => [
      {
        tag: "meta",
        attrs: { "http-equiv": "Content-Security-Policy", content: policy },
        injectTo: "head-prepend",
      },
    ],
  };
}

/** A string literal of the catalog's sources: double quotes, on one line. */
const TEXT = String.raw`"(?:[^"\\]|\\.)*"`;

/**
 * The site speaks English alone (`src/main.tsx`), so it carries no Russian either: the build
 * leaves out what `@ballast/copy` holds in Russian for the prototype and the notifications.
 * That is each message's `ru` text, and in the glossary's rules the Russian words to avoid
 * and the notes, which only the generated glossary page reads. A browser check finds no
 * Cyrillic letter in the scripts the site serves (`e2e/flows.e2e.ts`).
 */
function englishOnly(): Plugin {
  const russianText = new RegExp(String.raw`\bru: ${TEXT},\s*`, "gu");
  const russianWords = /\bru: \[[^\]]*\],?\s*/gu;
  const note = new RegExp(String.raw`\bnote:\s*${TEXT},?\s*`, "gu");
  return {
    name: "ballast-english-only",
    enforce: "pre",
    transform(code, id) {
      const [file = ""] = id.split("?");
      if (/\/packages\/copy\/src\/messages\/[^/]+\.ts$/u.test(file)) {
        return { code: code.replace(russianText, ""), map: null };
      }
      if (file.endsWith("/packages/copy/src/glossary.ts")) {
        return { code: code.replace(russianWords, "").replace(note, ""), map: null };
      }
      return null;
    },
  };
}

export default defineConfig(({ mode }) => ({
  plugins: [
    react(),
    englishOnly(),
    // biome-ignore lint/complexity/useLiteralKeys: noPropertyAccessFromIndexSignature needs brackets.
    contentSecurityPolicy(loadEnv(mode, process.cwd(), "VITE_")["VITE_RPC_URL"]),
  ],
  resolve: { conditions },
  // Every font is a file: one inlined as a `data:` address would need the policy to allow those.
  build: { target: "es2023", assetsInlineLimit: 0 },
  server: { proxy },
  preview: { proxy },
}));
