import type { ReactNode } from "react";

export interface Column<Row> {
  key: string;
  header: string;
  align?: "left" | "right";
  render: (row: Row) => ReactNode;
}

/**
 * Shared table (.dw-table) with horizontal scrolling on small screens.
 * `aligned` gives fixed column widths (a wide first column, the rest equal), so
 * tables in cards stacked on one page line up column by column.
 */
export function DataTable<Row>({
  caption,
  columns,
  rows,
  rowKey,
  aligned = false,
}: {
  caption: string;
  columns: Column<Row>[];
  rows: Row[];
  rowKey: (row: Row) => string;
  aligned?: boolean;
}) {
  return (
    <div className="dw-table-wrap">
      <table className={aligned ? "dw-table dw-table--aligned" : "dw-table"}>
        <caption className="dw-visually-hidden">{caption}</caption>
        <thead>
          <tr>
            {columns.map((column) => (
              <th key={column.key} scope="col" className={column.align === "right" ? "dw-text-right" : undefined}>
                {column.header}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <tr key={rowKey(row)}>
              {columns.map((column) => (
                <td key={column.key} className={column.align === "right" ? "dw-text-right" : undefined}>
                  {column.render(row)}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
