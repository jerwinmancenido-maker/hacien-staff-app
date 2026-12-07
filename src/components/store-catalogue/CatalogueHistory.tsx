// The Change history panel on the catalogue edit page (PR 4;
// catalogue plan §4.3 + §3.7): the record's AuditLog rows, newest
// first, human labels, old → new per change. The rows arrive already
// shaped by src/lib/store-catalogue/history.ts, which applies the
// shared audit-render strip at the data level — a restricted field
// (the committed source, below edit_data) renders as a restricted
// entry here: the change is visible, its value never is.

import { formatDateTime } from "@/lib/format";
import type { HistoryRow } from "@/lib/store-catalogue/history";

function EntryLine({ entry }: { entry: HistoryRow["entries"][number] }) {
  if (entry.restricted) {
    return (
      <tr>
        <th style={{ textAlign: "left", verticalAlign: "top" }}>{entry.label}</th>
        <td>
          <em>Restricted — you need Edit data access to see this value.</em>
        </td>
      </tr>
    );
  }
  return (
    <tr>
      <th style={{ textAlign: "left", verticalAlign: "top" }}>{entry.label}</th>
      <td>
        {entry.before != null && entry.after != null ? (
          <>
            {entry.before} <span aria-hidden="true">→</span> {entry.after}
          </>
        ) : entry.after != null ? (
          entry.after
        ) : (
          <>{entry.before} (removed)</>
        )}
      </td>
    </tr>
  );
}

export function CatalogueHistory({ rows, truncated = false }: { rows: HistoryRow[]; truncated?: boolean }) {
  return (
    <div>
      <h2>Change history</h2>
      {truncated && <p className="small faint">Showing the latest 200 changes — this record has older changes that are not shown here.</p>}
      {rows.length === 0 ? (
        <p className="small faint">No changes recorded yet.</p>
      ) : (
        <div style={{ display: "flex", flexDirection: "column", gap: 16 }}>
          {rows.map((row) => (
            <div key={row.id}>
              <p className="small" style={{ marginTop: 0, marginBottom: 4 }}>
                <strong>{row.actorName ?? "System"}</strong> {row.actionLabel} · {formatDateTime(row.at)}
              </p>
              {row.entries.length > 0 ? (
                <table className="list" aria-label="Changes in this entry">
                  <tbody>
                    {row.entries.map((entry, i) => (
                      <EntryLine key={`${row.id}-${i}`} entry={entry} />
                    ))}
                  </tbody>
                </table>
              ) : (
                <p className="small faint" style={{ margin: 0 }}>
                  No field changes recorded.
                </p>
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
