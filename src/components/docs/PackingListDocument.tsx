import { Fragment } from "react";
import { CompanyLetterhead } from "@/components/docs/CompanyLetterhead";
import { printFooterCss, printStripCss } from "@/lib/print/strip-style";
import { serialWriteInCount, totalPiecesText, type AttachmentSheet } from "@/lib/print/attachment";
import { QR_CAPTION } from "@/lib/print/qr";

/**
 * S-64: packing list & delivery details attachment sheet.
 * Never called a Delivery Receipt or Sales Invoice. The two disclaimer
 * lines are part of the document, not a toolbar note.
 *
 * Print redesign (owner-approved mock v2, 2026-11-09): the sheet uses the
 * same design system as the professional documents — letterhead once in
 * flow, title + DR number block, meta strip, party boxes, the dark items
 * table, a Received by signatory block, the disclaimer box, and the
 * shared footer row. Page 2+ carry the v10 margin-box strip. The
 * policies URL prints once, inside the version line — the old bare-URL
 * line duplicated it (same rule as the professional documents since v8).
 * Received by is a signatory now, not a meta row: the receiver signs
 * this sheet, and when the receipt is already recorded the printed name
 * and the delivery date stand as the signature, like the other prints.
 * The block carries the mock v2 fields (printed name, designation,
 * date & time) plus a condition-of-goods line (2026-11-21 ruling), so
 * the signed sheet stands as proof of delivery.
 */
export function PackingListDocument({ sheet }: { sheet: AttachmentSheet }) {
  return (
    <article className="print-page pp-doc-root" aria-label={`Packing list attachment for DR ${sheet.drNumber}`}>
      <style>
        {printStripCss(`Packing list · ${sheet.drNumber}`.toUpperCase()) +
          "\n" +
          printFooterCss(sheet.footerLine, sheet.footerMark)}
      </style>
      <header className="pp-head">
        <CompanyLetterhead company={sheet.company} />
      </header>

      <div className="pp-title-block">
        <div>
          <h1>
            <span className="pp-title-pixel" aria-hidden="true" />
            Packing List
          </h1>
          <div className="pp-title-sub">&amp; Delivery Details</div>
        </div>
        <div className="pp-docnum">
          <div className="pp-docnum-label">Attachment to DR No.</div>
          <div className="pp-docnum-value">{sheet.drNumber}</div>
          <div className="pp-docnum-sub">Sales Invoice No. {sheet.siNumbers}</div>
        </div>
      </div>

      <div className="pp-meta-strip">
        <div className="pp-meta-cell">
          <div className="pp-meta-label">Sales order</div>
          <div className="pp-meta-value">{sheet.salesOrderNumber}</div>
        </div>
        <div className="pp-meta-cell">
          <div className="pp-meta-label">Delivery date</div>
          <div className="pp-meta-value">{sheet.deliveryDate}</div>
        </div>
        {sheet.quoteNumber ? (
          <div className="pp-meta-cell">
            <div className="pp-meta-label">Quote no.</div>
            <div className="pp-meta-value">{sheet.quoteNumber}</div>
          </div>
        ) : null}
        {sheet.buyerPoNumber ? (
          <div className="pp-meta-cell">
            <div className="pp-meta-label">Buyer PO no.</div>
            <div className="pp-meta-value">{sheet.buyerPoNumber}</div>
          </div>
        ) : null}
      </div>

      {sheet.codCollectionLine ? (
        <section className="pp-notes">
          <div className="pp-note-row">
            <span className="pp-label-inline">Collect on delivery (COD): </span>
            <span className="pp-pre">{sheet.codCollectionLine}</span>
          </div>
        </section>
      ) : null}

      <section className="pp-party-grid" aria-label="Customer and delivery address">
        <div className="pp-party-box">
          <div className="pp-label">Customer</div>
          <div className="pp-strong">{sheet.customerName}</div>
          {sheet.contactName ? (
            <div>
              <span className="pp-label-inline">Attn: </span>
              {sheet.contactName}
              {sheet.contactPhone ? <span className="pp-party-contact-bits"> · {sheet.contactPhone}</span> : null}
            </div>
          ) : null}
        </div>
        <div className="pp-party-box">
          <div className="pp-label">Delivery address</div>
          {sheet.customerAddress ? (
            <div className="pp-pre">{sheet.customerAddress}</div>
          ) : (
            <div className="pp-faint">—</div>
          )}
        </div>
      </section>

      <table className="pp-items" aria-label="Packed items">
        <thead>
          <tr>
            <th className="pp-n">#</th>
            <th className="pp-desc">Item</th>
            <th className="num pp-qty">Qty</th>
            <th>Serial numbers</th>
          </tr>
        </thead>
        <tbody>
          {sheet.items.map((item, i) => (
            <tr key={i}>
              <td className="pp-n">{i + 1}</td>
              <td className="pp-desc">
                <div className={item.isLot ? "pp-pre pp-lot-title" : "pp-pre"}>{item.description}</div>
                {/* D18: catalog identity (SKU · brand · model) as a muted
                    sub-line, so the receiver can match the physical item
                    to the catalog. Free-text lines carry no meta. */}
                {item.meta ? <div className="pp-item-detail">{item.meta}</div> : null}
                {item.note ? <div className="pp-item-detail pp-pre">{item.note}</div> : null}
                {item.isLot
                  ? item.parts.map((p, j) => (
                      <Fragment key={j}>
                        <div className="pp-item-detail pp-pre">
                          {p.description} · {p.qty}
                        </div>
                        {p.meta ? <div className="pp-item-detail">{p.meta}</div> : null}
                      </Fragment>
                    ))
                  : null}
              </td>
              <td className="num pp-qty">{item.qty}</td>
              <td className="pp-serial-cell">
                {item.serials.length ? item.serials.join(", ") : null}
                {/* Task 8.2 (findings 168/198): ruled write-in lines for
                    the serials that were not recorded, so they can be
                    written in by hand at delivery. Fully recorded
                    lines carry none and print exactly as before. */}
                {serialWriteInCount(item) > 0 ? (
                  <div className="pp-serial-writein" aria-label="Space to write in serial numbers by hand">
                    {Array.from({ length: serialWriteInCount(item) }, (_, k) => (
                      <div key={k} className="pp-serial-writein-line" aria-hidden="true" />
                    ))}
                  </div>
                ) : null}
              </td>
            </tr>
          ))}
        </tbody>
        <tfoot>
          <tr>
            <th colSpan={2}>Total pieces</th>
            <th className="num pp-qty">{totalPiecesText(sheet.items)}</th>
            <td aria-hidden="true" />
          </tr>
        </tfoot>
      </table>

      {sheet.warrantyNotes ? (
        <section className="pp-notes">
          <div className="pp-note-row">
            <span className="pp-label-inline">Warranty: </span>
            <span className="pp-pre">{sheet.warrantyNotes}</span>
          </div>
        </section>
      ) : null}


      <div className="pp-disclaimer">
        <p>{sheet.packingDisclaimer}</p>
        <p>{sheet.inputTaxDisclaimer}</p>
      </div>

      <section className="pp-signatories" aria-label="Signatures">
        <div className="pp-signatory">
          <div className="pp-sign-role">Received by</div>
          <div className="pp-sign-line" aria-hidden="true" />
          {/* Mock v2 fields (2026-11-21 ruling): the receiver's printed
              name, designation and the date & time of receipt are
              labelled write-in fields, so the sheet stands as proof of
              delivery. When the receipt is already recorded, the
              recorded name and the delivery date fill them in. All
              fields stay optional — this is print layout only. */}
          <div className="pp-sign-field">
            <span className="pp-label-inline">Printed name: </span>
            {sheet.receivedBy ?? ""}
          </div>
          <div className="pp-sign-field">
            <span className="pp-label-inline">Designation: </span>
          </div>
          <div className="pp-sign-field">
            <span className="pp-label-inline">{"Date & time: "}</span>
            {sheet.receivedBy ? sheet.deliveryDate : ""}
          </div>
        </div>
      </section>

      <p className="pp-received-condition">
        Received in good condition unless noted here: <span className="pp-condition-line" aria-hidden="true" />
      </p>

      <footer className="pp-foot">
        <div className="pp-foot-left">
          <p className="pp-faint pp-gen-note" style={{ marginTop: 0 }}>
            Computer-generated. Always issued with the manual BIR DR/SI.
          </p>
          <div className="pp-version-line pp-faint">{sheet.versionLine}</div>
        </div>
        <div className="pp-page-num" aria-hidden="true" />
        <div className="pp-qr-wrap">
          <div
            className="pp-qr"
            role="img"
            aria-label="QR code to policies"
            dangerouslySetInnerHTML={{ __html: sheet.qrSvg }}
          />
          <div className="pp-qr-cap">{QR_CAPTION}</div>
        </div>
      </footer>
    </article>
  );
}
