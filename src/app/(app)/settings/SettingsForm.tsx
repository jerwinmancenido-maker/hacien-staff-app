"use client";

// A settings section form. Saving asks "Change <setting>?" first, then creates
// a new settings version on the server.

import { useCallback, useRef, useState } from "react";
import { useFormAction } from "@/components/useFormAction";
import { ConfirmDialog } from "@/components/ConfirmDialog";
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

export function SettingsForm({
  title,
  label,
  fields,
  versionId,
  action,
  showDocumentsOnlyFooter = true,
}: {
  title: string;
  /** Used in the confirm question: "Change {label}?" */
  label: string;
  fields: FieldSpec[];
  /** Settings version the form was rendered from; refreshed after each save. */
  versionId: string;
  action: (state: FormState, form: FormData) => Promise<FormState>;
  /** Hide on Tax calendar (not document settings). Default true. */
  showDocumentsOnlyFooter?: boolean;
}) {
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
  const e = state.fieldErrors ?? {};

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
          setConfirming(true);
        }}
      >
        <div className="edit-topbar">
          {showDocumentsOnlyFooter && (<span className="small faint">Changes apply to new documents only.</span>)}
          <button className="btn" type="submit" disabled={pending} aria-busy={pending || undefined}>
            {pending ? "Saving…" : "Save changes"}
          </button>
        </div>
        {state.message && (
          <div className={`alert ${state.ok ? "ok" : "error"}`} role="status">
            {state.message}
          </div>
        )}
        <input type="hidden" name="baseVersionId" value={versionId} />
        <div className="form-grid">
          {fields.map((f, i) => {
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
          })}
        </div>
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
