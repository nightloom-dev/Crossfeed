/**
 * The header's corner (`docs/ux/information-architecture.md`, «Навигация»): a way to connect
 * a wallet, or the connected one as a menu. Its own module: the connection screen loads
 * when it is opened, this is on every page.
 */
import { shortAddress } from "@ballast/copy";
import { Button, Icon, useAnnounce, useI18n } from "@ballast/ui";
import type { Address as SolanaAddress } from "@solana/kit";
import { useEffect, useId, useRef, useState } from "react";
import { formatRoute, type Route } from "./route.js";
import type { Go } from "./screens/parts.js";
import { disconnect, useWallet } from "./wallet.js";

/**
 * The header's corner: a way to connect, or the connected wallet as a menu — the owner's
 * account, the address to copy, and a way out of the wallet.
 */
export function WalletCorner({
  go,
  mine,
  helpInMenu,
}: {
  readonly go: Go;
  /** The connected owner's account, once found. */
  readonly mine: SolanaAddress | null;
  /** The phone's bottom bar holds an account's tabs, not the help: the menu has it. */
  readonly helpInMenu: boolean;
}) {
  const i18n = useI18n();
  const announce = useAnnounce();
  const { connected } = useWallet();
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const toggle = useRef<HTMLButtonElement>(null);
  const menu = useId();

  useEffect(() => {
    if (!open) {
      return undefined;
    }
    const away = (event: Event) => {
      if (!(event.target instanceof Node && box.current?.contains(event.target))) {
        setOpen(false);
      }
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setOpen(false);
        toggle.current?.focus();
      }
    };
    // The bar that opened the menu scrolls away on a phone: the menu goes with it.
    const scrolled = () => setOpen(false);
    document.addEventListener("pointerdown", away);
    document.addEventListener("focusin", away);
    document.addEventListener("keydown", onKey);
    window.addEventListener("scroll", scrolled, { passive: true });
    return () => {
      window.removeEventListener("scroll", scrolled);
      document.removeEventListener("pointerdown", away);
      document.removeEventListener("focusin", away);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  if (connected === null) {
    return (
      <div className="web-wallet">
        <Button id={`${menu}-connect`} onClick={() => go({ screen: "connect" })}>
          {i18n.t("wallet.connect.button")}
        </Button>
      </div>
    );
  }
  const short = shortAddress(connected.address);
  const copy = async () => {
    setOpen(false);
    toggle.current?.focus();
    try {
      await navigator.clipboard.writeText(connected.address);
    } catch {
      // The clipboard can be off limits: nothing is copied.
      return;
    }
    announce(i18n.t("common.copied"));
  };
  return (
    <div className="web-wallet" ref={box}>
      <button
        ref={toggle}
        type="button"
        className="button button-regular wallet-toggle"
        aria-expanded={open}
        aria-controls={menu}
        aria-label={i18n.t("wallet.menu.label", { address: short })}
        title={connected.address}
        onClick={() => setOpen((was) => !was)}
      >
        <span className="wallet-dot" aria-hidden="true" />
        <code className="address-text">{short}</code>
        <Icon name="chevron" />
      </button>
      <ul id={menu} className="wallet-menu" hidden={!open}>
        {mine === null ? null : (
          <li>
            <MenuLink
              to={{ screen: "account", account: mine }}
              icon="overview"
              label={i18n.t("nav.mine")}
              go={(to) => {
                setOpen(false);
                go(to);
              }}
            />
          </li>
        )}
        {/* On a phone the account's tabs leave no room for the help: it is here. */}
        {helpInMenu ? (
          <li className="wallet-menu-help">
            <MenuLink
              to={{ screen: "help" }}
              icon="info"
              label={i18n.t("nav.help")}
              go={(to) => {
                setOpen(false);
                go(to);
              }}
            />
          </li>
        ) : null}
        <li>
          <button type="button" onClick={() => void copy()}>
            <Icon name="copy" />
            <span>{i18n.t("wallet.copy.button")}</span>
          </button>
        </li>
        <li>
          <button
            type="button"
            onClick={() => {
              setOpen(false);
              void disconnect();
              // The menu is gone with the wallet: focus goes to the button that takes its place.
              requestAnimationFrame(() => document.getElementById(`${menu}-connect`)?.focus());
              announce(i18n.t("wallet.disconnected"));
            }}
          >
            <Icon name="close" />
            <span>{i18n.t("wallet.disconnect.short.button")}</span>
          </button>
        </li>
      </ul>
    </div>
  );
}

/** A page of the site in the menu: a link, which the router follows in place. */
function MenuLink({
  to,
  icon,
  label,
  go,
}: {
  readonly to: Route;
  readonly icon: "overview" | "info";
  readonly label: string;
  readonly go: (to: Route) => void;
}) {
  return (
    <a
      href={formatRoute(to)}
      onClick={(event) => {
        if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) {
          return;
        }
        event.preventDefault();
        go(to);
      }}
    >
      <Icon name={icon} />
      <span>{label}</span>
    </a>
  );
}
