/**
 * `/rpc` on Vercel: the site's Solana RPC (`src/rpc.ts`). It passes a request on to
 * `SOLANA_RPC_URL`, a server-side variable that may carry a provider's key, and never sends
 * the browser's headers upstream. Without the variable it uses the public mainnet endpoint,
 * which answers a server but limits how often.
 *
 * Only the methods the app, the SDK and close-all call are passed on, so the endpoint is no
 * general relay for someone else's traffic on the team's RPC plan. The one costly scan,
 * `getProgramAccounts`, passes only as the SDK sends it: Kamino's lending program, narrowed to
 * one owner (`findKaminoObligations`).
 */
const UPSTREAM = process.env.SOLANA_RPC_URL || "https://api.mainnet-beta.solana.com";

const METHODS = new Set([
  "getAccountInfo",
  "getBalance",
  "getBlockHeight",
  "getLatestBlockhash",
  "getMinimumBalanceForRentExemption",
  "getMultipleAccounts",
  "getProgramAccounts",
  "getRecentPrioritizationFees",
  "getSignatureStatuses",
  "getSignaturesForAddress",
  "getSlot",
  "getTokenAccountsByOwner",
  "getTransaction",
  "sendTransaction",
  "simulateTransaction",
]);

const KAMINO_LENDING = "KLend2g3cP87fffoy8q1mQqGKjrxjC8boSyAYavgmjD";
/** Where a Kamino obligation keeps its owner: the SDK's filter. */
const OWNER_AT = 64;

const MAX_BYTES = 256 * 1024;
const MAX_BATCH = 20;

const refuse = (status, message) =>
  Response.json({ jsonrpc: "2.0", id: null, error: { code: -32600, message } }, { status });

export async function POST(request) {
  if (Number(request.headers.get("content-length")) > MAX_BYTES) {
    return refuse(413, "Request too large");
  }
  const body = await request.text();
  if (new TextEncoder().encode(body).length > MAX_BYTES) return refuse(413, "Request too large");
  let calls;
  try {
    calls = JSON.parse(body);
  } catch {
    return refuse(400, "Invalid JSON");
  }
  const list = Array.isArray(calls) ? calls : [calls];
  if (list.length === 0 || list.length > MAX_BATCH) return refuse(400, "Bad batch size");
  if (!list.every(allowed)) {
    return refuse(403, "Method not allowed here");
  }
  let upstream;
  try {
    // What was checked is what goes on: the parsed calls, not the text, which another parser
    // could read otherwise (a key given twice, for one).
    upstream = await fetch(UPSTREAM, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(calls),
    });
  } catch {
    // The error's text may hold the upstream's URL, and with it the key: none of it is passed on.
    return refuse(502, "Upstream unavailable");
  }
  return new Response(upstream.body, {
    status: upstream.status,
    headers: {
      "content-type": upstream.headers.get("content-type") ?? "application/json",
      "cache-control": "no-store",
    },
  });
}

function allowed(call) {
  if (!call || typeof call !== "object" || !METHODS.has(call.method)) return false;
  if (call.method !== "getProgramAccounts") return true;
  const [program, config] = Array.isArray(call.params) ? call.params : [];
  const filters = Array.isArray(config?.filters) ? config.filters : [];
  return program === KAMINO_LENDING && filters.some(namesOneOwner);
}

/** A filter on the obligation's owner that names one address, as base58. */
function namesOneOwner(filter) {
  const memcmp = filter?.memcmp;
  return (
    memcmp?.offset === OWNER_AT &&
    (memcmp.encoding === undefined || memcmp.encoding === "base58") &&
    typeof memcmp.bytes === "string" &&
    /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(memcmp.bytes)
  );
}

export function GET() {
  return new Response("POST JSON-RPC here.\n", { status: 405, headers: { allow: "POST" } });
}
