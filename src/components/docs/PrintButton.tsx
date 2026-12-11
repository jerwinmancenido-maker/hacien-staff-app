"use client";

import { useSyncExternalStore } from "react";
import { missingFieldsPrintConfirm } from "@/lib/print/company";
import {
  getLetterheadSettled,
  getLetterheadSettledServer,
  subscribeLetterheadSettled,
} from "./letterhead-settled";

/**
 * Screen-only Print / Save PDF.
 * - Sets a clean document title for the PDF filename when provided.
 * - When company TIN/address are missing, confirm before printing (main).
 */
export function PrintButton({
  missing,
  documentTitle,
}: {
  missing?: string[];
  documentTitle?: string;
}) {
  // PR-A gate: Print stays disabled until the mounted letterhead's logo
  // has settled (loaded, swapped to the brand logo and loaded, or failed
  // open). The hint renders INSIDE this button element, which carries
  // no-print, so it can never reach paper.
  const letterheadSettled = useSyncExternalStore(
    subscribeLetterheadSettled,
    getLetterheadSettled,
    getLetterheadSettledServer,
  );
  return (
    <button
      type="button"
      className="btn no-print"
      disabled={!letterheadSettled}
      onClick={() => {
        const confirmMsg = missingFieldsPrintConfirm(missing ?? []);
        if (confirmMsg) {
          const ok = window.confirm(confirmMsg);
          if (!ok) return;
        }
        if (documentTitle?.trim()) {
          const previous = document.title;
          document.title = documentTitle.trim();
          const restore = () => {
            document.title = previous;
            window.removeEventListener("afterprint", restore);
          };
          window.addEventListener("afterprint", restore);
        }
        window.print();
      }}
    >
      Print / Save PDF
      {!letterheadSettled && <span className="print-letterhead-hint">Loading letterhead…</span>}
    </button>
  );
}
