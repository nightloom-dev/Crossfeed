import { findBallastAccountAddress, MAX_PRIORITY_PRICE } from "@ballast/sdk";
import { getAddressEncoder } from "@solana/kit";
import { describe, expect, it } from "vitest";
import { DEFAULT_RPC_URL, main, parse, USAGE, UsageError } from "../src/cli.js";
import { EXIT } from "../src/run.js";
import { ACTIVE, KEY, keypairFile, TRADER } from "./fake.js";
import { command, io, OWNER_SEED, type Scene, scene } from "./harness.js";

const OWNER_KEYPAIR = ["--keypair", "owner.json"];

/** The command line run with the keypair file's text given. */
async function withKeypairText(s: Scene, text: string, argv: readonly string[]) {
  const world = io(s.chain);
  const code = await main(argv, { ...world, readFile: async () => text });
  return { code, lines: world.lines };
}

describe("the command line", () => {
  it("takes the defaults it states", () => {
    expect(parse(["run", "--keypair", "k.json"])).toEqual({
      command: "run",
      url: DEFAULT_RPC_URL,
      keypair: "k.json",
      index: 0,
      yes: false,
      wait: 300_000,
      maxPriorityPrice: MAX_PRIORITY_PRICE,
    });
  });

  it("takes every option", () => {
    const owner = KEY(5);
    expect(
      parse([
        "plan",
        "--owner",
        owner,
        "--url",
        "http://localhost:8899",
        "--index",
        "65535",
        "--yes",
        "--no-top-up",
        "--slippage",
        "5000",
        "--wait",
        "0",
        "--max-priority-price",
        "0",
      ]),
    ).toEqual({
      command: "plan",
      url: "http://localhost:8899",
      owner,
      index: 65_535,
      yes: true,
      topUp: false,
      slippage: 5_000,
      wait: 0,
      maxPriorityPrice: 0n,
    });
    expect(parse(["run", "--keypair", "k", "--top-up"])).toMatchObject({ topUp: true });
  });

  it("is help however asked for", () => {
    for (const ask of ["help", "--help", "-h"]) {
      expect(parse([ask, "--anything"]).command).toBe("help");
    }
  });

  it("refuses what it cannot run, saying why", () => {
    const refusals: Array<[string[], string]> = [
      [[], "no command"],
      [["close"], "no command close"],
      [["run"], "run needs the owner's key: --keypair <file>"],
      [["run", "--owner", KEY(5)], "run needs the owner's key: --keypair <file>"],
      [["plan"], "plan needs the owner: --owner <address>, or --keypair <file>"],
      [["plan", "--owner"], "--owner needs a value"],
      [["plan", "--owner", "--yes"], "--owner needs a value"],
      [["plan", "--owner", "not-an-address"], "--owner not-an-address is not an address"],
      [["plan", "--frobnicate"], "no option --frobnicate"],
      [["run", "--keypair", "a", "--keypair", "b"], "--keypair is given twice"],
      [
        ["run", "--keypair", "k", "--top-up", "--no-top-up"],
        "--top-up and --no-top-up say opposite things",
      ],
      [
        ["run", "--keypair", "k", "--index", "65536"],
        "--index takes a whole number from 0 to 65535, not 65536",
      ],
      [
        ["run", "--keypair", "k", "--index", "-1"],
        "--index takes a whole number from 0 to 65535, not -1",
      ],
      [
        ["run", "--keypair", "k", "--index", "1.5"],
        "--index takes a whole number from 0 to 65535, not 1.5",
      ],
      [
        ["run", "--keypair", "k", "--index", "1e3"],
        "--index takes a whole number from 0 to 65535, not 1e3",
      ],
      [
        ["run", "--keypair", "k", "--slippage", "5001"],
        "--slippage takes a whole number from 0 to 5000, not 5001",
      ],
      [
        ["run", "--keypair", "k", "--wait", "86401"],
        "--wait takes a whole number from 0 to 86400, not 86401",
      ],
      [
        ["run", "--keypair", "k", "--max-priority-price", "99999999999999999999"],
        "--max-priority-price takes a whole number from 0 to 10000000, not 99999999999999999999",
      ],
    ];
    for (const [argv, message] of refusals) {
      expect(() => parse(argv), argv.join(" ")).toThrow(new UsageError(message));
    }
  });

  it("prints its usage for help, and after a usage error with exit code 2", async () => {
    const s = await scene();
    expect(await command(s.chain, ["help"])).toMatchObject({ code: EXIT.done, lines: [USAGE] });
    expect(await command(s.chain, ["plan"])).toMatchObject({
      code: EXIT.usage,
      lines: ["close-all: plan needs the owner: --owner <address>, or --keypair <file>", USAGE],
    });
  });

  it("reads through the RPC the owner names", async () => {
    const s = await scene({ kamino: false, phoenix: false });
    const asked: string[] = [];
    const world = io(s.chain);
    await main(["plan", "--owner", s.signer.address, "--url", "http://localhost:8899"], {
      ...world,
      rpc: (url) => {
        asked.push(url);
        return s.chain.rpc();
      },
    });
    expect(asked).toEqual(["http://localhost:8899"]);
  });
});

describe("plan", () => {
  it("prints the account and its next step, simulated, and sends nothing", async () => {
    const s = await scene({ kamino: false, phoenix: { collateral: 2_000_000n } });
    for (const who of [["--owner", s.signer.address], OWNER_KEYPAIR]) {
      const { code, lines } = await command(s.chain, ["plan", ...who]);
      expect(code).toBe(EXIT.done);
      expect(lines[0]).toBe(
        `The Ballast account ${s.opened.address}, of ${s.signer.address}, in slot 50000; its autopilot's mode: protect.`,
      );
      expect(lines.slice(-2)).toEqual([
        expect.stringMatching(
          /^Next \(margin\): one transaction, which passes in simulation, using \d+ compute units:$/,
        ),
        "    - withdraw_margin: 2.000000 USDC from Phoenix, paid at once",
      ]);
    }
    expect(s.chain.calls.get("sendTransaction")).toBeUndefined();
    expect(s.chain.calls.get("getLatestBlockhash")).toBeUndefined();
  });

  it("says when nothing is left", async () => {
    const s = await scene({ kamino: false, phoenix: false, closed: ["usdc", "wrapped", "jlp"] });
    const { code, lines } = await command(s.chain, ["plan", "--owner", s.signer.address]);
    expect(code).toBe(EXIT.done);
    expect(lines.slice(-2)).toEqual([
      "Nothing is left that close-all moves.",
      `  - the Ballast account ${s.opened.address} stays open, holding 0.008017920 SOL of rent: no instruction closes it yet`,
    ]);
  });

  it("says what it would wait for", async () => {
    const s = await scene({ kamino: false, phoenix: { collateral: 9_000_000n } });
    s.chain.world.queue = [{ trader: TRADER, amount: 4_000_000n, state: ACTIVE }];
    s.chain.world.budget = 0n;
    const { lines } = await command(s.chain, ["plan", "--owner", s.signer.address]);
    expect(lines.at(-1)).toBe(
      "Next: wait, as Phoenix's queue holds your withdrawal of 4.000000 USDC, and its crank cannot pay it yet.",
    );
  });

  it("says what the owner must do, and what a top-up would send", async () => {
    const s = await scene({
      kamino: { collateral: 1_000_000n, debt: 10_000_000n },
      phoenix: false,
      balances: { usdc: 0n },
      wallet: { usdc: 50_000_000n },
    });
    const owner = ["plan", "--owner", s.signer.address];
    expect((await command(s.chain, [...owner, "--no-top-up"])).lines.at(-1)).toBe(
      `Next: you must act: the account owes 10.000000 USDC and holds nothing to repay it with: send 10.001001 USDC to its token account ${s.opened.usdc}, or run again with --top-up.`,
    );
    expect((await command(s.chain, owner)).lines.at(-1)).toBe(
      "Next: the account holds 0.000000 USDC of its debt of 10.000000 USDC. Run with --top-up to send 10.001001 USDC from your wallet, which holds 50.000000 USDC, or with --no-top-up to repay what the account holds.",
    );
    expect((await command(s.chain, [...owner, "--top-up"])).lines.slice(-2)).toEqual([
      expect.stringMatching(/^Next \(debt\): one transaction, which passes in simulation/),
      "    - send 10.001001 USDC from your wallet to the account, then repay: all of the debt, 10.000000 USDC",
    ]);
  });

  it("says why the next step would fail", async () => {
    const s = await scene({ kamino: false, phoenix: { collateral: 2_000_000n } });
    s.chain.broken = "withdrawMargin";
    const { code, lines } = await command(s.chain, ["plan", "--owner", s.signer.address]);
    expect(code).toBe(EXIT.done);
    expect(lines.slice(-2)).toEqual([
      'Next (margin) would fail: {"InstructionError":[1,{"Custom":6001}]}',
      "    - withdraw_margin: 2.000000 USDC from Phoenix, paid at once",
    ]);
  });

  it("says what close-all would go on without", async () => {
    const s = await scene({
      kamino: { collateral: 1_000_000n, debt: 0n },
      phoenix: { collateral: 50_000n },
    });
    s.chain.broken = "withdrawMargin";
    const { code, lines } = await command(s.chain, ["plan", "--owner", s.signer.address]);
    expect(code).toBe(EXIT.done);
    expect(lines.slice(-4)).toEqual([
      'Not now, and close-all goes on without it: {"InstructionError":[1,{"Custom":6001}]}',
      "    - withdraw_margin: 0.050000 USDC from Phoenix, paid at once",
      expect.stringMatching(/^Next \(collateral\): one transaction, which passes in simulation/),
      "    - withdraw_collateral: all of it, about 1.050000 JLP; klend then closes the obligation",
    ]);
  });

  it("says when the owner's wallet has too little SOL for the next step's fee", async () => {
    const s = await scene({ kamino: false, phoenix: false, wallet: { lamports: 0n } });
    const { lines } = await command(s.chain, ["plan", "--owner", s.signer.address]);
    expect(lines.slice(-4, -3)).toEqual([
      `Next (tokens) needs SOL in your wallet ${s.signer.address} for its fee, which it has too little of (AccountNotFound):`,
    ]);
  });
});

describe("run", () => {
  const full = () =>
    scene({
      kamino: { collateral: 1_000_000n, debt: 0n },
      phoenix: { collateral: 2_000_000n, positions: [{ assetId: 0, baseLots: 3n }] },
    });

  it("closes everything with --yes and says it is done", async () => {
    const s = await full();
    const { code, lines, questions } = await command(s.chain, ["run", ...OWNER_KEYPAIR, "--yes"]);
    expect(code).toBe(EXIT.done);
    expect(questions).toEqual([]);
    expect(lines.at(-1)).toBe("close-all is done.");
    expect(s.chain.balance(s.opened.ownerUsdc)).toBe(2_000_000n);
  });

  it("asks before each transaction without --yes, and stops at a no", async () => {
    const s = await full();
    const { code, lines, questions } = await command(s.chain, ["run", ...OWNER_KEYPAIR]);
    expect(code).toBe(EXIT.owner);
    expect(questions).toEqual(["Sign and send it?"]);
    expect(lines.at(-1)).toBe(
      "close-all stopped: stopped before the transaction, as you answered; run again to resume",
    );
    expect(s.chain.landed).toEqual([]);
  });

  describe("a debt the account cannot repay alone", () => {
    const owing = () =>
      scene({
        kamino: { collateral: 1_000_000n, debt: 10_000_000n },
        phoenix: false,
        balances: { usdc: 4_000_000n },
        wallet: { usdc: 50_000_000n },
      });

    it("with --yes and no --top-up, repays what the account holds and stops, asking nothing", async () => {
      const s = await owing();
      const { code, lines, questions } = await command(s.chain, ["run", ...OWNER_KEYPAIR, "--yes"]);
      expect(code).toBe(EXIT.owner);
      expect(questions).toEqual([]);
      expect(lines.at(-1)).toBe(
        `close-all stopped: the account owes 6.000000 USDC and holds nothing to repay it with: send 6.000601 USDC to its token account ${s.opened.usdc}, or run again with --top-up`,
      );
    });

    it("with --top-up, tops it up from the wallet and repays all of it", async () => {
      const s = await owing();
      const { code, questions } = await command(s.chain, [
        "run",
        ...OWNER_KEYPAIR,
        "--yes",
        "--top-up",
      ]);
      expect(code).toBe(EXIT.done);
      expect(questions).toEqual([]);
      expect(s.chain.obligation()).toBeNull();
    });

    it("without --yes, asks about the top-up first", async () => {
      const s = await owing();
      const { questions } = await command(s.chain, ["run", ...OWNER_KEYPAIR], [true, false]);
      expect(questions).toEqual([
        "The account holds 4.000000 USDC of its debt of 10.000000 USDC. Send 6.001001 USDC from your wallet, which holds 50.000000 USDC, to repay all of it?",
        "Sign and send it?",
      ]);
    });
  });
});

describe("what the command refuses", () => {
  it("an --owner other than the keypair's", async () => {
    const s = await scene();
    const { code, lines } = await command(s.chain, ["run", ...OWNER_KEYPAIR, "--owner", KEY(5)]);
    expect(code).toBe(EXIT.usage);
    expect(lines).toEqual([
      `close-all: --owner ${KEY(5)} is not the keypair's address, ${s.signer.address}`,
    ]);
  });

  it("a keypair file it cannot read", async () => {
    const s = await scene();
    const { code, lines } = await command(s.chain, ["run", "--keypair", "missing.json"]);
    expect(code).toBe(EXIT.usage);
    expect(lines).toEqual(["close-all: the keypair file was not read from missing.json"]);
  });

  it("a keypair file of anything but 64 numbers, never quoting it", async () => {
    const s = await scene();
    for (const text of [
      "abandon ability able about above absent",
      "[1, 2, 3]",
      JSON.stringify([...new Array(64).fill(256)]),
      JSON.stringify([...new Array(64).fill(1.5)]),
      JSON.stringify({ secret: [1, 2] }),
    ]) {
      const { code, lines } = await withKeypairText(s, text, ["run", "--keypair", "k.json"]);
      expect(code).toBe(EXIT.usage);
      expect(lines).toEqual([
        "close-all: the keypair file must hold a list of 64 numbers, as solana-keygen writes it",
      ]);
    }
  });

  it("a keypair whose halves are not one key pair", async () => {
    const s = await scene();
    const own = await keypairFile(OWNER_SEED);
    const other = await keypairFile(OWNER_SEED + 1);
    const mismatched = JSON.stringify([...own.slice(0, 32), ...other.slice(32)]);
    const { code, lines } = await withKeypairText(s, mismatched, ["run", "--keypair", "k.json"]);
    expect(code).toBe(EXIT.usage);
    expect(lines).toEqual([
      "close-all: the keypair file holds no key pair: its two halves do not match",
    ]);
  });

  it("an index where the owner has no account", async () => {
    const s = await scene();
    const { address } = await findBallastAccountAddress(s.signer.address, 1);
    const { code, lines } = await command(s.chain, ["plan", ...OWNER_KEYPAIR, "--index", "1"]);
    expect(code).toBe(EXIT.usage);
    expect(lines).toEqual([`close-all: there is no Ballast account at ${address}`]);
  });

  it("an account at the address that is not the program's, or is another owner's", async () => {
    const s = await scene();
    const stored = s.chain.stored(s.opened.address);
    if (stored === undefined) {
      throw new Error("no account");
    }
    stored.owner = KEY(3);
    expect(await command(s.chain, ["plan", ...OWNER_KEYPAIR])).toMatchObject({
      code: EXIT.usage,
      lines: [`close-all: ${s.opened.address} is not an account of the Ballast program`],
    });
    const other = await scene();
    other.chain.stored(other.opened.address)?.data.set(getAddressEncoder().encode(KEY(5)), 16);
    expect(await command(other.chain, ["plan", ...OWNER_KEYPAIR])).toMatchObject({
      code: EXIT.usage,
      lines: [
        `close-all: the Ballast account at ${other.opened.address} is ${KEY(5)}'s, not ${other.signer.address}'s`,
      ],
    });
  });

  it("a venue's answer in a version it does not read", async () => {
    const hawkeye = await scene({ phoenix: { collateral: 1n } });
    hawkeye.chain.hawkeyeVersion = 2;
    const answered = await command(hawkeye.chain, ["plan", ...OWNER_KEYPAIR]);
    expect(answered.code).toBe(EXIT.failed);
    expect(answered.lines).toEqual([
      "close-all a venue answered what it does not read: ViewMargin answered in version 2; version 1 is read",
    ]);
    const lending = await scene({ lendingVersion: 2 });
    expect(await command(lending.chain, ["run", ...OWNER_KEYPAIR, "--yes"])).toMatchObject({
      code: EXIT.failed,
      lines: [
        "close-all a venue answered what it does not read: the account's lending venue is kamino in configuration version 2: this CLI closes Kamino's, version 1",
      ],
    });
    expect(lending.chain.landed).toEqual([]);
  });

  it("an RPC that fails", async () => {
    const s = await scene();
    s.chain.failing.add("*");
    expect(await command(s.chain, ["run", ...OWNER_KEYPAIR, "--yes"])).toMatchObject({
      code: EXIT.failed,
      lines: ["close-all failed: getSlot: the provider is down"],
    });
  });

  it("nothing, but stops for SOL when the owner's wallet cannot pay", async () => {
    const reading = await scene({ phoenix: { collateral: 1n }, wallet: { lamports: 0n } });
    expect(await command(reading.chain, ["plan", ...OWNER_KEYPAIR])).toMatchObject({
      code: EXIT.owner,
      lines: [
        `close-all stopped: your wallet ${reading.signer.address} has too little SOL to pay for simulating Hawkeye's view, which reads Phoenix (AccountNotFound): send it some SOL`,
      ],
    });
    const sending = await scene({ kamino: false, phoenix: false, wallet: { lamports: 4_999n } });
    const sent = await command(sending.chain, ["run", ...OWNER_KEYPAIR, "--yes"]);
    expect(sent.code).toBe(EXIT.owner);
    expect(sent.lines.at(-1)).toBe(
      `close-all stopped: your wallet ${sending.signer.address} has too little SOL to pay the next transaction's fee (InsufficientFundsForFee): send it some SOL, and run again`,
    );
    expect(sending.chain.landed).toEqual([]);
  });
});
