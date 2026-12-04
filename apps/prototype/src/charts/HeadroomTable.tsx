/** Headroom as a table: the same numbers as the bars (docs/ux/risk-visualization.md, "Таблица"). */
import { useI18n } from "../app/context.js";
import type { Headroom } from "../model/data.js";
import { boundsOf, headroomRows } from "../view/headroom.js";

export function HeadroomTable({ headroom }: { readonly headroom: Headroom }) {
  const i18n = useI18n();
  const rows = headroomRows(boundsOf(headroom), i18n);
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
            <td>{row.fall}</td>
            <td>{row.rise}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}
