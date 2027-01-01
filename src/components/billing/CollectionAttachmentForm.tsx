"use client";

// Add supporting files (check scan, BIR 2307, OR) to a posted collection
// without voiding it (Dec 21 report, item 3). Same file checks as every
// other upload; the server action enforces the permission and audit.
import { useState } from "react";
import { useFormAction } from "@/components/useFormAction";
import { FileInput } from "@/components/FileInput";
import { NoIdUploadWarning } from "@/components/NoIdUploadWarning";
import { clientUploadSizeError } from "@/lib/business-docs/sniff";
import type { FormState } from "@/lib/validation/forms";

export function CollectionAttachmentForm({
  action,
  maxMb,
}: {
  action: (s: FormState, f: FormData) => Promise<FormState>;
  maxMb: number;
}) {
  const { state, pending, onSubmit } = useFormAction(action);
  const e = state.fieldErrors ?? {};
  const [fileError, setFileError] = useState<string | null>(null);
  return (
    <form onSubmit={onSubmit} noValidate style={{ marginTop: 12 }}>
      {state.message && (
        <div className={`alert ${state.ok ? "ok" : "error"}`} role="status">
          {state.message}
        </div>
      )}
      <div className={`field${e.files || fileError ? " has-error" : ""}`}>
        <label htmlFor="collection-files">Add supporting files (PDF or photo, up to 5)</label>
        <FileInput
          id="collection-files"
          name="files"
          accept=".pdf,.png,.jpg,.jpeg"
          multiple
          onFilesChange={(files) => {
            const err = clientUploadSizeError(files, maxMb);
            setFileError(err);
            return err;
          }}
        />
        <NoIdUploadWarning />
        <div className="hint">
          Added without changing the receipt, allocations or status. Each file records who uploaded it and when.
        </div>
        {(e.files || fileError) && <div className="error">{e.files ?? fileError}</div>}
      </div>
      <div className="form-actions">
        <button className="btn btn-secondary" type="submit" disabled={pending || !!fileError}>
          {pending ? "Uploading…" : "Attach files"}
        </button>
      </div>
    </form>
  );
}
