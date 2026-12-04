/**
 * An account without a strategy: a wallet that has not opened one, or an account after
 * "close everything". Every account screen says so the same way, with the two ways on.
 */
import { useI18n } from "../app/context.js";
import { ButtonLink } from "../components/Button.js";
import { Card } from "../components/Card.js";
import { useHref } from "../shell/nav.js";

export function EmptyAccount() {
  const i18n = useI18n();
  const href = useHref();
  return (
    <Card title={i18n.t("account.empty.title")} className="card-empty">
      <p>{i18n.t("account.empty.body")}</p>
      <div className="actions">
        <ButtonLink variant="primary" href={href({ screen: "strategies" })}>
          {i18n.t("account.openStrategy.button")}
        </ButtonLink>
        <ButtonLink href={href({ screen: "deposit" })}>
          {i18n.t("account.deposit.button")}
        </ButtonLink>
      </div>
    </Card>
  );
}
