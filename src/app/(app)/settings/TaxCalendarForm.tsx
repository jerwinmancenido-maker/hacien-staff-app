"use client";

// Settings → Tax calendar: COR row + one table row per form (Show / Due day / Due month).
//
// PR 5 (O9 + O1): the obligations table renders through the shared
// DataTable (sticky header per §5 #25) and the card's save is the
// catalog StickySaveBar at its foot. The two shared due hints move out
// of the column headers — where they wrapped the headers to five
// lines — into one hints block above the table at every width, so the
// headers carry their labels only. Blank due cells name their kind
// through the input placeholders ("—" unset / "n/a" not applicable,
// §6.0 R-O10's tax-calendar exception): the inputs stay visible and
// editable and post exactly as before. Display and layout only — the
// posted names, the save action and every due-date rule are untouched.

import { useCallback, useEffect, useRef, useState } from "react";
import { useFormAction } from "@/components/useFormAction";
import { ConfirmDialog } from "@/components/ConfirmDialog";
import { DataTable } from "@/components/DataTable";
import { StickySaveBar } from "@/lib/settings/catalog/components";
import type { FormState } from "@/lib/validation/forms";
import {
  TAX_CALENDAR_OBLIGATIONS,
  obligationDueDayHint,
  obligationDueDayHintDefault,
  obligationDueDayHintIsShared,
  obligationDueMonthHint,
  type ObligationSettingsRow,
  type TaxCalendarObligationDef,
  type TaxCalendarObligationKey,
} from "@/lib/tax/calendar-obligations";

export type TaxCalendarFormProps = {
  label: string;
  versionId: string;
  action: (state: FormState, form: FormData) => Promise<FormState>;
  corUploadedAndChecked: boolean;
  obligations: Record<TaxCalendarObligationKey, ObligationSettingsRow>;
  /** Intro copy shown inside the card (full width). */
  intro: string;
  /** COR checkbox hint (exact main wording with provisional banner). */
  corHint: string;
};

/**
 * The blank kind of an obligation's due-day cell (R-O10): the cell is
 * not-applicable only when the obligation's rule never reads a due
 * day — 2551Q's fixed days-after-quarter-end count, whose owner
 * override src/lib/tax/calendar-dates.ts explicitly ignores. Every
 * other obligation reads a due-day override, so a blank there is
 * unset.
 */
export function dueDayBlankKind(def: TaxCalendarObligationDef): "unset" | "notApplicable" {
  return def.schedule.kind === "days_after_quarter_end" ? "notApplicable" : "unset";
}

/**
 * The blank kind of an obligation's due-month cell (R-O10): the due
 * month is read only for the annual 1701 forms, the year-end items
 * and books of accounts (calendar-dates.ts); for the rest the month
 * comes from the period itself, so a blank there is not-applicable.
 */
export function dueMonthBlankKind(def: TaxCalendarObligationDef): "unset" | "notApplicable" {
  switch (def.schedule.kind) {
    case "annual_1701":
    case "undated_year_end":
    case "books_of_accounts":
      return "unset";
    default:
      return "notApplicable";
  }
}

const BLANK_GLYPH = { unset: "—", notApplicable: "n/a" } as const;

export function TaxCalendarForm({
  label,
  versionId,
  action,
  corUploadedAndChecked,
  obligations,
  intro,
  corHint,
}: TaxCalendarFormProps) {
  const { state, pending, submit, formRef: trackFormRef } = useFormAction(action);
  const [confirming, setConfirming] = useState(false);
  const formRef = useRef<HTMLFormElement>(null);
  // #52: one element, two refs — this editor's own formRef plus the
  // unsaved-changes tracker returned by useFormAction.
  const setTrackedFormEl = useCallback(
    (el: HTMLFormElement | null) => {
      formRef.current = el;
      trackFormRef(el);
    },
    [trackFormRef],
  );
  // The save bar's remount key counts THIS form's completed saves (the
  // SettingsForm mechanism): a completed save resets the bar's dirty
  // state; the page-global version id must not key it, or another
  // card's save would reset this bar over unsaved edits.
  const [saveCount, setSaveCount] = useState(0);
  const wasPending = useRef(false);
  useEffect(() => {
    if (wasPending.current && !pending && state.ok) setSaveCount((c) => c + 1);
    wasPending.current = pending;
  }, [pending, state]);
  const e = state.fieldErrors ?? {};
  const sharedDayHint = obligationDueDayHintDefault();
  const monthHint = obligationDueMonthHint();

  const checked = (name: string, fallback: boolean) => {
    const echoed = state.values?.[name];
    if (echoed !== undefined) return echoed === "true";
    return fallback;
  };

  const numVal = (name: string, fallback: number | null) => {
    const echoed = state.values?.[name];
    if (echoed !== undefined) return echoed;
    return fallback == null ? "" : String(fallback);
  };

  return (
    <div className="card settings-section tax-cal-card">
      <h2 className="settings-section-title">Tax calendar</h2>
      <p className="settings-tax-cal-intro">{intro}</p>
      <form
        ref={setTrackedFormEl}
        noValidate
        onSubmit={(ev) => {
          ev.preventDefault();
          setConfirming(true);
        }}
      >
        {state.message && (
          <div className={`alert ${state.ok ? "ok" : "error"}`} role="status">
            {state.message}
          </div>
        )}
        <input type="hidden" name="baseVersionId" value={versionId} />

        <div className={`settings-cor-row${e.corUploadedAndChecked ? " has-error" : ""}`}>
          <label className="check settings-cor-check" htmlFor="corUploadedAndChecked">
            <input type="hidden" name="corUploadedAndChecked" value="false" />
            <input
              id="corUploadedAndChecked"
              name="corUploadedAndChecked"
              type="checkbox"
              value="true"
              defaultChecked={checked("corUploadedAndChecked", corUploadedAndChecked)}
            />
            <span className="settings-cor-label">COR uploaded and checked</span>
          </label>
          {e.corUploadedAndChecked ? (
            <div className="error" role="alert">
              {e.corUploadedAndChecked}
            </div>
          ) : (
            <div className="hint">{corHint}</div>
          )}
        </div>

        {/* The two shared due hints, once, above the table at every
            width (PR 5: they no longer live inside the column headers). */}
        <div className="tax-cal-shared-hints" data-shared-hints="all">
          <div className="hint">{sharedDayHint}</div>
          <div className="hint">{monthHint}</div>
        </div>
        <DataTable
          label="Tax calendar"
          wrapClassName="tax-cal-settings-wrap"
          stickyHeader
          columns={[
            { key: "label", label: "Form", className: "tax-cal-settings-form", sortable: false },
            { key: "enabled", label: "Show", className: "tax-cal-settings-show", sortable: false },
            { key: "dueDay", label: "Due day of month", className: "tax-cal-settings-day", sortable: false },
            { key: "dueMonth", label: "Due month (annual / year-end)", className: "tax-cal-settings-month", sortable: false },
          ]}
          rows={TAX_CALENDAR_OBLIGATIONS.map((def) => {
            const o = obligations[def.key];
            const enabledName = `obligations.${def.key}.enabled`;
            const dueDayName = `obligations.${def.key}.dueDay`;
            const dueMonthName = `obligations.${def.key}.dueMonth`;
            const dayHint = obligationDueDayHint(def);
            const showRowDayHint = !obligationDueDayHintIsShared(def);
            const showLabel = `Show ${def.form} on the calendar`;
            const dayErr = e[dueDayName];
            const monthErr = e[dueMonthName];
            return {
              id: def.key,
              data: { obligation: def.key, "uses-due-month": "1", schedule: def.schedule.kind },
              cells: {
                label: (
                  <>
                    <span className="strong">
                      {def.form} {def.description}
                    </span>
                    <div className="hint tax-cal-source-note">{def.sourceNote}</div>
                  </>
                ),
                enabled: (
                  <label className="check tax-cal-show-toggle" htmlFor={enabledName}>
                    <input type="hidden" name={enabledName} value="false" />
                    <input
                      id={enabledName}
                      name={enabledName}
                      type="checkbox"
                      value="true"
                      defaultChecked={checked(enabledName, o.enabled)}
                    />
                    {/* Short visible chrome; full main wording for assistive tech. */}
                    <span className="tax-cal-show-text" aria-hidden="true">
                      Show
                    </span>
                    <span className="sr-only">{showLabel}</span>
                  </label>
                ),
                dueDay: (
                  <>
                    <label className="sr-only" htmlFor={dueDayName}>
                      Due day of month
                    </label>
                    <input
                      id={dueDayName}
                      name={dueDayName}
                      type="number"
                      step="1"
                      min={1}
                      max={31}
                      defaultValue={numVal(dueDayName, o.dueDay)}
                      placeholder={BLANK_GLYPH[dueDayBlankKind(def)]}
                    />
                    {dayErr ? (
                      <div className="error" role="alert">
                        {dayErr}
                      </div>
                    ) : showRowDayHint ? (
                      <div className="hint tax-cal-row-day-hint">{dayHint}</div>
                    ) : null}
                  </>
                ),
                dueMonth: (
                  <>
                    <label className="sr-only" htmlFor={dueMonthName}>
                      Due month (annual / year-end)
                    </label>
                    <input
                      id={dueMonthName}
                      name={dueMonthName}
                      type="number"
                      step="1"
                      min={1}
                      max={12}
                      defaultValue={numVal(dueMonthName, o.dueMonth)}
                      placeholder={BLANK_GLYPH[dueMonthBlankKind(def)]}
                    />
                    {monthErr ? (
                      <div className="error" role="alert">
                        {monthErr}
                      </div>
                    ) : null}
                  </>
                ),
              },
            };
          })}
        />
        <StickySaveBar key={String(saveCount)} scopeLabel="Saves Tax calendar only" busy={pending} />
      </form>
      <ConfirmDialog
        open={confirming}
        title={`Change ${label}?`}
        body="This saves a new settings version. Documents already made keep the old values."
        confirmLabel="Save changes"
        onCancel={() => setConfirming(false)}
        onConfirm={() => {
          setConfirming(false);
          if (formRef.current) submit(formRef.current);
        }}
      />
    </div>
  );
}
