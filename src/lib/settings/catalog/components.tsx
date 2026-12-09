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

import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type FormEvent,
  type ReactNode,
} from "react";
import Link from "next/link";
import { Money } from "@/lib/money";
import { planMoneyEdit } from "./money-edit";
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
  busy = false,
  disabled = false,
}: {
  scopeLabel: string;
  submitLabel?: string;
  /**
   * The host form's save is in flight: the button locks and reads
   * "Saving…" — the pending lock the conventional top save button has.
   * (PR 4 review fix: without it, a second click during a save
   * reopened the confirm dialog and dispatched a duplicate save with
   * the stale version pin, overwriting the success message with a
   * spurious conflict.)
   */
  busy?: boolean;
  /**
   * An extra host-side lock on the save button, beyond dirty + busy
   * (PR 7: the Print & company form's oversized-logo file error locks
   * its save, exactly as its conventional top save did). Default off —
   * no behaviour change for the cards that don't pass it.
   */
  disabled?: boolean;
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
      <button type="submit" className="btn" disabled={!dirty || busy || disabled}>
        {busy ? "Saving…" : submitLabel}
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
  busy,
}: {
  submitLabel: string;
  cancelLabel?: string;
  cancelHref?: string;
  onCancel?: () => void;
  /** The enclosing form is mid-submit: the submit button locks. */
  busy?: boolean;
}) {
  return (
    <div className="form-actions">
      <button type="submit" className="btn" disabled={busy} aria-busy={busy || undefined}>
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
 * decimal rule) at rest AND while editing: each keystroke regroups
 * the digits live, with the caret kept after the same digit it was
 * after before the reformat (money-edit.ts, PR 8 — plan §5 #18's
 * "separators while editing", §9.5's named component behaviour).
 * Edits the planner declines — a paste/drop, or text that is not
 * money-shaped — keep the typed text as-is until blur, so a
 * mis-grouped paste is still refused by Money.parse, never
 * reinterpreted. On blur the text reformats from the parsed value.
 * The hidden input carries the field's posted name and the RAW peso
 * string ("3000000", "100.50") — the form payload is byte-identical
 * to a plain number input's. An edit that does not parse as money
 * never moves the posted value.
 */
export function MoneyField({
  name,
  defaultValue,
  ariaLabel,
  id,
}: {
  /** The posted field name (group-composed by the renderer). */
  name: string;
  /** The model value, in pesos. */
  defaultValue?: number | string | null;
  ariaLabel?: string;
  /** The visible input's id (a FieldRow label points at it). */
  id?: string;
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
  // A model value that is not exact money (a legacy sub-centavo
  // amount) is NOT silently emptied: the field shows it and posts it
  // back unchanged, so a save the person never touched cannot wipe
  // it. It stays visibly odd until someone corrects it deliberately.
  const preserved =
    initial === null && defaultValue !== null && defaultValue !== undefined && defaultValue !== ""
      ? String(defaultValue)
      : null;
  // The visible text is component state, seeded once from the model
  // value: a later model update re-rendering the surface never
  // rewrites what a person has typed (plan §3 survival rule). An
  // UNTOUCHED field does adopt a late-arriving model value (a surface
  // that mounts before its data lands must not post "" over the
  // stored amount). The posted value is a hidden input holding the
  // last valid amount: seen and posted can diverge only while typing,
  // and blur — or the form's own submit — reconciles them (below), so
  // an unparseable edit can never silently post a stale amount: it
  // either parses, clears, or reverts with a visible note.
  const [raw, setRaw] = useState<string>(initial ? initial.toPesosString() : (preserved ?? ""));
  const [text, setText] = useState<string>(initial ? initial.format() : (preserved ?? ""));
  const [invalid, setInvalid] = useState(false);
  const touched = useRef(false);
  const hiddenRef = useRef<HTMLInputElement>(null);
  const visibleRef = useRef<HTMLInputElement>(null);
  // The caret the in-edit planner asked to restore after the
  // reformat renders (null = leave the caret alone).
  const pendingCaretRef = useRef<number | null>(null);
  const textRef = useRef(text);
  const rawRef = useRef(raw);
  // Keep the refs current from an effect (never during render): the
  // submit listener and the blur-revert read them.
  useEffect(() => {
    textRef.current = text;
    rawRef.current = raw;
  });

  // Restore the planner's caret before paint, so a regrouped value
  // never flashes the caret at the end of the input first.
  useLayoutEffect(() => {
    const caret = pendingCaretRef.current;
    pendingCaretRef.current = null;
    if (caret === null) return;
    const input = visibleRef.current;
    if (!input || document.activeElement !== input) return;
    input.setSelectionRange(caret, caret);
  });

  useEffect(() => {
    if (touched.current) return;
    setText(initial ? initial.format() : (preserved ?? ""));
    setRaw(initial ? initial.toPesosString() : (preserved ?? ""));
    setInvalid(false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [defaultValue]);

  // Enter-to-submit never fires blur: reconcile the hidden input with
  // the visible text at the moment the form actually submits.
  useEffect(() => {
    const form = hiddenRef.current?.form;
    if (!form) return;
    const sync = () => {
      const hidden = hiddenRef.current;
      if (!hidden) return;
      const current = textRef.current;
      if (current.trim() === "") hidden.value = "";
      else {
        const parsed = Money.tryParse(current);
        if (parsed) hidden.value = parsed.toPesosString();
        else hidden.value = rawRef.current;
      }
    };
    form.addEventListener("submit", sync);
    return () => form.removeEventListener("submit", sync);
  }, []);

  const revertToPosted = () => {
    const posted = rawRef.current;
    if (posted === "") {
      setText("");
    } else {
      const money = Money.tryParse(posted);
      setText(money ? money.format() : posted);
    }
  };

  return (
    <>
      <input ref={hiddenRef} type="hidden" name={name} value={raw} readOnly />
      <input
        ref={visibleRef}
        type="text"
        inputMode="decimal"
        id={id}
        aria-label={ariaLabel}
        aria-invalid={invalid || undefined}
        value={text}
        onChange={(e) => {
          touched.current = true;
          const next = e.target.value;
          // Live regrouping (PR 8): the planner reformats the digit
          // stream and names the caret to restore; when it declines
          // (paste/drop, non-money-shaped text, a mis-grouped string
          // standing in the field, an IME composition in progress)
          // the typed text stands exactly as entered, as before.
          const native = e.nativeEvent as InputEvent;
          const plan = native.isComposing
            ? null
            : planMoneyEdit(
                textRef.current,
                next,
                e.target.selectionStart ?? next.length,
                native.inputType ?? "",
              );
          const shown = plan ? plan.text : next;
          if (plan && plan.text === textRef.current) {
            // The regrouped text equals the current state (a typed
            // comma is the common case): React would bail out of the
            // re-render, leaving the browser's raw edit — the stray
            // comma and the caret past it — standing in the box.
            // Correct the DOM here in the handler instead.
            e.target.value = plan.text;
            e.target.setSelectionRange(plan.caret, plan.caret);
          } else if (plan) {
            pendingCaretRef.current = plan.caret;
          }
          setText(shown);
          const parsed = Money.tryParse(shown);
          if (parsed) {
            setRaw(parsed.toPesosString());
            setInvalid(false);
          } else if (shown.trim() === "") {
            setInvalid(false);
          } else {
            setInvalid(true);
          }
        }}
        onBlur={() => {
          const parsed = Money.tryParse(text);
          if (parsed) {
            setRaw(parsed.toPesosString());
            setText(parsed.format());
            setInvalid(false);
          } else if (text.trim() === "") {
            setRaw("");
            setText("");
            setInvalid(false);
          } else if (touched.current) {
            // Unparseable edit: revert the visible text to the posted
            // value so what the person sees is what will be saved.
            revertToPosted();
            setInvalid(true);
          }
        }}
      />
      {invalid ? (
        <span className="error small">Not a valid amount — the last valid value is kept.</span>
      ) : null}
    </>
  );
}

// ---- LinesField (§5 #21) --------------------------------------------------

/**
 * A multi-line text field whose height fits its content (O9): the box
 * grows with the text instead of sitting at a fixed ~200px, with the
 * spec's `rows` as the floor (the catalog default is the plan's
 * min-3-lines rule). Uncontrolled like every field here — the DOM
 * owns the typed text; the fit runs on mount, on input and on window
 * resize (a narrower column wraps the same lines longer, so the fit
 * is width-aware). The height is set in border-box terms:
 * scrollHeight measures content + padding, so the border allowance
 * (offsetHeight - clientHeight, the two 1px borders) is added back —
 * an exact fit means no phantom scrollbar and no clipped last line.
 */
export function LinesField({
  name,
  id,
  defaultValue,
  rows = 3,
}: {
  /** The posted field name (group-composed by the renderer). */
  name: string;
  /** The textarea's id (a FieldRow label points at it). */
  id?: string;
  defaultValue?: string;
  /** The minimum height, in lines; the box grows past it. */
  rows?: number;
}) {
  const ref = useRef<HTMLTextAreaElement>(null);
  const fit = useCallback(() => {
    const el = ref.current;
    if (!el) return;
    const borders = el.offsetHeight - el.clientHeight;
    el.style.height = "auto";
    el.style.height = `${el.scrollHeight + borders}px`;
  }, []);
  useEffect(() => {
    fit();
    window.addEventListener("resize", fit);
    return () => window.removeEventListener("resize", fit);
  }, [fit]);
  return (
    <textarea
      ref={ref}
      id={id}
      name={name}
      defaultValue={defaultValue ?? ""}
      rows={rows}
      onInput={fit}
    />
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
  const [failed, setFailed] = useState(false);
  // The busy guard is a ref, not just state: two clicks landing before
  // the disabling re-render must not both call the host's reveal (each
  // call can write an audit entry host-side).
  const busyRef = useRef(false);
  return (
    <span className="masked-field">
      <span>{revealed ?? maskedValue}</span>
      {revealable && revealed === null && (
        <button
          type="button"
          className="btn-sm btn-secondary"
          disabled={busy || !onReveal}
          onClick={async () => {
            if (!onReveal || busyRef.current) return;
            busyRef.current = true;
            setBusy(true);
            setFailed(false);
            try {
              const value = await onReveal();
              if (value) setRevealed(value);
              else setFailed(true);
            } catch {
              // A failed reveal says so — silence would read as
              // "nothing happened" and invite blind retries.
              setFailed(true);
            } finally {
              busyRef.current = false;
              setBusy(false);
            }
          }}
        >
          Reveal
        </button>
      )}
      {failed ? <span className="error small">Couldn’t reveal — try again.</span> : null}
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

  // Only plain visible inputs mirror: a name shared by several
  // controls (a ToggleRow's hidden+checkbox pair resolves to a
  // RadioNodeList) and a MoneyField's React-controlled hidden input
  // are not writable DOM state — writing them would not stick. The
  // linked set (§6.3: atpNo, atpDate, printer) is plain text inputs;
  // a future link set naming another field kind must teach this
  // component that kind first, not discover the gap in production.
  const fieldOf = (form: HTMLFormElement, groupKey: string, field: string) => {
    const found = form.elements.namedItem(`${groupKey}.${field}`);
    if (!found || found instanceof RadioNodeList) return null;
    if (!(found instanceof HTMLInputElement)) return null;
    if (found.type === "hidden" || found.type === "checkbox" || found.type === "radio") return null;
    return found;
  };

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
 * app's existing diff machinery, and — for long values — an expand
 * control that shows the full diff. Masking, truthfully: scalar
 * leaves keyed `bankAccountNumber` are masked by the shared audit
 * display layer (auditDisplayValue); array/object leaves render
 * through readableDiffValue, and print bank data is protected by
 * write-time redaction (redactPrintAccountNumbers) before it ever
 * reaches the log.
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
    const display = auditDisplayValue(leafKey, value);
    return <>{typeof display === "string" ? display : String(display)}</>;
  };
  // The expanded block's rendering: object/array values in FULL
  // (every element — the summary's first-3 truncation would hide a
  // change past index 2); scalars exactly as the summary renders
  // them, audit masking and the — empty form included.
  const renderFullValue = (value: unknown): ReactNode => {
    if (value !== null && typeof value === "object") {
      return (
        <>{readableDiffValue(value as Parameters<typeof readableDiffValue>[0], { full: true })}</>
      );
    }
    return renderValue(value);
  };
  // An object/array whose full rendering differs from its truncated
  // rendering is "long" even when its JSON is short (a >3-element
  // array of short values) — without this, no expand control is
  // emitted and the truncated tail is invisible everywhere.
  const truncationHides = (value: unknown): boolean =>
    value !== null &&
    typeof value === "object" &&
    readableDiffValue(value as Parameters<typeof readableDiffValue>[0]) !==
      readableDiffValue(value as Parameters<typeof readableDiffValue>[0], { full: true });
  const long =
    expandable &&
    (String(typeof before === "object" ? JSON.stringify(before) : (before ?? "")).length > 80 ||
      String(typeof after === "object" ? JSON.stringify(after) : (after ?? "")).length > 80 ||
      truncationHides(before) ||
      truncationHides(after));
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
              <strong>Before:</strong> {renderFullValue(before)}
            </div>
            <div>
              <strong>After:</strong> {renderFullValue(after)}
            </div>
          </div>
        </details>
      ) : (
        <span>{body}</span>
      )}
    </div>
  );
}
