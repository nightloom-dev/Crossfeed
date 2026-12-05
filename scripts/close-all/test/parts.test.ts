import {
  ASSOCIATED_TOKEN_PROGRAM_ADDRESS,
  compile,
  JLP_MINT,
  PHOENIX_USDC_MINT,
  TOKEN_PROGRAM_ADDRESS,
  USDC_MINT,
} from "@ballast/sdk";
import {
  getPublicKeyFromAddress,
  getTransactionDecoder,
  type Instruction,
  type SignatureBytes,
  verifySignature,
} from "@solana/kit";
import { describe, expect, it } from "vitest";
import {
  Chain,
  decodeTokenAccount,
  payerCannotPay,
  SIMULATION_LIFETIME,
  type Simulated,
} from "../src/chain.js";
import { describe as describeError, sol, tokens, units, usdc } from "../src/format.js";
import { plan } from "../src/plan.js";
import { walletShort } from "../src/run.js";
import { KeypairError, keypairBytes, signerFromBytes } from "../src/signer.js";
import { KEY, keypairFile, TOKEN_RENT, testSigner, tokenBytes } from "./fake.js";
import { reading, scene } from "./harness.js";

describe("amounts", () => {
  it("are whole tokens with every digit kept, the sign before them", () => {
    expect(units(1_500_000n, 6)).toBe("1.500000");
    expect(units(-1_500_000n, 6)).toBe("-1.500000");
    expect(units(7n, 6)).toBe("0.000007");
    expect(units(7n, 0)).toBe("7");
    expect(units(0xffff_ffff_ffff_ffffn, 6)).toBe("18446744073709.551615");
    expect(usdc(12_500_000n)).toBe("12.500000 USDC");
    expect(sol(1n)).toBe("0.000000001 SOL");
  });

  it("are named for the venues' mints, and in base units of any other", () => {
    expect(tokens(1n, USDC_MINT)).toBe("0.000001 USDC");
    expect(tokens(1n, PHOENIX_USDC_MINT)).toBe("0.000001 Phoenix's wrapped USDC");
    expect(tokens(1n, JLP_MINT)).toBe("0.000001 JLP");
    expect(tokens(5n, KEY(9))).toBe(`5 base units of the mint ${KEY(9)}`);
  });
});

describe("an error, in one line", () => {
  it("is its message, or its JSON with big integers as text", () => {
    expect(describeError("AccountNotFound")).toBe("AccountNotFound");
    expect(describeError(new Error("the provider is down"))).toBe("the provider is down");
    expect(describeError({ InstructionError: [1, { Custom: 6_001 }] })).toBe(
      '{"InstructionError":[1,{"Custom":6001}]}',
    );
    expect(describeError({ amount: 2n ** 64n })).toBe('{"amount":"18446744073709551616"}');
  });

  it("is cut at 300 characters", () => {
    const long = describeError({ logs: "x".repeat(1_000) });
    expect(long).toHaveLength(300);
    expect(long.endsWith("…")).toBe(true);
  });

  it("is said somehow even when it has no JSON", () => {
    const circular: { self?: unknown } = {};
    circular.self = circular;
    expect(describeError(circular)).toBe("[object Object]");
  });
});

describe("the fee payer's errors", () => {
  it("are a wallet that is not there and one too poor for the fee, nothing else", () => {
    expect(payerCannotPay("AccountNotFound")).toBe(true);
    expect(payerCannotPay("InsufficientFundsForFee")).toBe(true);
    expect(payerCannotPay("BlockhashNotFound")).toBe(false);
    expect(payerCannotPay({ InstructionError: [0, "AccountNotFound"] })).toBe(false);
    expect(payerCannotPay(null)).toBe(false);
  });
});

describe("the wallet's want of SOL", () => {
  const failed = (error: unknown, failedAt: number | null = null): Simulated => ({
    ok: false,
    units: 0,
    error,
    programError: undefined,
    failedAt,
    logs: [],
    accounts: [],
    returnData: null,
    slot: 0n,
  });
  const other: Instruction = { programAddress: TOKEN_PROGRAM_ADDRESS };
  const create: Instruction = { programAddress: ASSOCIATED_TOKEN_PROGRAM_ADDRESS };

  it("is the fee, or rent: the wallet's own, or a token account's the System program refuses", () => {
    expect(walletShort(failed("AccountNotFound"), [])).toBe("fee");
    expect(walletShort(failed("InsufficientFundsForFee"), [])).toBe("fee");
    expect(walletShort(failed({ InsufficientFundsForRent: { account_index: 0 } }), [])).toBe(
      "rent",
    );
    for (const code of [1, 1n]) {
      expect(
        walletShort(failed({ InstructionError: [2, { Custom: code }] }, 1), [other, create]),
      ).toBe("rent");
    }
  });

  it("is not another program's error 1, another error of the creation, or no error", () => {
    expect(
      walletShort(failed({ InstructionError: [1, { Custom: 1 }] }, 0), [other, create]),
    ).toBeUndefined();
    expect(
      walletShort(failed({ InstructionError: [2, { Custom: 0 }] }, 1), [other, create]),
    ).toBeUndefined();
    expect(
      walletShort(failed({ InstructionError: [2, "InvalidSeeds"] }, 1), [other, create]),
    ).toBeUndefined();
    expect(walletShort(failed("BlockhashNotFound"), [create])).toBeUndefined();
  });

  it("is found at the instruction that failed, by its place among those simulated, the compute budget aside", async () => {
    const s = await scene({
      kamino: false,
      phoenix: { collateral: 2_000_000n },
      closed: ["usdc", "wrapped"],
    });
    s.chain.broken = "withdrawMargin";
    const [attempt] = plan(await reading(s)).steps[0]?.tries ?? [];
    const instructions = attempt?.units.flatMap((unit) => unit.instructions) ?? [];
    expect(instructions).toHaveLength(3);
    const simulated = await new Chain(s.chain.rpc()).simulate(s.signer.address, instructions);
    expect(simulated.error).toEqual({ InstructionError: [3, { Custom: 6_001 }] });
    expect(simulated.failedAt).toBe(2);
    const ran = await new Chain(s.chain.rpc()).simulate(s.signer.address, instructions.slice(0, 2));
    expect(ran.failedAt).toBeNull();
  });
});

describe("the keypair file", () => {
  it("is a list of 64 bytes", async () => {
    const file = await keypairFile(3);
    expect(keypairBytes(JSON.stringify([...file]))).toEqual(file);
    for (const text of ["", "{", "[]", "[256]", JSON.stringify(new Array(64).fill(-1))]) {
      expect(() => keypairBytes(text)).toThrow(KeypairError);
    }
  });

  it("signs what the CLI sends, and nothing else holds the key", async () => {
    const signer = await testSigner(3);
    // As the run builds what it sends: the SDK's compile, the fee payer's signature left empty.
    const unsigned = compile({
      payer: signer.address,
      instructions: [],
      lifetime: SIMULATION_LIFETIME,
    });
    const signed = getTransactionDecoder().decode(await signer.sign(unsigned));
    const signature = signed.signatures[signer.address];
    expect(signature).toBeDefined();
    expect(
      await verifySignature(
        await getPublicKeyFromAddress(signer.address),
        signature as SignatureBytes,
        signed.messageBytes,
      ),
    ).toBe(true);
    expect(Object.keys(signer)).toEqual(["address", "sign"]);
  });

  it("is refused when its halves are two keys'", async () => {
    const one = await keypairFile(3);
    const two = await keypairFile(4);
    await expect(
      signerFromBytes(Uint8Array.from([...one.slice(0, 32), ...two.slice(32)])),
    ).rejects.toThrow(
      new KeypairError("the keypair file holds no key pair: its two halves do not match"),
    );
  });
});

describe("a token account", () => {
  const at = KEY(50);

  it("is read with its state, whether it is wrapped SOL, and its close authority", () => {
    const data = tokenBytes(USDC_MINT, KEY(1), 42n, {
      state: 2,
      native: 3n,
      closeAuthority: KEY(2),
    });
    expect(decodeTokenAccount(at, { owner: TOKEN_PROGRAM_ADDRESS, lamports: 9n, data })).toEqual({
      address: at,
      mint: USDC_MINT,
      owner: KEY(1),
      amount: 42n,
      state: 2,
      native: true,
      closeAuthority: KEY(2),
      lamports: 9n,
    });
    const plain = tokenBytes(USDC_MINT, KEY(1), 0n);
    expect(
      decodeTokenAccount(at, { owner: TOKEN_PROGRAM_ADDRESS, lamports: TOKEN_RENT, data: plain }),
    ).toMatchObject({ state: 1, native: false, closeAuthority: null });
  });

  it("is none when SPL Token does not own it, or it is not an account's size", () => {
    const data = tokenBytes(USDC_MINT, KEY(1), 42n);
    expect(decodeTokenAccount(at, { owner: KEY(3), lamports: 1n, data })).toBeNull();
    expect(
      decodeTokenAccount(at, { owner: TOKEN_PROGRAM_ADDRESS, lamports: 1n, data: data.slice(1) }),
    ).toBeNull();
  });
});

describe("the RPC's accounts", () => {
  it("are refused in an encoding other than base64", async () => {
    const rpc = {
      getMultipleAccounts: () => ({
        send: async () => ({
          context: { slot: 1n },
          value: [{ owner: KEY(1), lamports: 1n, data: { parsed: {} } }],
        }),
      }),
    };
    await expect(new Chain(rpc as never).accounts([KEY(2)])).rejects.toThrow(
      "the RPC answered an account in an encoding other than base64",
    );
  });

  it("are asked for in batches of 100", async () => {
    const asked: number[] = [];
    const rpc = {
      getMultipleAccounts: (addresses: readonly string[]) => ({
        send: async () => {
          asked.push(addresses.length);
          return { context: { slot: 1n }, value: addresses.map(() => null) };
        },
      }),
    };
    const found = await new Chain(rpc as never).accounts(new Array(250).fill(KEY(2)));
    expect(asked).toEqual([100, 100, 50]);
    expect(found).toHaveLength(250);
  });
});
