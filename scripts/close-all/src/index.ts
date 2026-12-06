/**
 * What other packages use of close-all: the site runs the same run from its page (ADR 0013,
 * Refinements, "the site's run"). This is the contract between the two parts; the rest of
 * `src/` changes with the CLI, and a change here is reviewed by the site's side first.
 *
 * - {@link Chain}: the chain as the run reads and simulates it, over any Solana RPC.
 * - {@link closeAll}: the run, with {@link EXIT}'s codes, the owner as a {@link Signer} and the
 *   page as its {@link RunIo}.
 * - {@link describe}: an error the run throws, in words.
 * - {@link freshIndexPrice} and {@link reductionLimit}: the price a reduction is limited by,
 *   which the site also shows before an order.
 */

export type { BboView } from "@ballast/sdk";
export { Chain, type SolanaRpc } from "./chain.js";
export { describe } from "./format.js";
export { freshIndexPrice } from "./hawkeye.js";
export { type Phase, reductionLimit } from "./plan.js";
export { closeAll, EXIT, type Outcome, type RunIo, type RunOptions } from "./run.js";
export type { Signer } from "./signer.js";
