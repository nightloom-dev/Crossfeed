/**
 * `/connect`: the wallets found on the page, and where a connected owner goes next: to
 * their account, or to create one; or a look at an account without a wallet.
 */
import { decodeBallastAccount, findOwnerAccounts } from "@ballast/sdk";
import { Button, Icon, useI18n } from "@ballast/ui";
import { getBase64Encoder, isAddress, type Address as SolanaAddress } from "@solana/kit";
import { type FormEvent, useEffect, useId, useRef, useState } from "react";
import { accountReading } from "../account.js";
import type { Route } from "../route.js";
import { EXAMPLE, rpc } from "../rpc.js";
import { RouteLink } from "../shell.js";
import { connect, type StandardWallet, useWallet } from "../wallet.js";
import { type Go, PreviewNote, ReadError, Reading, Title } from "./parts.js";

/** Wallets to offer for installation when the page doesn't have them. */
const KNOWN = [
  ["Phantom", "https://phantom.com/download"],
  ["Solflare", "https://solflare.com/download"],
  ["Backpack", "https://backpack.app/download"],
] as const;

/** Wallet apps that open a page in their own browser, where the wallet is on the page. */
const APPS = [
  [
    "Phantom",
    (page: string) =>
      `https://phantom.app/ul/browse/${encodeURIComponent(page)}?ref=${encodeURIComponent(location.origin)}`,
  ],
  [
    "Solflare",
    (page: string) =>
      `https://solflare.com/ul/v1/browse/${encodeURIComponent(page)}?ref=${encodeURIComponent(location.origin)}`,
  ],
] as const;

/** A phone or a tablet: no extensions, so a wallet is an app that opens the page itself. */
const PHONE = typeof matchMedia === "function" && matchMedia("(pointer: coarse)").matches;

export function Connect({ go }: { readonly go: Go }) {
  const i18n = useI18n();
  const { wallets, connected } = useWallet();
  const [asking, setAsking] = useState<string | null>(null);
  const [refused, setRefused] = useState(false);

  const pick = async (wallet: StandardWallet) => {
    setAsking(wallet.name);
    setRefused(false);
    try {
      await connect(wallet);
    } catch {
      // Whatever the wallet throws, nothing was connected.
      setRefused(true);
    } finally {
      setAsking(null);
    }
  };

  return (
    <>
      <Title>{i18n.t("wallet.connect.title")}</Title>
      <p>{i18n.t("wallet.connect.body")}</p>
      <PreviewNote />
      {connected === null ? (
        <>
          {wallets.length === 0 ? (
            <p>{i18n.t(PHONE ? "wallet.phone.body" : "wallet.none.body")}</p>
          ) : null}
          <div className="actions connect-wallets">
            {wallets.map((wallet) => (
              <Button
                key={wallet.name}
                icon={<WalletIcon wallet={wallet} />}
                busy={asking === wallet.name}
                onClick={() => void pick(wallet)}
              >
                {wallet.name}
              </Button>
            ))}
            {wallets.length === 0 && PHONE
              ? APPS.map(([name, link]) => (
                  <a key={name} className="button button-regular" href={link(location.href)}>
                    <Icon name="external" />
                    <span>{i18n.t("wallet.openIn.button", { wallet: name })}</span>
                  </a>
                ))
              : KNOWN.filter(([name]) => !wallets.some((wallet) => wallet.name === name)).map(
                  ([name, url]) => (
                    <a
                      key={name}
                      className="button button-quiet"
                      href={url}
                      target="_blank"
                      rel="noreferrer"
                    >
                      <Icon name="external" />
                      <span>{i18n.t("wallet.install.button", { wallet: name })}</span>
                    </a>
                  ),
                )}
          </div>
          <div role="status">
            {refused ? <p className="tone-info">{i18n.t("wallet.rejected.body")}</p> : null}
          </div>
          <p className="note">{i18n.t("wallet.security.note")}</p>
          <Look go={go} />
        </>
      ) : (
        <>
          <Onward key={connected.address} owner={connected.address} go={go} />
          <p className="note">{i18n.t("wallet.security.note")}</p>
        </>
      )}
    </>
  );
}

/** Where an address leads: its account, its owner's account, or the wallet check. */
async function whereTo(address: SolanaAddress): Promise<Route> {
  const reading = await accountReading(address).catch(() => null);
  if (reading !== null) {
    return { screen: "account", account: address };
  }
  const [account] = await findOwnerAccounts(rpc, address).catch(() => []);
  return account === undefined
    ? { screen: "check", wallet: address }
    : { screen: "account", account };
}

/** A look at an account without connecting: by its address or its owner's. */
function Look({ go }: { readonly go: Go }) {
  const i18n = useI18n();
  const [text, setText] = useState("");
  // What is wrong with the address sent: none given, or not an address.
  const [problem, setProblem] = useState<"empty" | "invalid" | null>(null);
  const invalid = problem !== null;
  const [busy, setBusy] = useState(false);
  const field = useRef<HTMLInputElement>(null);
  const fieldId = useId();
  const errorId = useId();
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (busy) {
      return;
    }
    const address = text.trim();
    if (!isAddress(address)) {
      setProblem(address === "" ? "empty" : "invalid");
      field.current?.focus();
      return;
    }
    setBusy(true);
    void whereTo(address).then((route) => go(route));
  };
  return (
    <section className="look" aria-labelledby={`${fieldId}-title`}>
      <h2 id={`${fieldId}-title`}>{i18n.t("wallet.view.title")}</h2>
      <p>{i18n.t("wallet.view.body")}</p>
      <form className="look-form" onSubmit={submit} noValidate>
        <label htmlFor={fieldId}>{i18n.t("wallet.view.label")}</label>
        <div className="look-field">
          <input
            ref={field}
            id={fieldId}
            type="text"
            className={`field look-address${invalid ? " is-invalid" : ""}`}
            autoComplete="off"
            spellCheck={false}
            value={text}
            aria-invalid={invalid || undefined}
            aria-describedby={invalid ? errorId : undefined}
            onChange={(event) => {
              setText(event.target.value);
              setProblem(null);
            }}
          />
          <Button type="submit" busy={busy} onClick={() => {}}>
            {i18n.t("wallet.view.button")}
          </Button>
        </div>
        {invalid ? (
          <p id={errorId} className="field-error tone-critical" role="alert">
            {i18n.t(problem === "empty" ? "wallet.view.empty" : "wallet.view.invalid")}
          </p>
        ) : null}
      </form>
      <p className="card-links">
        <RouteLink className="button button-quiet" to={{ screen: "wallet-check" }} go={go}>
          {i18n.t("wallet.view.check.link")}
        </RouteLink>
        <RouteLink
          className="button button-quiet"
          to={{ screen: "account", account: EXAMPLE }}
          go={go}
        >
          {i18n.t("account.demo.button")}
        </RouteLink>
      </p>
    </section>
  );
}

/** Whether `account`'s creation is finished: its last step opens Phoenix for it. */
async function finished(account: SolanaAddress): Promise<boolean> {
  const {
    value: [stored],
  } = await rpc.getMultipleAccounts([account], { encoding: "base64" }).send();
  return (
    stored !== null &&
    stored !== undefined &&
    decodeBallastAccount(getBase64Encoder().encode(stored.data[0]) as Uint8Array).trading !== null
  );
}

/** Sends a connected owner on: to their account if they have one, to create it if not. */
function Onward({ owner, go }: { readonly owner: SolanaAddress; readonly go: Go }) {
  const i18n = useI18n();
  const [attempt, setAttempt] = useState(0);
  const [failed, setFailed] = useState(false);
  // biome-ignore lint/correctness/useExhaustiveDependencies: a retry reads again.
  useEffect(() => {
    let live = true;
    setFailed(false);
    // ponytail: the owner's first account; a choice at /accounts when owners have several.
    findOwnerAccounts(rpc, owner)
      .then(async ([account]) => ({
        account,
        finished: account !== undefined && (await finished(account)),
      }))
      .then(
        ({ account, finished: done }) => {
          if (live) {
            // One whose creation stopped half-way goes on with it: `/new` reads where it stopped.
            go(
              account === undefined || !done ? { screen: "new" } : { screen: "account", account },
              true,
            );
          }
        },
        () => {
          if (live) {
            setFailed(true);
          }
        },
      );
    return () => {
      live = false;
    };
  }, [owner, go, attempt]);
  return failed ? (
    <ReadError retry={() => setAttempt((n) => n + 1)} />
  ) : (
    <Reading>{i18n.t("wallet.finding")}</Reading>
  );
}

/** A wallet's own icon. Only an image the wallet inlined: nothing is fetched for it. */
function WalletIcon({ wallet }: { readonly wallet: StandardWallet }) {
  return wallet.icon.startsWith("data:image/") ? (
    <img className="wallet-icon" src={wallet.icon} alt="" />
  ) : null;
}
