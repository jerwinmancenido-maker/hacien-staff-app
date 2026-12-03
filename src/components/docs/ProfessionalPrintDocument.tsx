// Shared professional A4/Letter print layout for every printable document.
// Customer docs must never show supplier costs/margins; supplier docs must never
// show customer selling prices. Tax wording comes only from lib/print/tax-wording.

import { Fragment } from "react";
import { formatPeso } from "@/lib/format";
import { HIDE_STATUS_ON_PRINT } from "@/lib/print/tax-wording";
import { watermarkImageSrc } from "@/lib/print/watermark-image";
import { CompanyLetterhead } from "@/components/docs/CompanyLetterhead";
import { PrintHeaderRepeat } from "@/components/docs/PrintHeaderRepeat";
import { printFooterCss, printStripCss } from "@/lib/print/strip-style";
import { THANK_YOU } from "@/lib/print/tax-wording";
import { printablePersonName, printablePosition } from "@/lib/print/signatory";
import { POLICY_VERSION_LINE } from "@/lib/print/policies";
import { QR_CAPTION } from "@/lib/print/qr";
import { getQuoteSoTermsPoints, TERMS_AND_CONDITIONS_HEADING } from "@/lib/print/terms-block";
import type { ProfessionalPrintModel, PrintSignatory } from "@/lib/print/types";

const qty = (q: string) => q.replace(/\.00$/, "");

function PartyBoxes({ party, kind, hideCounterpartyTin = false }: { party: ProfessionalPrintModel["party"]; kind: ProfessionalPrintModel["kind"]; hideCounterpartyTin?: boolean }) {
  const customerDoc = kind === "quote" || kind === "sales_order" || kind === "billing" || kind === "collection" || kind === "customer_statement";
  if (!customerDoc) {
    return (
      <section className="pp-party-grid" aria-label={party.label}>
        <div className="pp-party-box">
          <div className="pp-label">{party.label}</div>
          <div className="pp-strong">{party.name}</div>
          {party.contactPerson && (
            <div>
              <span className="pp-label-inline">Attn: </span>
              {party.contactPerson}
              {(party.phone || party.email) && (
                <span className="pp-party-contact-bits">
                  {" "}
                  · {[party.phone, party.email].filter(Boolean).join(" · ")}
                </span>
              )}
            </div>
          )}
          {party.billingAddress && <div className="pp-pre">{party.billingAddress}</div>}
          {!hideCounterpartyTin && party.tin && <div>TIN {party.tin}</div>}
        </div>
        {/* F19: a supplier statement has no delivery address — don't print an empty Deliver to box. */}
        {(party.deliveryAddress || kind !== "supplier_statement") && (
          <div className="pp-party-box">
            <div className="pp-label">Deliver to</div>
            {party.deliveryAddress ? <div className="pp-pre">{party.deliveryAddress}</div> : <div className="pp-faint">—</div>}
          </div>
        )}
      </section>
    );
  }

  return (
    <section className="pp-party-grid" aria-label="Bill to and Deliver to">
      <div className="pp-party-box">
        <div className="pp-label">Bill to</div>
        <div className="pp-strong">{party.name}</div>
        {party.contactPerson && (
          <div>
            <span className="pp-label-inline">Attn: </span>
            {party.contactPerson}
            {(party.phone || party.email) && (
              <span className="pp-party-contact-bits"> · {[party.phone, party.email].filter(Boolean).join(" · ")}</span>
            )}
          </div>
        )}
        {party.billingAddress && <div className="pp-pre">{party.billingAddress}</div>}
        {!hideCounterpartyTin && party.tin && <div>TIN {party.tin}</div>}
      </div>
      {/* F19: a customer statement spans many orders — no single delivery address, so no empty Deliver to box. */}
      {(party.deliveryAddress || kind !== "customer_statement") && (
        <div className="pp-party-box">
          <div className="pp-label">Deliver to</div>
          {party.deliveryAddress ? (
            <>
              {/* Customer name heads the delivery block too (owner-approved
                  print redesign 2026-11-09) — a bare address read as
                  unfinished next to the full Bill to block. */}
              <div className="pp-strong">{party.name}</div>
              <div className="pp-pre">{party.deliveryAddress}</div>
            </>
          ) : (
            <div className="pp-faint">—</div>
          )}
        </div>
      )}
    </section>
  );
}

function SignatoryBlock({ signatories }: { signatories: PrintSignatory[] }) {
  return (
    <section className="pp-signatories" aria-label="Signatures">
      {signatories.map((s) => {
        const name = printablePersonName(s.name);
        const position = printablePosition(s.position);
        return (
          <div key={s.role} className="pp-signatory">
            {/* Role label on top, then the signature area, then the name
                (print redesign v8, owner-approved 2026-11-09). */}
            <div className="pp-sign-role">{s.role}</div>
            {s.signatureUrl ? (
              // eslint-disable-next-line @next/next/no-img-element
              <img src={s.signatureUrl} alt="" aria-hidden="true" style={{ maxHeight: 56, marginBottom: 2 }} />
            ) : null}
            {/* A signature line only where a hand signs: Conforme (the customer
                signs to accept) and Received by (someone signs to acknowledge
                receipt — on most documents the name is blank, so there is
                nothing printed to stand as the signature). Prepared by /
                Approved by are electronically generated — the printed name
                (plus the uploaded signature image when the person has one)
                is the signature, so a blank line would look unsigned
                (owner 2026-11-07). The blank slot keeps the role labels
                aligned with the lined ones. */}
            <div
              className={
                s.role === "Conforme" || s.role === "Received by"
                  ? "pp-sign-line"
                  : "pp-sign-line pp-sign-line--blank"
              }
              aria-hidden="true"
            />
            <div className="pp-sign-name">{name ?? "\u00a0"}</div>
            {s.role === "Prepared by" && <div className="pp-sign-position">{position ?? "\u00a0"}</div>}
            {s.role === "Conforme" && (
              <>
                <div className="pp-sign-name-hint">Printed name</div>
                <div className="pp-sign-date">Date</div>
              </>
            )}
            {/* The "Date" label belongs with a value: hand-sign roles
                (Received by) keep it as a write-in prompt; system roles
                (Prepared by / Approved by) show it only when the model
                carries the date — a bare label over a blank is a defect
                (owner-flagged on PO prints, 2026-11-09). */}
            {s.role !== "Conforme" && s.role !== "Prepared by" && s.role !== "Approved by" && (
              <div className="pp-sign-date">Date</div>
            )}
            {(s.role === "Prepared by" || s.role === "Approved by") && s.date && (
              <div className="pp-sign-date">Date</div>
            )}
            {s.date ? <div className="pp-sign-date">{s.date}</div> : null}
          </div>
        );
      })}
    </section>
  );
}

export function ProfessionalPrintDocument({ doc, hideCounterpartyTin = false }: { doc: ProfessionalPrintModel; /** S-58: true hides the counterparty TIN line (view-only users). The company's own TIN stays. */ hideCounterpartyTin?: boolean }) {
  const isQuoteOrSo = doc.kind === "quote" || doc.kind === "sales_order";
  const termsBlock =
    doc.termsBlock !== undefined
      ? doc.termsBlock
      : isQuoteOrSo
        ? getQuoteSoTermsPoints(null, undefined, doc.kind === "sales_order" ? "sales_order" : "quote")
        : null;
  const versionLine =
    doc.versionLine !== undefined
      ? doc.versionLine
      : isQuoteOrSo
        ? POLICY_VERSION_LINE
        : null;
  const unitLabel = doc.unitPriceLabel ?? "Unit price";
  const hideAmounts = !!doc.hideLineAmounts;
  const hideStatus = doc.hideStatus ?? HIDE_STATUS_ON_PRINT.has(doc.kind);
  // Statements have no document number — the "number" is the party name, so
  // the label names the party instead of claiming it is a number (owner 2026-11-07).
  const numberLabel =
    doc.kind === "quote"
      ? "Quote no."
      : doc.kind === "sales_order"
        ? "SO no."
        : doc.kind === "billing"
          ? "Sales Invoice no."
          : doc.kind === "customer_statement"
            ? "Customer"
            : doc.kind === "supplier_statement"
              ? "Supplier"
              : "No.";

  // Print redesign v10 (owner-approved 2026-11-09): the identity strip
  // lives in the @page top margin box (see the emitted <style> below and
  // @page pp-doc in globals.css) and is suppressed on page 1, so nothing
  // prints twice on the same page — the v8 in-flow thead strip repeated
  // identically on every page, duplicating the title block on page 1.
  // Statements have no document number: their strip is the title only.
  const stripText = (doc.number === doc.party.name ? doc.title : `${doc.title} · ${doc.number}`).toUpperCase();

  return (
    <article
      className={`pp-page pp-doc-root pp-paper-${doc.paperSize.toLowerCase()}`}
      aria-label={`${doc.title} ${doc.number}`}
      data-print-kind={doc.kind}
    >
      <style>
        {printStripCss(stripText) +
          (doc.pageFooterLine != null
            ? "\n" + printFooterCss(doc.pageFooterLine, doc.pageFooterMark ?? "")
            : "")}
      </style>
      {doc.watermark && (
        // Findings 51/214 (task 5.4): the stamp is image content, never a
        // text node — it stays out of the PDF text layer and the
        // .pp-watermark rule paints it behind the document content.
        // eslint-disable-next-line @next/next/no-img-element
        <img
          className="pp-watermark"
          aria-hidden="true"
          alt=""
          src={watermarkImageSrc(doc.watermark)}
        />
      )}

      {/* The letterhead rides in the PrintHeaderRepeat thead, so it prints
          at the top of EVERY page (owner 2026-11-10, restoring his
          2026-11-07 rule "every page should have a header" for the
          professional documents too — the v8/v10 strip-only exception left
          page 2+ with no header and he called it unprofessional). The
          thead renders in flow on page 1, so page 1 is unchanged: no
          duplication (the in-flow copy below is gone — this IS the only
          letterhead). The margin-box strip stays: it carries the document
          title + number, which the letterhead does not. The document
          number sits in its own editorial block beside the title;
          date/status/meta form a strip under the title. */}
      <PrintHeaderRepeat
        header={
          <header className="pp-head">
            <CompanyLetterhead company={doc.company} />
          </header>
        }
      >
      <div className="pp-title-block">
        <h1>
          <span className="pp-title-pixel" aria-hidden="true" />
          {doc.title}
        </h1>
        <div className="pp-docnum">
          <div className="pp-docnum-label">{numberLabel}</div>
          <div className="pp-docnum-value">{doc.number}</div>
        </div>
      </div>

      <div className="pp-meta-strip">
        <div className="pp-meta-cell">
          <div className="pp-meta-label">Date</div>
          <div className="pp-meta-value">{doc.date}</div>
        </div>
        {hideStatus ? null : (
          <div className="pp-meta-cell pp-status-row">
            <div className="pp-meta-label">Status</div>
            <div className="pp-meta-value">{doc.status}</div>
          </div>
        )}
        {doc.meta.map((m) => (
          <div className="pp-meta-cell" key={`${m.label}-${m.value}`}>
            <div className="pp-meta-label">{m.label}</div>
            <div className="pp-meta-value">{m.value}</div>
          </div>
        ))}
      </div>

      <PartyBoxes party={doc.party} kind={doc.kind} hideCounterpartyTin={hideCounterpartyTin} />

      {doc.subject?.trim() ? (
        <p className="pp-subject">
          <span className="pp-label-inline">Subject: </span>
          <span className="pp-subject-value">{doc.subject.trim()}</span>
        </p>
      ) : null}

      {doc.items && (
        <table className={doc.kind === "quote" || doc.kind === "sales_order" ? "pp-items pp-items-bordered" : "pp-items"}>
          <thead>
            <tr>
              <th className="pp-n">#</th>
              <th className="pp-desc">Description</th>
              <th className="num pp-qty">Qty</th>
              <th className="pp-unit">Unit</th>
              {!hideAmounts && <th className="num">{unitLabel}</th>}
              {!hideAmounts && <th className="num">Amount</th>}
            </tr>
          </thead>
          <tbody>
            {doc.items.map((i, n) => {
              const comps = i.components ?? [];
              // Quotations print a lot as ONE row — the lot's own name,
              // qty "1 lot", the price on the lot alone (Jerwin's standing
              // lot rule; 2026-11-21 ruling supersedes the 2026-11-09 block
              // design below for quotes). The components never print on a
              // quotation; they belong on the packing list. Sales orders
              // keep the block design.
              if (comps.length === 0 || doc.kind === "quote") {
                return (
                  <tr key={n}>
                    <td className="pp-n">{n + 1}</td>
                    <td className="pp-desc">
                      <div className="pp-pre">{i.description}</div>
                      {i.detail ? <div className="pp-item-detail pp-pre">{i.detail}</div> : null}
                    </td>
                    <td className="num pp-qty">{qty(i.qty)}</td>
                    <td className="pp-unit">{i.unit}</td>
                    {!hideAmounts && <td className="num">{formatPeso(i.unitPrice)}</td>}
                    {!hideAmounts && <td className="num">{formatPeso(i.amount)}</td>}
                  </tr>
                );
              }
              // Lot (bundle) line, block design (owner 2026-11-09; sales
              // orders only since Jerwin's 2026-11-21 D1 ruling — quotes
              // take the single-row path above): NO title row — the lot's
              // name rides on the Subject. One row per member part (title
              // + spec bullets, the part's OWN qty/unit); the # and both
              // price cells merge (rowSpan) across the block and centre
              // vertically. The lot's qty is always 1, so Unit Price and
              // Amount are the same figure — arithmetic, not duplication.
              // CTO fix (2026-11-09): SO print models never carry a subject
              // (getSalesOrderPrintModel does not set one), so an SO lot
              // printed with no name anywhere. On sales orders the block
              // leads with the lot's own description row (plain, no band).
              const showLotName = doc.kind === "sales_order";
              const span = comps.length + (showLotName ? 1 : 0);
              return (
                <Fragment key={n}>
                  {showLotName ? (
                    <tr>
                      <td className="pp-n pp-merged" rowSpan={span}>{n + 1}</td>
                      <td className="pp-desc pp-lot-name">
                        <div className="pp-pre">{i.description}</div>
                        {i.detail ? <div className="pp-item-detail pp-pre">{i.detail}</div> : null}
                      </td>
                      <td className="num pp-qty">{qty(i.qty)}</td>
                      <td className="pp-unit">{i.unit}</td>
                      {!hideAmounts ? (
                        <td className="num pp-merged" rowSpan={span}>{formatPeso(i.unitPrice)}</td>
                      ) : null}
                      {!hideAmounts ? (
                        <td className="num pp-merged" rowSpan={span}>{formatPeso(i.amount)}</td>
                      ) : null}
                    </tr>
                  ) : null}
                  {comps.map((part, m) => (
                    <tr key={m}>
                      {m === 0 && !showLotName ? (
                        <td className="pp-n pp-merged" rowSpan={span}>{n + 1}</td>
                      ) : null}
                      <td className="pp-desc pp-part-cell">
                        <div className="pp-part-title">{part.title}</div>
                        {part.specs.map((spec, k) => (
                          <div key={k} className="pp-part-spec">• {spec}</div>
                        ))}
                      </td>
                      <td className="num pp-qty">{qty(part.qty)}</td>
                      <td className="pp-unit">{part.unit}</td>
                      {m === 0 && !showLotName && !hideAmounts ? (
                        <td className="num pp-merged" rowSpan={span}>{formatPeso(i.unitPrice)}</td>
                      ) : null}
                      {m === 0 && !showLotName && !hideAmounts ? (
                        <td className="num pp-merged" rowSpan={span}>{formatPeso(i.amount)}</td>
                      ) : null}
                    </tr>
                  ))}
                </Fragment>
              );
            })}
          </tbody>
        </table>
      )}

      {doc.ledger && (
        <table className="pp-items pp-ledger">
          <thead>
            <tr>
              <th>Date</th>
              <th>Description</th>
              <th className="num">Charges</th>
              <th className="num">Credits</th>
              <th className="num">Balance</th>
            </tr>
          </thead>
          <tbody>
            <tr>
              <td colSpan={4}>Opening balance</td>
              <td className="num">{formatPeso(doc.ledger.openingBalance)}</td>
            </tr>
            {doc.ledger.lines.map((line, n) => (
              <tr key={n}>
                <td>{line.date}</td>
                <td className="pp-pre">{line.description}</td>
                <td className="num">{line.charges ? formatPeso(line.charges) : "—"}</td>
                <td className="num">{line.credits ? formatPeso(line.credits) : "—"}</td>
                <td className="num">{formatPeso(line.balance)}</td>
              </tr>
            ))}
          </tbody>
          <tfoot>
            <tr>
              <th colSpan={4}>Closing balance</th>
              <th className="num">{formatPeso(doc.ledger.closingBalance)}</th>
            </tr>
          </tfoot>
        </table>
      )}

      {doc.ledger?.aging && doc.ledger.aging.length > 0 && (
        <section className="pp-aging" aria-label="Aging">
          <div className="pp-label">Aging</div>
          <div className="pp-aging-grid">
            {doc.ledger.aging.map((a) => (
              <div key={a.label}>
                <div className="pp-label">{a.label}</div>
                <div className="num">{formatPeso(a.amount)}</div>
              </div>
            ))}
          </div>
        </section>
      )}

      <div className="pp-closing">
        {doc.totals && (
          <table className="pp-totals">
            <tbody>
              {doc.totals.map((t) => (
                <tr key={t.label} className={t.emphasize ? "pp-total-emph" : undefined}>
                  <th>{t.label}</th>
                  <td className="num">{formatPeso(t.amount)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}

        {doc.totalInWords && (
          <p className="pp-words">
            <span className="pp-label-inline">Amount in words: </span>
            {doc.totalInWords}
          </p>
        )}

        {(doc.terms || doc.notes || doc.deliveryNotes || doc.warrantyNotes || doc.paymentSchedule?.length) && (
          <section className="pp-notes">
            {doc.terms && (
              <div className="pp-note-row">
                <span className="pp-label-inline">Remarks: </span>
                <span>{doc.terms}</span>
              </div>
            )}
            {doc.paymentSchedule && doc.paymentSchedule.length > 0 && (
              <div className="pp-schedule">
                <div className="pp-label">Payment schedule</div>
                <table className="pp-schedule-table">
                  <thead>
                    <tr>
                      <th>Payment</th>
                      <th>Due</th>
                      <th className="num">Amount</th>
                    </tr>
                  </thead>
                  <tbody>
                    {doc.paymentSchedule.map((r, i) => (
                      <tr key={i}>
                        <td>{r.label}</td>
                        <td>{r.due}</td>
                        <td className="num">{formatPeso(r.amount)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
            {doc.deliveryNotes && (
              <div className="pp-note-row">
                <span className="pp-label-inline">Delivery lead time: </span>
                <span className="pp-pre">{doc.deliveryNotes}</span>
              </div>
            )}
            {doc.warrantyNotes && (
              <div className="pp-note-row">
                <span className="pp-label-inline">Warranty: </span>
                <span className="pp-pre">{doc.warrantyNotes}</span>
              </div>
            )}
            {doc.notes && (
              <div className="pp-note-row">
                <span className="pp-label-inline">Notes: </span>
                <span className="pp-pre">{doc.notes}</span>
              </div>
            )}
          </section>
        )}

        {termsBlock && termsBlock.length > 0 && (
          <section className="pp-terms-block" aria-label="Terms and conditions">
            <div className="pp-label">{doc.termsHeading ?? TERMS_AND_CONDITIONS_HEADING}</div>
            <div className="pp-terms-list">
              {termsBlock.map((point, i) => (
                <div key={i} className="pp-terms-item">
                  {point}
                </div>
              ))}
            </div>
          </section>
        )}

        {doc.paymentInstructions && doc.paymentInstructions.length > 0 && (
          <section className="pp-pay" aria-label="Payment instructions">
            <div className="pp-label">Bank / e-wallet details</div>
            <ul>
              {doc.paymentInstructions.map((p, i) => (
                <li key={i}>
                  {p.kind === "bank" ? "Bank" : "E-wallet"}: {p.label} · {p.accountName} · {p.accountPrinted}
                </li>
              ))}
            </ul>
          </section>
        )}

        {doc.ewtNote && <p className="pp-ewt-note">{doc.ewtNote}</p>}

        {doc.signatories && doc.signatories.length > 0 && <SignatoryBlock signatories={doc.signatories} />}
        {doc.generatedNote ? <p className="pp-faint pp-gen-note" style={{ marginTop: 8 }}>{doc.generatedNote}</p> : null}
      </div>

      <footer className="pp-foot">
        <div className="pp-foot-left">
          {doc.thankYou && <span className="pp-thank-you">{doc.thankYouText ?? THANK_YOU}</span>}
          {versionLine && <div className="pp-version-line pp-faint">{versionLine}</div>}
          {/* The version line already ends with the policies URL — printing
              the Terms URL again under it duplicated the link on every
              quote (owner-approved print redesign 2026-11-09). */}
          {!versionLine && doc.termsUrl && <span className="pp-faint">Terms: {doc.termsUrl}</span>}
          {doc.taxLines.map((line) => (
            <div key={line} className="pp-tax-line">
              {line}
            </div>
          ))}
        </div>
        <div className="pp-page-num" aria-hidden="true" />
        {doc.qrSvg ? (
          <div className="pp-qr-wrap">
            <div className="pp-qr" role="img" aria-label="QR code" dangerouslySetInnerHTML={{ __html: doc.qrSvg }} />
            <div className="pp-qr-cap">{QR_CAPTION}</div>
          </div>
        ) : (
          <div className="pp-qr-spacer" aria-hidden="true" />
        )}
      </footer>
      </PrintHeaderRepeat>
    </article>
  );
}
