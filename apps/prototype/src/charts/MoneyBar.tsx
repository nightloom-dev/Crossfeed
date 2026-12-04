/**
 * "Where your money is" (docs/ux/risk-visualization.md, "Где деньги"): a thin bar of the
 * assets, earning or not, over the list that carries every number. Debt is a line under
 * the rule, not part of the bar; positions are a block of their own, outside net value:
 * a table where there is room, pairs of "name: value" on a phone.
 */
import { useI18n } from "../app/context.js";
import type { Money } from "../view/account.js";

export function MoneyBar({ money }: { readonly money: Money }) {
  const i18n = useI18n();
  const parts = money.parts.filter((part) => part.share > 0);
  const market = i18n.t("trade.market.label");
  const side = i18n.t("trade.side.label");
  const size = i18n.t("trade.size.label");
  const pnl = i18n.t("trade.position.pnl");
  return (
    <div className="money">
      <div className="money-bar" aria-hidden="true">
        {parts.map((part) => (
          <span
            key={part.id}
            className={`money-part${part.earning ? " is-earning" : ""}`}
            style={{ flexGrow: part.share }}
          />
        ))}
      </div>
      <ul className="money-list">
        {money.parts.map((part) => (
          <li key={part.id} className="money-row">
            <span className={`swatch${part.earning ? " is-earning" : ""}`} aria-hidden="true" />
            <span className="money-label">{part.label}</span>
            <span className="number">{part.amount}</span>
            <span className="money-tag">
              {i18n.t(part.earning ? "money.earning" : "money.idle")}
            </span>
          </li>
        ))}
        <li className="money-row is-debt">
          <span className="swatch is-none" aria-hidden="true" />
          <span className="money-label">{money.debt.label}</span>
          <span className="number">{money.debt.amount}</span>
          <span className="money-tag">{money.debt.rate}</span>
        </li>
        <li className="money-row is-total">
          <span className="swatch is-none" aria-hidden="true" />
          <span className="money-label">{money.netValue.label}</span>
          <span className="number">{money.netValue.amount}</span>
          <span className="money-tag" />
        </li>
      </ul>
      <p className="money-share">{money.earningShare}</p>
      {money.positions.length === 0 ? null : (
        <>
          <h3 className="subheading">{i18n.t("money.positions")}</h3>
          <table className="data-table positions-table wide-only">
            <thead>
              <tr>
                <th scope="col">{market}</th>
                <th scope="col">{side}</th>
                <th scope="col">{size}</th>
                <th scope="col">{pnl}</th>
              </tr>
            </thead>
            <tbody>
              {money.positions.map((position) => (
                <tr key={position.asset}>
                  <th scope="row">{position.asset}</th>
                  <td>{position.side}</td>
                  <td>
                    <span className="nowrap">{position.size}</span>{" "}
                    <span className="secondary nowrap">{position.notional}</span>
                  </td>
                  <td>{position.pnl}</td>
                </tr>
              ))}
            </tbody>
          </table>
          {/* biome-ignore lint/a11y/noRedundantRoles: keeps the list a list once its markers are hidden */}
          <ul className="position-cards narrow-only" role="list">
            {money.positions.map((position) => (
              <li key={position.asset}>
                <dl className="pairs">
                  <div>
                    <dt>{market}</dt>
                    <dd>{position.asset}</dd>
                  </div>
                  <div>
                    <dt>{side}</dt>
                    <dd>{position.side}</dd>
                  </div>
                  <div>
                    <dt>{size}</dt>
                    <dd>
                      <span className="nowrap">{position.size}</span>{" "}
                      <span className="secondary nowrap">{position.notional}</span>
                    </dd>
                  </div>
                  <div>
                    <dt>{pnl}</dt>
                    <dd>{position.pnl}</dd>
                  </div>
                </dl>
              </li>
            ))}
          </ul>
          <p className="note">{i18n.t("money.positions.note")}</p>
        </>
      )}
    </div>
  );
}
