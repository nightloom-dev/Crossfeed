/**
 * Banners (docs/ux/design-system.md, "Баннер"): the account's and the venues' state, most
 * urgent first. Two show, the rest fold into "N more messages". Priorities 1–3 stay until
 * their cause is gone; the others can be hidden. A banner that appears while the page is
 * open is announced, at once for priorities 1–2; those present at load read as text.
 */
import { type ReactNode, useEffect, useEffectEvent, useId, useRef, useState } from "react";
import { lastUpdate, useCurrent } from "../app/account.js";
import { useI18n, useNow, usePrototype } from "../app/context.js";
import { useAnnounce } from "../components/Announcer.js";
import { Button, ButtonLink } from "../components/Button.js";
import { Icon } from "../components/Icon.js";
import { type BannerView, bannersFor } from "../view/account.js";
import { useHref } from "./nav.js";

type BannerId = BannerView["id"];

/** How many banners show before the rest fold. */
const SHOWN = 2;

export function Banners() {
  const { scenario, session, route, navigate } = usePrototype();
  const i18n = useI18n();
  const now = useNow();
  const href = useHref();
  const announce = useAnnounce();
  const { state } = useCurrent();
  const banners = bannersFor(
    {
      state,
      settings: scenario.settings,
      degraded: route.degraded,
      staleSince: route.stale ? lastUpdate(session, now, true) : null,
      pendingDue: session.pending?.due ?? null,
      now,
    },
    i18n,
  );
  const [dismissed, setDismissed] = useState<ReadonlySet<BannerId>>(() => new Set());
  const [expanded, setExpanded] = useState(false);

  // Announce newcomers; a hidden banner whose cause is gone shows again if it comes back.
  // The set of banners drives the effect: their texts change with the clock, their ids don't.
  const ids = banners.map((banner) => banner.id).join(" ");
  const seen = useRef<ReadonlySet<string> | null>(null);
  const announceNewcomers = useEffectEvent((before: ReadonlySet<string>) => {
    for (const banner of banners) {
      if (!before.has(banner.id)) {
        announce(
          [banner.title, banner.body].filter((part) => part !== null).join(". "),
          banner.priority <= 2 ? "assertive" : "polite",
        );
      }
    }
  });
  useEffect(() => {
    const present: ReadonlySet<string> = new Set(ids === "" ? [] : ids.split(" "));
    const before = seen.current;
    seen.current = present;
    if (before === null) {
      return;
    }
    announceNewcomers(before);
    setDismissed((hidden) => {
      const kept = [...hidden].filter((id) => present.has(id));
      return kept.length === hidden.size ? hidden : new Set(kept);
    });
  }, [ids]);

  const visible = banners.filter((banner) => !dismissed.has(banner.id));
  if (visible.length === 0) {
    return null;
  }
  const shown = expanded ? visible : visible.slice(0, SHOWN);
  const folded = visible.length - SHOWN;

  const actionOf = (banner: BannerView): ReactNode => {
    switch (banner.id) {
      case "noRemedy":
        return (
          <ButtonLink href={href({ screen: "deposit" })}>
            {i18n.t("account.deposit.button")}
          </ButtonLink>
        );
      case "stale":
        return (
          <Button onClick={() => navigate({ stale: false })}>
            {i18n.t("common.refresh.button")}
          </Button>
        );
      case "pending":
        return (
          <ButtonLink href={href({ screen: "autopilot", section: "pending" })}>
            {i18n.t("common.details.button")}
          </ButtonLink>
        );
      default:
        return null;
    }
  };

  return (
    <section className="banners" aria-label={i18n.t("banner.region.label")}>
      {shown.map((banner) => (
        <Banner
          key={banner.id}
          banner={banner}
          action={actionOf(banner)}
          onDismiss={() => setDismissed((hidden) => new Set(hidden).add(banner.id))}
        />
      ))}
      {folded > 0 ? (
        <button
          type="button"
          className="button button-quiet banners-more"
          aria-expanded={expanded}
          onClick={() => setExpanded(!expanded)}
        >
          <Icon name="chevron" />
          <span>
            {expanded
              ? i18n.t("common.hideDetails.button")
              : i18n.t("banner.more", { count: folded })}
          </span>
        </button>
      ) : null}
    </section>
  );
}

function Banner({
  banner,
  action,
  onDismiss,
}: {
  readonly banner: BannerView;
  readonly action: ReactNode;
  readonly onDismiss: () => void;
}) {
  const i18n = useI18n();
  const titleId = useId();
  const closeId = useId();
  return (
    <div className={`banner tone-${banner.tone}`}>
      <Icon name={banner.tone} size={20} />
      <div className="banner-text">
        <p className="banner-title" id={titleId}>
          {banner.title}
        </p>
        {banner.body === null ? null : <p className="banner-body">{banner.body}</p>}
        {action === null ? null : <div className="banner-action">{action}</div>}
      </div>
      {banner.dismissible ? (
        <button
          type="button"
          id={closeId}
          className="icon-button banner-close"
          aria-labelledby={`${closeId} ${titleId}`}
          onClick={onDismiss}
        >
          <Icon name="close" />
          <span className="visually-hidden">{i18n.t("common.close.button")}</span>
        </button>
      ) : null}
    </div>
  );
}
