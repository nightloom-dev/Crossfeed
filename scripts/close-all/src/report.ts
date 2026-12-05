/**
 * What the CLI tells the owner of the account: what each part of close-all has left, and, at
 * the end, what stays and why (ADR 0013, "What stays").
 */
import { kaminoRedeemable, PHOENIX_USDC_MINT } from "@ballast/sdk";
import { INITIALIZED } from "./chain.js";
import { sol, tokens, usdc } from "./format.js";
import type { Reading } from "./reading.js";

const box = (done: boolean, line: string) => `  [${done ? "x" : " "}] ${line}`;

/** The account, part by part: `[x]` where nothing is left, `[ ]` with what is. */
export function describeReading(reading: Reading): string[] {
  const { account, kamino, phoenix } = reading;
  const mode = typeof account.settings.mode === "string" ? account.settings.mode : "unknown";
  const lines = [
    `The Ballast account ${reading.address}, of ${reading.owner}, in slot ${reading.slot}; its autopilot's mode: ${mode}.`,
  ];
  const record = account.withdrawal;
  lines.push(
    box(
      record === null,
      record === null
        ? "the autopilot's withdrawal: none on its way"
        : `the autopilot's withdrawal: ${usdc(record.amount)}, asked in slot ${record.slot}${record.unpaidSince === null ? "" : `; its payout missed in slot ${record.unpaidSince}`}`,
    ),
  );
  if (phoenix === null) {
    lines.push(box(true, "Phoenix: not opened"));
  } else {
    const open = phoenix.markets.filter(
      ({ position }) => position.baseLots !== 0n || position.hasPositionOrOrders,
    );
    lines.push(
      box(
        open.length === 0,
        `positions on Phoenix: ${
          open.length === 0
            ? "none"
            : open
                .map(({ market, position }) =>
                  position.baseLots === 0n
                    ? `asset ${market.assetId}, orders`
                    : `asset ${market.assetId}, ${position.baseLots > 0n ? "long" : "short"} ${position.baseLots < 0n ? -position.baseLots : position.baseLots} base lots`,
                )
                .join("; ")
        }`,
      ),
    );
    const wrapped = reading.tokens
      .filter((held) => held.mint === PHOENIX_USDC_MINT)
      .reduce((sum, held) => sum + held.amount, 0n);
    const { margin, queue } = phoenix;
    lines.push(
      box(
        margin.collateral <= 0n && queue.requests === 0 && wrapped === 0n,
        `margin on Phoenix: ${usdc(margin.collateral)}, ${usdc(margin.withdrawable)} of it withdrawable${
          queue.requests > 0 ? `; ${usdc(queue.amount)} waits in Phoenix's queue` : ""
        }${wrapped > 0n ? `; ${tokens(wrapped, PHOENIX_USDC_MINT)} paid out and not unwrapped` : ""}`,
      ),
    );
  }
  if (kamino === null) {
    lines.push(box(true, "Kamino: not opened"));
  } else if (kamino.obligation === null) {
    lines.push(box(true, "Kamino: klend has closed the obligation"));
  } else {
    const { debt, collateral } = kamino.accounts;
    lines.push(
      box(kamino.debt === 0n, `debt on Kamino: ${tokens(kamino.debt, debt.reserve.liquidityMint)}`),
      box(
        kamino.collateral === 0n,
        `collateral on Kamino: about ${tokens(kaminoRedeemable(collateral.reserve, kamino.collateral), collateral.reserve.liquidityMint)}`,
      ),
    );
  }
  const held = reading.tokens.filter(
    (token) => reading.venueMints.has(token.mint) && token.state === INITIALIZED && !token.native,
  );
  lines.push(
    box(
      held.length === 0,
      `the account's token accounts of the venues' tokens: ${
        held.length === 0
          ? "none"
          : held
              .map((token) => `${tokens(token.amount, token.mint)} in ${token.address}`)
              .join("; ")
      }`,
    ),
    box(
      reading.lamports <= reading.rent,
      `the account's SOL above its rent: ${sol(reading.lamports > reading.rent ? reading.lamports - reading.rent : 0n)}`,
    ),
    `Your wallet: ${sol(reading.wallet.lamports)}${[...reading.wallet.tokens]
      .filter(([, token]) => token.amount !== null && token.amount > 0n)
      .map(([mint, token]) => `, ${tokens(token.amount ?? 0n, mint)}`)
      .join("")}.`,
  );
  return lines;
}

/** What close-all leaves, and why: rent no instruction returns yet, and what it does not move. */
export function leftovers(reading: Reading): string[] {
  const lines = reading.kept.map(
    ({ what, address, lamports }) =>
      `${what} ${address} stays open, holding ${sol(lamports)} of rent: no instruction closes it yet`,
  );
  const { kamino, phoenix } = reading;
  if (kamino?.obligation !== null && kamino !== null) {
    lines.push(
      `the obligation ${kamino.accounts.obligation} stays open, holding nothing; klend keeps its rent`,
    );
  }
  if (phoenix !== null && phoenix.margin.withdrawable > 0n) {
    lines.push(
      `${usdc(phoenix.margin.withdrawable)} of margin stays on Phoenix: no more than the fee of its queue, it leaves only when Phoenix pays a withdrawal at once. Run again later to try`,
    );
  } else if (phoenix !== null && phoenix.margin.collateral > 0n) {
    lines.push(
      `Phoenix reports ${usdc(phoenix.margin.collateral)} of collateral, none of it withdrawable`,
    );
  }
  if (phoenix !== null && phoenix.queue.requests > 0) {
    // Only a request the crank cannot pay is left at the end: one it can pay is waited for.
    lines.push(
      `Phoenix's queue still holds your request of ${usdc(phoenix.queue.amount)}: with the queue's fee of ${usdc(phoenix.queue.enqueueingFee)} it is more than the margin of ${usdc(phoenix.margin.collateral)}, so the crank cannot pay it, and Phoenix may drop it`,
    );
  }
  for (const held of reading.tokens) {
    const venue = reading.venueMints.has(held.mint) && !held.native;
    if (!venue) {
      lines.push(
        `${tokens(held.amount, held.mint)}${held.native ? " (wrapped SOL)" : ""} stay in ${held.address}: not a token of the venues, so close-all leaves it where it is`,
      );
    } else if (held.state !== INITIALIZED) {
      lines.push(
        `${held.address} is frozen by its mint's authority: ${tokens(held.amount, held.mint)} stay in it`,
      );
    } else if (held.closeAuthority !== null && held.closeAuthority !== reading.address) {
      lines.push(
        `${held.address} stays open: its close authority is ${held.closeAuthority}, who alone may close it, and whose rent it holds`,
      );
    }
  }
  return lines;
}
