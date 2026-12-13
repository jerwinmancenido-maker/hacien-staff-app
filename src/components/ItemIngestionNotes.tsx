import { listIngestionNotes } from "@/lib/pricelist/ingestion-notes";

/**
 * The standing ingestionPriceNote markers on an Item (typed-product
 * plan §11 G-2): when a pricelist ingestion had price data for this
 * product but could not write it onto the website listing — the listing
 * was already priced, or there is no listing record — the data waits
 * here, in plain words, for the person doing the pick-and-price pass.
 * Display only; clearing a note is that pass's act, not this panel's.
 */
export async function ItemIngestionNotes({ itemId }: { itemId: string }) {
  let notes: Awaited<ReturnType<typeof listIngestionNotes>> = [];
  try {
    notes = await listIngestionNotes(itemId);
  } catch {
    return null; // the panel must never take the Item page down
  }
  if (!notes.length) return null;
  return (
    <div style={{ marginTop: 12 }}>
      <p className="small" style={{ marginBottom: 4 }}>
        <strong>Pricelist prices waiting for review</strong>
      </p>
      <ul className="small faint" style={{ margin: 0, paddingLeft: 18 }}>
        {notes.map(({ note, at }, i) => (
          <li key={`${note.batchId}-${i}`}>
            {note.figure ? `₱${Number(note.figure).toLocaleString("en-PH", { minimumFractionDigits: 2 })}` : "No usable price"}{" "}
            ({note.priceState === "ON_QUOTATION" ? "on quotation" : note.priceState.toLowerCase()}) from the{" "}
            {note.vendorBrand} list of {note.supplierCode}, noted{" "}
            {at.toLocaleDateString("en-PH", { year: "numeric", month: "short", day: "numeric" })} — not on the website
            listing; use it at the price pass, or leave it standing.
          </li>
        ))}
      </ul>
    </div>
  );
}
