"use client";

import { useRef, useState, type DragEvent } from "react";
import { resetNativeFileInputAfterSizeReject } from "@/lib/business-docs/sniff";
import { dragEndsAt, filesFromDrop } from "@/lib/file-drop";

/**
 * File picker that looks like the rest of the app. The browser's native
 * file input renders its own grey "Choose Files / No file chosen" chrome,
 * which matches nothing in the design system, so the real input is kept in
 * the DOM (visually hidden, still named — form submission and server-side
 * validation see exactly the same files as before) and a normal app button
 * opens the picker. The chosen file names show in app type, with a Clear
 * button to start over.
 *
 * Phase 2 P2-I (#54): the whole picker is also the drop zone — it glows
 * with the accent outline while a file is dragged over it, and a drop
 * feeds the files through the exact same update() path as picking (the
 * native input is loaded too, so form submission sees the same files).
 * Keyboard/tap picking is unchanged.
 */
export function FileInput({
  id,
  name,
  accept,
  multiple,
  required,
  buttonLabel = "Choose files",
  onFilesChange,
}: {
  id?: string;
  name: string;
  accept?: string;
  multiple?: boolean;
  required?: boolean;
  buttonLabel?: string;
  /** Return a size-error string to keep the label but clear the native value (same-file re-pick). */
  onFilesChange?: (files: File[]) => string | null | void | Promise<unknown>;
}) {
  const inputRef = useRef<HTMLInputElement>(null);
  const [files, setFiles] = useState<File[]>([]);
  const [dragging, setDragging] = useState(false);

  function update(next: File[]) {
    setFiles(next);
    const result = onFilesChange?.(next);
    // Keep React label; clear native value so rejecting then re-picking the same file fires change.
    if (typeof result === "string") resetNativeFileInputAfterSizeReject(inputRef.current, result);
  }

  function clear() {
    if (inputRef.current) inputRef.current.value = "";
    update([]);
  }

  function onDrop(ev: DragEvent<HTMLDivElement>) {
    ev.preventDefault();
    setDragging(false);
    const dropped = filesFromDrop(Array.from(ev.dataTransfer.files), multiple);
    if (dropped.length === 0) return;
    // Load the native input as well, so a form submit carries the
    // dropped files exactly like picked ones. Where the assignment is
    // refused, React state + onFilesChange still carry the pick for the
    // guarded flows, and server-side validation is unchanged either way.
    try {
      const dt = new DataTransfer();
      for (const f of dropped) dt.items.add(f);
      if (inputRef.current) inputRef.current.files = dt.files;
    } catch {
      /* native assignment unsupported — state path above still applies */
    }
    update(dropped);
  }

  return (
    <div
      className={dragging ? "file-input file-input-dragging" : "file-input"}
      onDragOver={(ev) => {
        ev.preventDefault();
        ev.dataTransfer.dropEffect = "copy";
        if (!dragging) setDragging(true);
      }}
      onDragLeave={(ev) => {
        if (dragEndsAt(ev.currentTarget, ev.relatedTarget instanceof Node ? ev.relatedTarget : null)) setDragging(false);
      }}
      onDrop={onDrop}
    >
      <input
        ref={inputRef}
        id={id}
        name={name}
        type="file"
        accept={accept}
        multiple={multiple}
        required={required}
        className="file-input-hidden"
        onChange={(ev) => update(Array.from(ev.target.files ?? []))}
      />
      <button type="button" className="btn btn-secondary" onClick={() => inputRef.current?.click()}>
        {buttonLabel}
      </button>
      <span className="faint small">
        {files.length > 0 ? files.map((f) => f.name).join(", ") : "No file chosen"}
      </span>
      {files.length > 0 ? (
        <button type="button" className="btn-link" onClick={clear}>
          Clear
        </button>
      ) : null}
    </div>
  );
}
