"use client";

import { useEffect, useSyncExternalStore } from "react";
import { dirtyForms } from "@/lib/dirty-forms";

/**
 * #52 (sign-out heads-up): while any tracked editor has unsaved
 * changes, arm the browser's leave-page prompt for tab close, reload
 * and external navigation. In-app (SPA) navigation is deliberately
 * not intercepted — inside the app only the sign-out control asks.
 */
export function UnsavedChangesGuard() {
  const anyDirty = useSyncExternalStore(dirtyForms.subscribe, dirtyForms.isAnyDirty, () => false);

  useEffect(() => {
    if (!anyDirty) return;
    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = true;
    };
    window.addEventListener("beforeunload", onBeforeUnload);
    return () => window.removeEventListener("beforeunload", onBeforeUnload);
  }, [anyDirty]);

  return null;
}
