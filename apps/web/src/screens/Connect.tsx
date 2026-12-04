/**
 * `/connect`: the wallets found on the page, and where a connected owner goes next: to
 * their account, or to create one. The header's wallet button is here too.
 */
import { findOwnerAccounts } from "@ballast/sdk";
import { Address, Button, Icon, useI18n } from "@ballast/ui";
import type { Address as SolanaAddress } from "@solana/kit";
import { useEffect, useState } from "react";
import { rpc } from "../rpc.js";
import { connect, disconnect, type StandardWallet, useWallet } from "../wallet.js";
import { type Go, ReadError, Reading, Title } from "./parts.js";

/** Wallets to offer for installation when the page doesn't have them. */
const KNOWN = [
  ["Phantom", "https://phantom.com/download"],
  ["Solflare", "https://solflare.com/download"],
  ["Backpack", "https://backpack.app/download"],
] as const;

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
      {connected === null ? (
        <>
          {wallets.length === 0 ? <p>{i18n.t("wallet.none.body")}</p> : null}
          <div className="actions">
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
            {KNOWN.filter(([name]) => !wallets.some((wallet) => wallet.name === name)).map(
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
        </>
      ) : (
        <Onward key={connected.address} owner={connected.address} go={go} />
      )}
      <p className="note">{i18n.t("wallet.security.note")}</p>
    </>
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
    findOwnerAccounts(rpc, owner).then(
      ([account]) => {
        if (live) {
          go(account === undefined ? { screen: "new" } : { screen: "account", account }, true);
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

/** The header's corner: the connected wallet and a way out of it, or a way to connect. */
export function WalletCorner({ go }: { readonly go: Go }) {
  const i18n = useI18n();
  const { connected } = useWallet();
  return (
    <div className="web-wallet">
      {connected === null ? (
        <Button onClick={() => go({ screen: "connect" })}>{i18n.t("wallet.connect.button")}</Button>
      ) : (
        <>
          <Address address={connected.address} label={i18n.t("wallet.connected.label")} />
          <Button variant="quiet" onClick={() => void disconnect()}>
            {i18n.t("wallet.disconnect.button")}
          </Button>
        </>
      )}
    </div>
  );
}
