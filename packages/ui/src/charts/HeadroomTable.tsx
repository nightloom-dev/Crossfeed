/** Headroom as a table: the same numbers as the bars (docs/ux/risk-visualization.md, "Таблица"). */
import type { Headroom } from "@ballast/sdk/risk";
import { useI18n } from "../i18n.js";
import { type AloneLabel, boundsOf, headroomRows, type Today } from "../view/headroom.js";

export function HeadroomTable({
  headroom,
  alone = "alone",
  today = null,
  cut = {},
}: {
  readonly headroom: Headroom;
  readonly alone?: AloneLabel;
  /** The reader's own position today, as the first row. */
  readonly today?: Today | null;
  /**
   * The portfolio's cell on a side where its headroom ends with the autopilot cutting the
   * hedge, not with a liquidation: the number alone would read as one.
   */
  readonly cut?: Partial<Record<"fall" | "rise", string>>;
}) {
  const i18n = useI18n();
  const rows = headroomRows(boundsOf(headroom), i18n, alone, today);
  return (
    <table className="data-table headroom-table">
      <thead>
        <tr>
          <td />
          <th scope="col">{i18n.t("headroom.table.fall.label")}</th>
          <th scope="col">{i18n.t("headroom.table.rise.label")}</th>
        </tr>
      </thead>
      <tbody>
        {rows.map((row) => (
          <tr key={row.id}>
            <th scope="row">{row.label}</th>
            <td>{(row.id === "portfolio" ? cut.fall : undefined) ?? row.fall}</td>
            <td>{(row.id === "portfolio" ? cut.rise : undefined) ?? row.rise}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}
