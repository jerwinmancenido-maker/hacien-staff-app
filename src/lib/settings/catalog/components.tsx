"use client";

/**
 * The Settings catalog's seven NEW components (plan §5) — PR 1 builds
 * them as the foundation every later card PR renders through. The
 * other 25 catalog entries wrap existing app components/patterns in
 * the renderer (render.tsx); these seven did not exist and are built
 * here, in the app's own classes and tokens (MASTER v1.5).
 *
 * Form-state discipline (plan §3/§4): field components are
 * UNCONTROLLED — they take `defaultValue` / `defaultChecked` and let
 * the DOM own the typed value, so a data-model update re-rendering the
 * surface can never clobber what a person has typed. The one exception
 * is MoneyField's visible input, whose text the component owns so it
 * can format thousands separators; its posted value rides a hidden
 * input carrying the RAW peso string, and the visible text is a pure
 * function of the last valid parse (an unparseable edit never moves
 * the posted value).
 */

import { useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import Link from "next/link";
import { Money } from "@/lib/money";
import { settingsLeafLabel } from "@/lib/settings/labels";
import { auditDisplayValue } from "@/lib/audit-display";
import { readableDiffValue } from "@/components/DiffView";

// ---- InlineNote (§5 #14) ------------------------------------------------

/** One-line muted explainer inside a card. */
export function InlineNote({ text, tone = "muted" }: { text: string; tone?: "muted" | "warn" }) {
  return <p className={tone === "warn" ? "small form-error-text" : "small muted"}>{text}</p>;
}

// ---- StickySaveBar (§5 #5) ----------------------------------------------

/**
 * The bottom-of-card save bar. Dirty state is the enclosing FORM's own
 * (plan §9.5): the bar listens for input/change events bubbling from
 * the form it sits in and enables its button on the first edit — it
 * never reads a data model for dirtiness. The button is the form's
 * submit button, so the form's own action posts exactly as the
 * conventional card's does.
 */
export function StickySaveBar({
  scopeLabel,
  submitLabel = "Save changes",
}: {
  scopeLabel: string;
  submitLabel?: string;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [dirty, setDirty] = useState(false);

  useEffect(() => {
    const form = ref.current?.closest("form");
    if (!form) return;
    const mark = () => setDirty(true);
    const reset = () => setDirty(false);
    form.addEventListener("input", mark);
    form.addEventListener("change", mark);
    form.addEventListener("reset", reset);
    return () => {
      form.removeEventListener("input", mark);
      form.removeEventListener("change", mark);
      form.removeEventListener("reset", reset);
    };
  }, []);

  return (
    <div ref={ref} className="sticky-save-bar">
      <span className="small muted">{scopeLabel}</span>
      <button type="submit" className="btn" disabled={!dirty}>
        {submitLabel}
      </button>
    </div>
  );
}

// ---- FormActions (§5 #6) --------------------------------------------------

/**
 * Bottom-of-form submit + cancel. Submit is the form's own submit
 * button. Cancel follows the surface's cancel action: when the host
 * supplies an href for it, Cancel is a link to it; when the host
 * supplies a handler, Cancel is a button calling it; with neither, a
 * disabled button (never a dead control).
 */
export function FormActions({
  submitLabel,
  cancelLabel = "Cancel",
  cancelHref,
  onCancel,
}: {
  submitLabel: string;
  cancelLabel?: string;
  cancelHref?: string;
  onCancel?: () => void;
}) {
  return (
    <div className="form-actions">
      <button type="submit" className="btn">
        {submitLabel}
      </button>
      {cancelHref ? (
        <Link href={cancelHref} className="btn btn-secondary">
          {cancelLabel}
        </Link>
      ) : onCancel ? (
        <button type="button" className="btn btn-secondary" onClick={onCancel}>
          {cancelLabel}
        </button>
      ) : (
        <button type="button" className="btn btn-secondary" disabled>
          {cancelLabel}
        </button>
      )}
    </div>
  );
}

// ---- MoneyField (§5 #18) --------------------------------------------------

/**
 * A peso amount input backed by the Money value object. The visible
 * input shows the formatted amount (thousands separators, the peso
 * decimal rule) at rest; while editing it shows what was typed; on
 * blur it reformats from the parsed value. The hidden input carries
 * the field's posted name and the RAW peso string ("3000000",
 * "100.50") — the form payload is byte-identical to a plain number
 * input's. An edit that does not parse as money never moves the
 * posted value.
 */
export function MoneyField({
  name,
  defaultValue,
  ariaLabel,
}: {
  /** The posted field name (group-composed by the renderer). */
  name: string;
  /** The model value, in pesos. */
  defaultValue?: number | string | null;
  ariaLabel?: string;
}) {
  const initial = (() => {
    if (defaultValue === null || defaultValue === undefined || defaultValue === "") return null;
    try {
      return typeof defaultValue === "number"
        ? Money.fromPesos(defaultValue)
        : Money.parse(String(defaultValue));
    } catch {
      return null;
    }
  })();
  // The visible text is component state, seeded once from the model
  // value: a later model update re-rendering the surface never
  // rewrites what a person has typed (plan §3 survival rule).
  const [raw, setRaw] = useState<string>(initial ? initial.toPesosString() : "");
  const [text, setText] = useState<string>(initial ? initial.format() : "");

  return (
    <>
      <input type="hidden" name={name} value={raw} readOnly />
      <input
        type="text"
        inputMode="decimal"
        aria-label={ariaLabel}
        value={text}
        onChange={(e) => {
          const next = e.target.value;
          setText(next);
          const parsed = Money.tryParse(next);
          if (parsed) setRaw(parsed.toPesosString());
        }}
        onBlur={() => {
          const parsed = Money.tryParse(text);
          if (parsed) {
            setRaw(parsed.toPesosString());
            setText(parsed.format());
          } else if (text.trim() === "") {
            setRaw("");
            setText("");
          }
        }}
      />
    </>
  );
}

// ---- MaskedField (§5 #23) -------------------------------------------------

/**
 * A value shown masked (a bank account number), revealed on demand.
 * The full value is never in the client data model: the component
 * receives only the masked string, and Reveal asks the host (through
 * `onReveal`) for the full value at click time. Nothing here posts —
 * a masked field is display + reveal, not an input.
 */
export function MaskedField({
  maskedValue,
  revealable = false,
  onReveal,
}: {
  maskedValue: string;
  revealable?: boolean;
  onReveal?: () => Promise<string | null> | string | null;
}) {
  const [revealed, setRevealed] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  return (
    <span className="masked-field">
      <span>{revealed ?? maskedValue}</span>
      {revealable && revealed === null && (
        <button
          type="button"
          className="btn-sm btn-secondary"
          disabled={busy || !onReveal}
          onClick={async () => {
            if (!onReveal) return;
            setBusy(true);
            try {
              const value = await onReveal();
              if (value) setRevealed(value);
            } finally {
              setBusy(false);
            }
          }}
        >
          Reveal
        </button>
      )}
    </span>
  );
}

// ---- LinkedGroupToggle (§5 #24) --------------------------------------------

/**
 * "Same as Sales Invoice": while on, the named `fields` of each target
 * group mirror the source group's values and become read-only.
 *
 * It operates on the enclosing form's inputs by their dotted names
 * (`${groupKey}.${field}`), where groupKey is the group's root minus
 * its first segment (the renderer's FieldGroup composition). Mirrored
 * inputs are set READ-ONLY, never disabled — a disabled input drops
 * out of the form payload, and the target groups' values must post
 * exactly as if they had been typed (plan §4's payload rule). The
 * toggle itself has no name: it is a form-state control, not data.
 * Initial state is derived: on when every target already equals its
 * source on every named field.
 */
export function LinkedGroupToggle({
  label,
  sourceGroupKey,
  targetGroupKeys,
  fields,
}: {
  label: string;
  sourceGroupKey: string;
  targetGroupKeys: string[];
  fields: string[];
}) {
  const ref = useRef<HTMLLabelElement>(null);
  const [on, setOn] = useState<boolean | null>(null);
  const onRef = useRef(false);

  const fieldOf = (form: HTMLFormElement, groupKey: string, field: string) =>
    form.elements.namedItem(`${groupKey}.${field}`) as HTMLInputElement | null;

  const apply = (form: HTMLFormElement, mirror: boolean) => {
    for (const target of targetGroupKeys) {
      for (const field of fields) {
        const targetInput = fieldOf(form, target, field);
        if (!targetInput) continue;
        if (mirror) {
          const sourceInput = fieldOf(form, sourceGroupKey, field);
          if (sourceInput) targetInput.value = sourceInput.value;
          targetInput.readOnly = true;
          targetInput.setAttribute("aria-disabled", "true");
        } else {
          targetInput.readOnly = false;
          targetInput.removeAttribute("aria-disabled");
        }
      }
    }
  };

  useEffect(() => {
    const form = ref.current?.closest("form");
    if (!form) return;
    const derived = targetGroupKeys.every((target) =>
      fields.every((field) => {
        const s = fieldOf(form, sourceGroupKey, field);
        const t = fieldOf(form, target, field);
        return !s || !t || s.value === t.value;
      }),
    );
    setOn(derived);
    onRef.current = derived;
    if (derived) apply(form, true);
    const onInput = (event: Event) => {
      const target = event.target as HTMLInputElement;
      if (!target.name?.startsWith(`${sourceGroupKey}.`)) return;
      if (onRef.current) apply(form, true);
    };
    form.addEventListener("input", onInput);
    return () => form.removeEventListener("input", onInput);
    // Runs once on mount: the derivation reads the form's initial values.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return (
    <label ref={ref} className="check">
      <input
        type="checkbox"
        checked={on ?? false}
        onChange={(e: FormEvent<HTMLInputElement>) => {
          const form = ref.current?.closest("form");
          const next = e.currentTarget.checked;
          setOn(next);
          onRef.current = next;
          if (form) apply(form, next);
        }}
      />
      <span className="check-label-text">{label}</span>
    </label>
  );
}

// ---- DiffRow (§5 #31) -------------------------------------------------------

/**
 * One settings change-log row: the leaf's human label (the label
 * registry, §4 — supersedes the camelCase humanizer for settings
 * paths), the before/after values rendered readably through the
 * app's existing diff machinery (bank account numbers masked by the
 * shared audit display layer), and — for long values — an expand
 * control that shows the full diff.
 */
export function DiffRow({
  fieldPath,
  before,
  after,
  expandable = true,
}: {
  fieldPath: string;
  before: unknown;
  after: unknown;
  expandable?: boolean;
}) {
  const label = settingsLeafLabel(fieldPath);
  const leafKey = fieldPath.split(".").pop() ?? fieldPath;
  const renderValue = (value: unknown): ReactNode => {
    if (value === undefined || value === null || value === "") return <span className="muted">—</span>;
    if (typeof value === "object") {
      return <>{readableDiffValue(value as Parameters<typeof readableDiffValue>[0])}</>;
    }
    return <>{auditDisplayValue(leafKey, value)}</>;
  };
  const long =
    expandable &&
    (String(typeof before === "object" ? JSON.stringify(before) : (before ?? "")).length > 80 ||
      String(typeof after === "object" ? JSON.stringify(after) : (after ?? "")).length > 80);
  const body = (
    <>
      <span className="diff-old">{renderValue(before)}</span>
      <span aria-hidden="true"> → </span>
      <span className="diff-new">{renderValue(after)}</span>
    </>
  );
  return (
    <div className="changelog-diff-row">
      <span className="diff-key">{label}</span>
      {long ? (
        <details className="diff-row-details">
          <summary>{body}</summary>
          <div className="diff-row-full">
            <div>
              <strong>Before:</strong> {renderValue(before)}
            </div>
            <div>
              <strong>After:</strong> {renderValue(after)}
            </div>
          </div>
        </details>
      ) : (
        <span>{body}</span>
      )}
    </div>
  );
}
