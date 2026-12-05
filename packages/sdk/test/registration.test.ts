/**
 * Registering a trader account through Phoenix's API: what the API's answer must be before a
 * wallet is asked to sign it, and how the signed transaction is handed back. The API is a
 * fake `fetch` that gives what Phoenix answered on 2026-12-05 for two throwaway addresses.
 */
import {
  AccountRole,
  address,
  type Blockhash,
  getCompiledTransactionMessageDecoder,
  getTransactionDecoder,
} from "@solana/kit";
import { describe, expect, it } from "vitest";
import {
  buildPhoenixRegistration,
  compile,
  PHOENIX_ETERNAL_ADDRESS,
  PhoenixRegistrationError,
  phoenixTraderCanDeposit,
  sendPhoenixRegistration,
} from "../src/index.js";

const AUTHORITY = address("7Ft6pFmvA9pb2zcPqLhFK7wirK1spY8SYEg33TVFisPG");
const PAYER = address("HteG37tGkxc9qhvfnEiH3V3Dw1V91mwBnMXhWgHvX9Ch");
const ONBOARDER = address("EzkM8YbCkBLaCqX2cdxtMyxfTLpKui3mWQWnhe5w2P4Z");
const TRADER = address("3H68LaVqnSkGMakqMZ5rWdncZfo6mfe4gqPb1of89Zv2");
const STRANGER = address("4vJ9JU1bJJE96FWSJKvHsmmFADCg4gpZQff4P3bkLKi");

const key = (pubkey: string, isSigner = false, isWritable = false) => ({
  pubkey,
  isSigner,
  isWritable,
});
/** Phoenix's answer, as it came. */
const answered = () => ({
  instructions: [
    {
      data: [75, 243, 224, 167, 1, 5, 51, 32, 128, 0, 0, 0, 0, 0, 0, 0, 0, 0],
      keys: [
        key("EtrnLzgbS7nMMy5fbD42kXiUzGg8XQzJ972Xtk1cjWih"),
        key("GdxfTLSsdSY37G6fZoYtdGDSfgFnbT2EmRpuePZxWShS"),
        key("2zskx2iyCvb6Stg7RBZkt1f6MrF4dpYtMG3yMvKwqtUZ"),
        key(PAYER, true, true),
        key(AUTHORITY),
        key(TRADER, false, true),
        key("11111111111111111111111111111111"),
      ],
      programId: "EtrnLzgbS7nMMy5fbD42kXiUzGg8XQzJ972Xtk1cjWih",
    },
    {
      data: [207, 170, 17, 21, 53, 35, 88, 151, 6, 0, 0, 0, 0, 1, 1, 1, 3, 1, 2, 1, 4, 1, 5, 1],
      keys: [
        key("EtrnLzgbS7nMMy5fbD42kXiUzGg8XQzJ972Xtk1cjWih"),
        key("GdxfTLSsdSY37G6fZoYtdGDSfgFnbT2EmRpuePZxWShS"),
        key("2zskx2iyCvb6Stg7RBZkt1f6MrF4dpYtMG3yMvKwqtUZ"),
        key(ONBOARDER, true),
        key("6UCimUpRW2CGh3ESJm3S59c4WcCaVLYcpPPbbrfX2nzr", false, true),
        key(TRADER, false, true),
        key("HCrPXLByGqRh2szQi3gj7oRdRVBNi1gccAyn4CQCT3HK", false, true),
        key("2U32rSzzrQS3eVmGHsnbw5kcqKF3wQXpHGd3hMq5YJok", false, true),
      ],
      programId: "EtrnLzgbS7nMMy5fbD42kXiUzGg8XQzJ972Xtk1cjWih",
    },
  ],
  traderPda: TRADER as string,
  traderOnboarder: ONBOARDER as string,
  txFeePayer: PAYER,
  maxPositions: 128,
  includeRegisterTrader: true,
});
type Answer = ReturnType<typeof answered>;

/** A `fetch` that answers `body`, and keeps what it was asked. */
function api(body: unknown, status = 200) {
  const asked: { url: string; body: unknown }[] = [];
  const fake = (async (url: string, init?: RequestInit) => {
    asked.push({ url, body: JSON.parse(String(init?.body)) });
    return new Response(JSON.stringify(body), { status });
  }) as typeof fetch;
  return { asked, api: { url: "https://example.test", fetch: fake } };
}

const build = (body: unknown) =>
  buildPhoenixRegistration({ authority: AUTHORITY, payer: PAYER }, api(body).api);

describe("buildPhoenixRegistration", () => {
  it("takes Phoenix's answer: two instructions of Eternal, signed by the payer and the onboarder", async () => {
    const { asked, api: fake } = api(answered());
    const { instructions, onboarder } = await buildPhoenixRegistration(
      { authority: AUTHORITY, payer: PAYER },
      fake,
    );
    expect(asked).toEqual([
      {
        url: "https://example.test/v1/exchange/build-register-ixs",
        body: { traderAuthority: AUTHORITY, txFeePayer: PAYER },
      },
    ]);
    expect(onboarder).toBe(ONBOARDER);
    expect(instructions.map((one) => one.programAddress)).toEqual([
      PHOENIX_ETERNAL_ADDRESS,
      PHOENIX_ETERNAL_ADDRESS,
    ]);
    const signers = instructions.flatMap((one) =>
      (one.accounts ?? []).filter(
        ({ role }) => role === AccountRole.WRITABLE_SIGNER || role === AccountRole.READONLY_SIGNER,
      ),
    );
    expect(signers).toEqual([
      { address: PAYER, role: AccountRole.WRITABLE_SIGNER },
      { address: ONBOARDER, role: AccountRole.READONLY_SIGNER },
    ]);
    expect(instructions[0]?.data).toEqual(Uint8Array.from(answered().instructions[0]?.data ?? []));
  });

  it("compiles bare into a transaction of those instructions alone, for two signatures", async () => {
    const { instructions } = await build(answered());
    const wire = compile({
      payer: PAYER,
      instructions,
      lifetime: {
        blockhash: "11111111111111111111111111111111" as Blockhash,
        lastValidBlockHeight: 1n,
      },
      bare: true,
    });
    const { messageBytes, signatures } = getTransactionDecoder().decode(wire);
    const message = getCompiledTransactionMessageDecoder().decode(messageBytes);
    expect(Object.keys(signatures)).toEqual([PAYER, ONBOARDER]);
    expect(
      "instructions" in message
        ? message.instructions.map((one) => message.staticAccounts[one.programAddressIndex])
        : [],
    ).toEqual([PHOENIX_ETERNAL_ADDRESS, PHOENIX_ETERNAL_ADDRESS]);
  });

  const refusals: [string, (answer: Answer) => unknown][] = [
    [
      "a program that is not Phoenix's",
      (a) => {
        (a.instructions[1] as { programId: string }).programId = "11111111111111111111111111111111";
        return a;
      },
    ],
    [
      "a signature that is not the payer's or Phoenix's",
      (a) => {
        a.instructions[0]?.keys.push(key(STRANGER, true));
        return a;
      },
    ],
    ["another trader account", (a) => ({ ...a, traderPda: STRANGER })],
    ["the owner's own address as its onboarder", (a) => ({ ...a, traderOnboarder: PAYER })],
    ["no onboarder", (a) => ({ ...a, traderOnboarder: "not an address" })],
    [
      "not an instruction",
      (a) => {
        a.instructions[0]?.data.push(256);
        return a;
      },
    ],
    [
      "an account that is not one",
      (a) => {
        a.instructions[0]?.keys.push({ pubkey: "x", isSigner: false, isWritable: false });
        return a;
      },
    ],
    ["not one or two instructions", (a) => ({ ...a, instructions: [] })],
    [
      "not one or two instructions",
      (a) => ({ ...a, instructions: [...a.instructions, a.instructions[0]] }),
    ],
    ["names no onboarder", () => null],
  ];
  it.each(refusals)("refuses an answer with %s", async (why, change) => {
    const refused = build(change(answered()));
    await expect(refused).rejects.toThrow(PhoenixRegistrationError);
    await expect(refused).rejects.toThrow(why);
  });

  it("throws what is not a refusal when the API does not answer", async () => {
    const failing = buildPhoenixRegistration(
      { authority: AUTHORITY, payer: PAYER },
      api({}, 503).api,
    );
    await expect(failing).rejects.toThrow("HTTP 503");
    await expect(failing).rejects.not.toThrow(PhoenixRegistrationError);
  });
});

describe("sendPhoenixRegistration", () => {
  const SIGNATURE = "5".repeat(88);
  const input = { transaction: Uint8Array.of(1, 2, 3), authority: AUTHORITY, payer: PAYER };

  it("hands the transaction over in base64 and returns Phoenix's signature", async () => {
    const { asked, api: fake } = api({ signature: SIGNATURE });
    expect(await sendPhoenixRegistration(input, fake)).toBe(SIGNATURE);
    expect(asked).toEqual([
      {
        url: "https://example.test/v1/exchange/send-register-ixs",
        body: { transaction: "AQID", traderAuthority: AUTHORITY, txFeePayer: PAYER },
      },
    ]);
  });

  it("refuses an answer without a signature", async () => {
    await expect(sendPhoenixRegistration(input, api({ signature: "soon" }).api)).rejects.toThrow(
      PhoenixRegistrationError,
    );
  });
});

describe("phoenixTraderCanDeposit", () => {
  /** A trader account's header with the capability `flags` where Phoenix keeps them. */
  const header = (flags: number) => {
    const data = new Uint8Array(224);
    new DataView(data.buffer).setUint32(96, flags, true);
    return data;
  };

  it.each([
    ["registered, not activated", 0b000110, false],
    ["activated", 0b111110, true],
    // What a live trader account held on 2026-12-05.
    ["activated and hot", 0b111111, true],
    ["frozen from an active account", 0b001110, false],
  ])("%s: %s", (_, flags, can) => {
    expect(phoenixTraderCanDeposit(header(flags))).toBe(can);
  });

  it("is false for data shorter than a header", () => {
    expect(phoenixTraderCanDeposit(header(0b111110).subarray(0, 120))).toBe(false);
  });
});
