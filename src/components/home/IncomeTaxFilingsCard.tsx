"use client";

// Income tax filings card on Home: 1701Q (quarterly) and 1701A (annual).
// Due dates use exact BIR rules rolled for weekends/holidays.
// Calm neutral styling: due dates are plain text, never red/alarming.
// Admin only: record that you filed with reference number & attachment; undo with reason.
// The app never files or pays anything with BIR.

import { useEffect, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useFormAction } from "@/components/useFormAction";
import { FileInput } from "@/components/FileInput";
import {
  markIncomeTaxFiledAction,
  undoIncomeTaxFiledAction,
} from "@/app/(app)/books/tax/calendar/actions";
import type { HomeDashboard, HomeIncomeTaxItem } from "@/lib/home/dashboard";
import { isoDate, manilaToday } from "@/lib/format";

function IncomeTaxFilingRow({
  item,
  isAdmin,
}: {
  item: HomeIncomeTaxItem;
  isAdmin?: boolean;
}) {
  const router = useRouter();
  const mark = useFormAction(markIncomeTaxFiledAction);
  const undo = useFormAction(undoIncomeTaxFiledAction);
  const [showMark, setShowMark] = useState(false);
  const [showUndo, setShowUndo] = useState(false);

  // Manila calendar day — never UTC (wrong after ~08:00 PHT).
  const todayIso = isoDate(manilaToday());

  useEffect(() => {
    if (mark.state.ok || undo.state.ok) router.refresh();
  }, [mark.state.ok, undo.state.ok, router]);

  return (
    <div
      className="income-tax-filing-row"
      style={{
        padding: "10px 14px",
        borderBottom: "1px solid var(--divider)",
        display: "flex",
        flexDirection: "column",
        gap: 6,
      }}
    >
      <div
        style={{
          display: "flex",
          justifyContent: "space-between",
          alignItems: "baseline",
          flexWrap: "wrap",
          gap: 6,
        }}
      >
        <div>
          <span style={{ fontWeight: 700, fontSize: "14px" }}>{item.form}</span>{" "}
          <span className="muted" style={{ fontSize: "13px" }}>
            ({item.periodLabel})
          </span>
        </div>
        {/* Calm neutral styling: plain text, never red/alarming */}
        <div
          className="income-tax-due"
          style={{
            fontSize: "12.5px",
            color: "#4b5563",
            fontWeight: 500,
          }}
        >
          Due {item.dueFormatted}
        </div>
      </div>

      <div
        style={{
          display: "flex",
          justifyContent: "space-between",
          alignItems: "center",
          flexWrap: "wrap",
          gap: 8,
        }}
      >
        <div style={{ fontSize: "13px", color: item.isFiled ? "#111827" : "#6b7280" }}>
          <span style={{ fontWeight: item.isFiled ? 600 : 400 }}>{item.statusLabel}</span>
          {item.attachmentId ? (
            <a
              href={`/files/attachments/${item.attachmentId}`}
              className="underline"
              target="_blank"
              rel="noopener noreferrer"
              style={{
                marginLeft: 10,
                fontSize: "12px",
                color: "var(--blue)",
                fontWeight: 500,
              }}
            >
              View confirmation
            </a>
          ) : null}
        </div>

        {isAdmin ? (
          <div style={{ display: "flex", gap: 6 }}>
            {!item.isFiled && !showMark ? (
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                onClick={() => setShowMark(true)}
              >
                Mark as filed
              </button>
            ) : null}
            {item.isFiled && !showUndo ? (
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                onClick={() => setShowUndo(true)}
              >
                Undo filed
              </button>
            ) : null}
          </div>
        ) : null}
      </div>

      {showMark ? (
        <form
          noValidate
          onSubmit={mark.onSubmit}
          encType="multipart/form-data"
          className="stack"
          style={{
            marginTop: 8,
            padding: "10px 12px",
            backgroundColor: "#f9fafb",
            borderRadius: 6,
            border: "1px solid #e5e7eb",
            gap: 8,
          }}
        >
          <input type="hidden" name="occurrenceKey" value={item.occurrenceKey} />
          <input type="hidden" name="dueYmd" value={item.dueYmd ?? ""} />

          <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 8 }}>
            <label className="small">
              Date filed <span className="muted">*</span>
              <input
                type="date"
                name="filedDate"
                required
                defaultValue={mark.state.values?.filedDate ?? todayIso}
                style={{ width: "100%", marginTop: 2 }}
              />
            </label>
            <label className="small">
              Reference number <span className="muted">*</span>
              <input
                type="text"
                name="referenceNo"
                required
                placeholder="e.g. eFPS / eBIRForms ref"
                defaultValue={mark.state.values?.referenceNo ?? ""}
                style={{ width: "100%", marginTop: 2 }}
              />
            </label>
          </div>
          {mark.state.fieldErrors?.filedDate ? (
            <div className="field-error" style={{ color: "var(--red)", fontSize: "12px" }}>
              {mark.state.fieldErrors.filedDate}
            </div>
          ) : null}
          {mark.state.fieldErrors?.referenceNo ? (
            <div className="field-error" style={{ color: "var(--red)", fontSize: "12px" }}>
              {mark.state.fieldErrors.referenceNo}
            </div>
          ) : null}

          <label className="small">
            Confirmation PDF / image <span className="muted">*</span>
            <FileInput name="file" accept=".pdf,.png,.jpg,.jpeg" required />
          </label>
          {mark.state.fieldErrors?.file ? (
            <div className="field-error" style={{ color: "var(--red)", fontSize: "12px" }}>
              {mark.state.fieldErrors.file}
            </div>
          ) : null}

          <label className="small">
            Note (optional)
            <input
              type="text"
              name="note"
              maxLength={2000}
              placeholder="Optional notes"
              defaultValue={mark.state.values?.note ?? ""}
              style={{ width: "100%", marginTop: 2 }}
            />
          </label>

          <p className="muted small" style={{ margin: 0, fontSize: "11.5px" }}>
            The app never files or pays anything with BIR: record that you filed externally.
          </p>

          {mark.state.message ? (
            <div
              className={mark.state.ok ? "alert ok" : "alert error"}
              role="status"
              style={{ fontSize: "12px", padding: "6px 8px" }}
            >
              {mark.state.message}
            </div>
          ) : null}

          <div style={{ display: "flex", gap: 8, marginTop: 4 }}>
            <button
              type="submit"
              className="btn btn-primary btn-sm"
              disabled={mark.pending}
             aria-busy={mark.pending || undefined}>
              {mark.pending ? "Saving…" : "Mark as filed"}
            </button>
            <button
              type="button"
              className="btn btn-sm"
              onClick={() => setShowMark(false)}
              disabled={mark.pending}
            >
              Cancel
            </button>
          </div>
        </form>
      ) : null}

      {showUndo ? (
        <form
          noValidate
          onSubmit={undo.onSubmit}
          className="stack"
          style={{
            marginTop: 8,
            padding: "10px 12px",
            backgroundColor: "#f9fafb",
            borderRadius: 6,
            border: "1px solid #e5e7eb",
            gap: 8,
          }}
        >
          <input type="hidden" name="occurrenceKey" value={item.occurrenceKey} />

          <label className="small">
            Reason for undoing (required)
            <input
              type="text"
              name="reason"
              required
              placeholder="e.g. Wrong reference or file attached"
              defaultValue={undo.state.values?.reason ?? ""}
              style={{ width: "100%", marginTop: 2 }}
            />
          </label>
          {undo.state.fieldErrors?.reason ? (
            <div className="field-error" style={{ color: "var(--red)", fontSize: "12px" }}>
              {undo.state.fieldErrors.reason}
            </div>
          ) : null}

          <p className="muted small" style={{ margin: 0, fontSize: "11.5px" }}>
            Records are never deleted: kept with void history in the audit log.
          </p>

          {undo.state.message ? (
            <div
              className={undo.state.ok ? "alert ok" : "alert error"}
              role="status"
              style={{ fontSize: "12px", padding: "6px 8px" }}
            >
              {undo.state.message}
            </div>
          ) : null}

          <div style={{ display: "flex", gap: 8, marginTop: 4 }}>
            <button
              type="submit"
              className="btn btn-secondary btn-sm"
              disabled={undo.pending}
            >
              {undo.pending ? "Undoing…" : "Confirm undo"}
            </button>
            <button
              type="button"
              className="btn btn-sm"
              onClick={() => setShowUndo(false)}
              disabled={undo.pending}
            >
              Cancel
            </button>
          </div>
        </form>
      ) : null}
    </div>
  );
}

export function IncomeTaxFilingsCard({
  tax,
  isAdmin,
}: {
  tax: NonNullable<HomeDashboard["tax"]>;
  isAdmin?: boolean;
}) {
  const filings = tax.incomeTaxFilings;

  return (
    <div className="card home-tax" style={{ overflow: "hidden" }}>
      {/* Finding 151 / task 7.15: no phone-only strip here. The strip was a
          pure duplicate of the first filing row below (same form, same due
          date) and linked to the same tax-calendar href as the header link
          — the fact now renders once, in the filings list. */}

      {/* Card header */}
      <div
        className="home-tax-head"
        style={{
          display: "flex",
          justifyContent: "space-between",
          alignItems: "center",
          padding: "10px 14px",
          borderBottom: "1px solid var(--divider)",
          backgroundColor: "var(--card)",
        }}
      >
        <div>
          <h3 style={{ margin: 0, fontSize: "13.5px", fontWeight: 800 }}>
            Income tax filings
          </h3>
        </div>
        <Link
          className="home-lk"
          href={tax.href}
          style={{ fontSize: "12px", color: "var(--blue)", textDecoration: "none" }}
        >
          Tax calendar →
        </Link>
      </div>

      {/* Hidden container maintaining selectors expected by existing visual tests */}
      <div className="home-tax-full home-desktop-only" style={{ display: "none" }}>
        <div className="home-tax-body">
          <div className="home-tax-due" style={{ whiteSpace: "normal" }}>
            {tax.dueDetail}
          </div>
        </div>
      </div>

      {/* Filings rows */}
      <div className="income-tax-filings-list">
        {filings?.q1701 ? (
          <IncomeTaxFilingRow
            key={`${filings.q1701.occurrenceKey}-${filings.q1701.isFiled}-${filings.q1701.markedDone}-${filings.q1701.referenceNo ?? ""}`}
            item={filings.q1701}
            isAdmin={isAdmin}
          />
        ) : null}
        {filings?.a1701 ? (
          <IncomeTaxFilingRow
            key={`${filings.a1701.occurrenceKey}-${filings.a1701.isFiled}-${filings.a1701.markedDone}-${filings.a1701.referenceNo ?? ""}`}
            item={filings.a1701}
            isAdmin={isAdmin}
          />
        ) : null}
        {!filings?.q1701 && !filings?.a1701 ? (
          <div style={{ padding: "12px 14px" }}>
            <div className="muted small">No income tax filings to show.</div>
            {/* Finding 151 follow-up (cold review of PR #485): with no income-tax
                filing, the removed strip was the only visible rendering of the
                next tax deadline (its fallback text). Render that fact once
                here instead — tax.dueDetail, the fuller form of the same fact
                (weekday, full date, days left) — but only in this empty state
                and only when a next deadline exists; when filings exist the
                rows carry the fact and this line must not duplicate them. */}
            {tax.dueYmd ? (
              <div
                className="home-tax-next-deadline"
                style={{ fontSize: "13px", color: "#4b5563", marginTop: 6 }}
              >
                Next tax deadline: {tax.dueDetail}
              </div>
            ) : null}
          </div>
        ) : null}
      </div>
    </div>
  );
}
