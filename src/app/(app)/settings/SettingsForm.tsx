"use client";

// A settings section form. Saving asks "Change <setting>?" first, then creates
// a new settings version on the server.

import { useCallback, useEffect, useRef, useState } from "react";
import { useFormAction } from "@/components/useFormAction";
import { ConfirmDialog } from "@/components/ConfirmDialog";
import { SpecSurface } from "@/lib/settings/catalog/render";
import type { SurfaceSpec } from "@/lib/settings/catalog/catalog";
import type { FormState } from "@/lib/validation/forms";

export type FieldSpec = {
  name: string;
  label: string;
  kind: "number" | "text" | "checkbox" | "lines" | "textarea" | "select" | "hidden";
  value: string | number | boolean | string[];
  hint?: string;
  prefix?: string;
  suffix?: string;
  full?: boolean;
  group?: string;
  /** Options for kind=select. */
  options?: { value: string; label: string }[];
};

/**
 * Spec mode's error model: the save's field errors, keyed by posted
 * name ("goodsReceived.emails.0", "policiesUrl"), become the nested
 * object the specs' FieldRow error bindings resolve
 * ("/errors/goodsReceived/emails"). Array-index segments collapse onto
 * their field — an error about one address line belongs to the
 * addresses field — and the first message for a path wins.
 */
function specErrorsModel(fieldErrors: Record<string, string>): Record<string, unknown> {
  const root: Record<string, unknown> = {};
  for (const [key, message] of Object.entries(fieldErrors)) {
    const segs = key.split(".").filter((s) => !/^\d+$/.test(s));
    if (segs.length === 0) continue;
    let node = root;
    for (const seg of segs.slice(0, -1)) {
      const next = node[seg];
      node = (typeof next === "object" && next !== null ? next : (node[seg] = {})) as Record<
        string,
        unknown
      >;
    }
    const leaf = segs[segs.length - 1]!;
    if (typeof node[leaf] !== "string") node[leaf] = message;
  }
  return root;
}

/** The generic confirm body every settings save shows by default. */
export const DEFAULT_CONFIRM_BODY =
  "This saves a new settings version. Documents already made keep the old values.";

/**
 * The confirm body for a save (plan section 4.9): the section's
 * fence body ONLY when the guarded field's posted value actually
 * changed — read with the save action's own last-value getter
 * semantics — and the generic body otherwise (no override, the
 * field absent, or the value unchanged).
 */
export function resolveConfirmBody(
  onChange: { field: string; from: string; body: string } | undefined,
  posted: (name: string) => string | null,
): string {
  if (!onChange) return DEFAULT_CONFIRM_BODY;
  const value = posted(onChange.field);
  return value !== null && value !== onChange.from ? onChange.body : DEFAULT_CONFIRM_BODY;
}

type SettingsFormProps = {
  title: string;
  /** Used in the confirm question: "Change {label}?" */
  label: string;
  /** Settings version the form was rendered from; refreshed after each save. */
  versionId: string;
  action: (state: FormState, form: FormData) => Promise<FormState>;
  /** Hide on Tax calendar (not document settings). Default true. */
  showDocumentsOnlyFooter?: boolean;
  /**
   * Opt-in per-section-instance confirm extension (plan section
   * 4.9): when the posted value of `field` differs from `from`, the
   * confirm dialog carries `body` instead of the generic text.
   * Only the tax-year instance passes it; every other section's
   * save is untouched by construction.
   */
  confirmBodyOnChange?: { field: string; from: string; body: string };
} & (
  | {
      /** The conventional field array. */
      fields: FieldSpec[];
      spec?: undefined;
      model?: undefined;
      hiddenFields?: undefined;
    }
  | {
      fields?: undefined;
      /**
       * Spec mode (Settings PR 4): render the card's fields from a
       * catalog spec instead of the fields array. This component stays
       * the host — its <form>, confirm dialog, version pin and save
       * state are the surface the spec renders into (render.tsx's host
       * contract). The spec's fields are uncontrolled, like the
       * conventional ones, so a failed save keeps what the user typed
       * without any value echo.
       */
      spec: SurfaceSpec;
      /** The spec's data model (the section's stored values). */
      model?: Record<string, unknown>;
      /**
       * Host-owned hidden inputs rendered beside baseVersionId in
       * spec mode (PR 5): values the section's save parser requires
       * but no catalog field renders — the Tax year card's
       * method-by-year preservation payload. They post exactly as the
       * conventional kind:"hidden" fields did.
       */
      hiddenFields?: { name: string; value: string }[];
    }
);

export function SettingsForm({
  title,
  label,
  fields = [],
  versionId,
  action,
  showDocumentsOnlyFooter = true,
  confirmBodyOnChange,
  spec,
  model,
  hiddenFields,
}: SettingsFormProps) {
  const { state, pending, submit, formRef: trackFormRef } = useFormAction(action);
  const [confirming, setConfirming] = useState(false);
  const [confirmBody, setConfirmBody] = useState(DEFAULT_CONFIRM_BODY);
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
  const e = state.fieldErrors ?? {};
  // R-O1: one save per card. When the spec carries the card's
  // StickySaveBar, the top save button steps aside (the bar is the
  // save); a spec without a bar (App identity, a named R-O1 exception)
  // keeps the top button exactly as built.
  const specHasBar = spec?.components.some((c) => c.component === "StickySaveBar") ?? false;
  const specModel = spec ? { ...model, errors: specErrorsModel(e) } : undefined;
  // The save bar's remount key counts THIS form's completed saves
  // (§9.5: a completed save resets the bar's dirty state). It must not
  // be the settings version id: that id is page-global — every card on
  // the section shares it — so keying by it reset every spec card's
  // bar whenever any card saved, telling a card with unsaved edits
  // that it was clean (PR 4 scenario hunt). A failed save (state.ok
  // false) never counts, so the bar stays enabled over unsaved work.
  const [saveCount, setSaveCount] = useState(0);
  const wasPending = useRef(false);
  useEffect(() => {
    if (wasPending.current && !pending && state.ok) setSaveCount((c) => c + 1);
    wasPending.current = pending;
  }, [pending, state]);

  const valueOf = (f: FieldSpec) => {
    const echoed = state.values?.[f.name];
    if (echoed !== undefined) return echoed;
    return Array.isArray(f.value) ? f.value.join("\n") : String(f.value);
  };

  return (
    <div className="card settings-section">
      <h2 className="settings-section-title">{title}</h2>
      <form
        ref={setTrackedFormEl}
        noValidate
        onSubmit={(ev) => {
          ev.preventDefault();
          const fd = new FormData(ev.currentTarget);
          setConfirmBody(
            resolveConfirmBody(confirmBodyOnChange, (name) => {
              const all = fd.getAll(name);
              const last = all[all.length - 1];
              return typeof last === "string" ? last : null;
            }),
          );
          setConfirming(true);
        }}
      >
        {(!spec || showDocumentsOnlyFooter || !specHasBar) && (
          <div className="edit-topbar">
            {showDocumentsOnlyFooter && (<span className="small faint">Changes apply to new documents only.</span>)}
            {(!spec || !specHasBar) && (
              <button className="btn" type="submit" disabled={pending} aria-busy={pending || undefined}>
                {pending ? "Saving…" : "Save changes"}
              </button>
            )}
          </div>
        )}
        {state.message && (
          <div className={`alert ${state.ok ? "ok" : "error"}`} role="status">
            {state.message}
          </div>
        )}
        <input type="hidden" name="baseVersionId" value={versionId} />
        {spec &&
          (hiddenFields ?? []).map((h) => (
            <input key={h.name} type="hidden" name={h.name} value={h.value} />
          ))}
        <div className="form-grid">
          {spec ? (
            <SpecSurface spec={spec} model={specModel} barKey={String(saveCount)} saveBusy={pending} />
          ) : (
            fields.map((f, i) => {
            if (f.kind === "hidden") {
              return <input key={f.name} type="hidden" name={f.name} value={valueOf(f)} />;
            }
            const groupHeader =
              f.group && f.group !== fields[i - 1]?.group ? (
                <h3 className="section-title">{f.group}</h3>
              ) : null;
            const err = e[f.name];
            const isCheck = f.kind === "checkbox";
            const control = isCheck ? (
              <label className="check" htmlFor={f.name}>
                <input type="hidden" name={f.name} value="false" />
                <input
                  id={f.name}
                  name={f.name}
                  type="checkbox"
                  value="true"
                  defaultChecked={state.values?.[f.name] ? state.values[f.name] === "true" : !!f.value}
                />
                <span className="check-label-text">{f.label}</span>
              </label>
            ) : f.kind === "lines" || f.kind === "textarea" ? (
              <textarea id={f.name} name={f.name} defaultValue={valueOf(f)} rows={f.kind === "lines" ? 8 : 3} />
            ) : f.kind === "select" ? (
              <select id={f.name} name={f.name} defaultValue={valueOf(f)}>
                {(f.options ?? []).map((o) => (
                  <option key={o.value} value={o.value}>
                    {o.label}
                  </option>
                ))}
              </select>
            ) : (
              <div className="field-control-row">
                {f.prefix && <span className="muted">{f.prefix}</span>}
                <input
                  id={f.name}
                  name={f.name}
                  type={f.kind === "number" ? "number" : "text"}
                  step="any"
                  defaultValue={valueOf(f)}
                />
                {f.suffix && <span className="muted">{f.suffix}</span>}
              </div>
            );
            return (
              <div key={f.name} style={{ display: "contents" }}>
                {groupHeader}
                <div
                  className={`field${isCheck ? " field-check" : ""}${err ? " has-error" : ""}${
                    f.full || f.kind === "lines" || f.kind === "textarea" ? " full" : ""
                  }`}
                >
                  {!isCheck && <label htmlFor={f.name}>{f.label}</label>}
                  {control}
                  {err ? (
                    <div className="error" role="alert">
                      {err}
                    </div>
                  ) : (
                    f.hint && <div className="hint">{f.hint}</div>
                  )}
                </div>
              </div>
              );
            })
          )}
        </div>
      </form>
      <ConfirmDialog
        open={confirming}
        title={`Change ${label}?`}
        body={confirmBody}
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
