"use client";

// Pricelist operator door (Release 35, plan §4.1/§4.2) — the single
// client component of the operate page: pick a decision file →
// preview through the service's dry run (digest + counts rendered,
// the canonical set carried in a hidden field, per the Items-import
// carriage) → Record review as a distinct submit. The state's nonce
// is only a remount key for the preview panel; the control is the
// review action's digest recompute (§4.1 step 2).

import { useActionState, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { FileInput } from "@/components/FileInput";
import type { OperateActionState, OperatePreviewState } from "@/lib/pricelist/decision-file";

type Action = (state: OperateActionState, form: FormData) => Promise<OperateActionState>;

const MONO = {
  fontFamily: "ui-monospace, SFMono-Regular, Menlo, monospace",
  wordBreak: "break-all" as const,
};

export function OperateForm({
  batchId,
  phase,
  previewAction,
  reviewAction,
}: {
  batchId: string;
  phase: "A" | "B";
  previewAction: Action;
  reviewAction: Action;
}) {
  const [state, dispatch, pending] = useActionState(previewAction, {});
  const inputId = `decision-file-${phase}`;
  const setName = phase === "A" ? "Phase A" : "Phase B (options)";

  if (state.preview) {
    return (
      <ReviewPanel
        key={state.preview.nonce}
        batchId={batchId}
        phase={phase}
        preview={state.preview}
        reviewAction={reviewAction}
      />
    );
  }

  return (
    <div>
      {state.message ? (
        <div className="alert error" role="alert">
          {state.message}
        </div>
      ) : null}
      <form action={dispatch}>
        <input type="hidden" name="phase" value={phase} />
        <label htmlFor={inputId} className="small">
          {setName} decision file (.json)
        </label>
        <FileInput id={inputId} name="file" accept=".json,application/json" buttonLabel="Choose .json file" />
        <p style={{ marginTop: 12 }}>
          <button className="btn" type="submit" disabled={pending}>
            {pending ? "Checking…" : "Preview decisions"}
          </button>
        </p>
      </form>
    </div>
  );
}

function ReviewPanel({
  batchId,
  phase,
  preview,
  reviewAction,
}: {
  batchId: string;
  phase: "A" | "B";
  preview: OperatePreviewState;
  reviewAction: Action;
}) {
  const [state, dispatch, pending] = useActionState(reviewAction, {});
  const [copied, setCopied] = useState(false);
  const headingRef = useRef<HTMLHeadingElement>(null);

  // §7.9: focus lands on the preview/confirmation heading after a
  // state change.
  useEffect(() => {
    headingRef.current?.focus();
  }, [state.reviewedDigest]);

  if (state.reviewedDigest) {
    return (
      <div>
        <div className="alert ok" role="status">
          Review recorded — the set below is the one that will apply.
        </div>
        <p className="small">
          Digest: <span style={MONO}>{state.reviewedDigest}</span>
        </p>
        <p style={{ marginTop: 12 }}>
          <Link className="btn primary" href={`/pricelist/${batchId}/operate`}>
            Continue to apply
          </Link>
        </p>
      </div>
    );
  }

  return (
    <div>
      <h3 ref={headingRef} tabIndex={-1} style={{ outline: "none" }}>
        Preview — {preview.fileName}
      </h3>
      {state.message ? (
        <div className="alert error" role="alert">
          {state.message}
        </div>
      ) : null}
      <p className="small">
        {preview.decidedRows} decided rows · {preview.applyCount} to apply · {preview.skipCount} to skip. Nothing has
        been recorded yet — the list is unchanged until the review is recorded.
      </p>
      <p className="small">
        Digest: <span style={MONO}>{preview.digest}</span>{" "}
        <button
          type="button"
          className="btn small"
          aria-label="Copy the preview digest"
          onClick={async () => {
            try {
              await navigator.clipboard.writeText(preview.digest);
              setCopied(true);
            } catch {
              setCopied(false);
            }
          }}
        >
          {copied ? "Copied" : "Copy digest"}
        </button>
      </p>
      <form action={dispatch} style={{ marginTop: 12 }}>
        <input type="hidden" name="phase" value={phase} />
        <input type="hidden" name="canonical" value={preview.canonical} />
        <input type="hidden" name="digest" value={preview.digest} />
        <button className="btn primary" type="submit" disabled={pending}>
          {pending ? "Recording…" : "Record review"}
        </button>
      </form>
    </div>
  );
}
