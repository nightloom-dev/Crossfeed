import { describe, expect, it } from "vitest";
import { TelegramError, telegram } from "../src/telegram.js";

const TOKEN = "123456:secret-token";
const answering = (status: number, body: unknown) => {
  const asked: { url: string; body: unknown }[] = [];
  const request = (async (url: string, init: RequestInit) => {
    asked.push({ url, body: JSON.parse(init.body as string) });
    return new Response(JSON.stringify(body), { status });
  }) as typeof fetch;
  return { bot: telegram(TOKEN, request), asked };
};

describe("Telegram's API", () => {
  it("sends a message in HTML style without a link preview", async () => {
    const { bot, asked } = answering(200, { ok: true, result: {} });
    await bot.send(7, "<b>hi</b>");
    expect(asked).toEqual([
      {
        url: `https://api.telegram.org/bot${TOKEN}/sendMessage`,
        body: {
          chat_id: 7,
          text: "<b>hi</b>",
          parse_mode: "HTML",
          link_preview_options: { is_disabled: true },
        },
      },
    ]);
  });

  it("says why Telegram refused, and how long it asks to wait", async () => {
    const { bot } = answering(429, {
      ok: false,
      error_code: 429,
      description: "Too Many Requests",
      parameters: { retry_after: 3 },
    });
    const error = await bot.send(7, "hi").catch((thrown: unknown) => thrown);
    expect(error).toBeInstanceOf(TelegramError);
    expect(error).toMatchObject({
      code: 429,
      retryAfter: 3,
      message: "sendMessage: Too Many Requests",
    });
  });

  it("never lets the token into an error, whatever the request's failure quoted", async () => {
    const failing = (async (url: string) => {
      throw new Error(`fetch failed: ${url}`);
    }) as typeof fetch;
    const error = await telegram(TOKEN, failing)
      .updates(0)
      .catch((thrown: unknown) => thrown);
    expect(error).toMatchObject({ code: 0 });
    expect(
      JSON.stringify([String(error), (error as Error).stack, (error as Error).cause]),
    ).not.toContain("secret-token");
  });
});
